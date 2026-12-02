import {
  act,
  renderHook,
  waitFor,
} from "@testing-library/react-native";

import type {
  BackendServices,
  CourseDetailDTO,
} from "../../backend/src/index.ts";
import {
  createWorkspaceApi,
  useWorkspace,
  type Workspace,
  type WorkspaceApi,
} from "../hooks/useWorkspace.ts";
import {
  TEST_TODAY,
  makeCatchUp,
  makeCourseDetail,
  makeCourseSummary,
  makeDayView,
  makeSettings,
  makeWorkspace,
} from "../test/fixtures.ts";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function workspaceForCourse(
  backend: BackendServices,
  courseId: string,
  date: string,
): Workspace {
  const course = makeCourseDetail(courseId);
  return makeWorkspace(backend, {
    courses: [makeCourseSummary(courseId)],
    course,
    day: makeDayView(date),
  });
}

function workspaceBackend(): {
  backend: BackendServices;
  catchUpOverdue: jest.Mock;
  getCourse: jest.Mock;
  getDay: jest.Mock;
} {
  const catchUpOverdue = jest.fn(async () => makeCatchUp());
  const getCourse = jest.fn(async (courseId: string) =>
    makeCourseDetail(courseId),
  );
  const getDay = jest.fn(async (date: string) => makeDayView(date));
  const backend = {
    settings: {
      get: jest.fn(async () => makeSettings()),
    },
    courses: {
      list: jest.fn(async () => [
        makeCourseSummary("course-a"),
        makeCourseSummary("course-b"),
      ]),
      listHidden: jest.fn(async () => []),
      get: getCourse,
    },
    day: {
      get: getDay,
    },
    tasks: {
      catchUpOverdue,
    },
  } as unknown as BackendServices;

  return { backend, catchUpOverdue, getCourse, getDay };
}

test("readWorkspace 选择指定课程并使用调用方日期", async () => {
  const { backend, getCourse, getDay } = workspaceBackend();
  const api = createWorkspaceApi(async () => ({
    backend,
    migration: { currentVersion: 2, appliedVersions: [] },
  }));

  const workspace = await api.readWorkspace("course-b", "2026-12-09");

  expect(workspace.course?.id).toBe("course-b");
  expect(getCourse).toHaveBeenCalledWith("course-b");
  expect(getDay).toHaveBeenCalledWith("2026-12-09");
  expect(workspace.catchUp).toBeNull();
});

test("catchUpAndReadWorkspace 使用后端返回的 today，不替换为设备日期", async () => {
  const { backend, catchUpOverdue, getDay } = workspaceBackend();
  catchUpOverdue.mockResolvedValueOnce(
    makeCatchUp({ today: "2026-12-03", movedTaskCount: 2 }),
  );
  const api = createWorkspaceApi(async () => ({
    backend,
    migration: { currentVersion: 2, appliedVersions: [] },
  }));

  const workspace = await api.catchUpAndReadWorkspace("course-a");

  expect(catchUpOverdue).toHaveBeenCalledTimes(1);
  expect(getDay).toHaveBeenCalledWith("2026-12-03");
  expect(workspace.day.date).toBe("2026-12-03");
  expect(workspace.catchUp?.today).toBe("2026-12-03");
  expect(workspace.course?.id).toBe("course-a");
});

test("hook 返回的 readWorkspace 使用注入的工作区 API", async () => {
  const backend = workspaceBackend().backend;
  const initial = workspaceForCourse(backend, "course-a", TEST_TODAY);
  const selected = workspaceForCourse(
    backend,
    "course-b",
    "2026-12-09",
  );
  const readWorkspace = jest.fn(async () => selected);
  const api: WorkspaceApi = {
    catchUpAndReadWorkspace: jest.fn(async () => initial),
    readWorkspace,
  };
  const { result } = await renderHook(() => useWorkspace({ api }));
  await waitFor(() => {
    expect(result.current.boot.kind).toBe("ready");
  });

  let workspace!: Workspace;
  await act(async () => {
    workspace = await result.current.readWorkspace(
      "course-b",
      "2026-12-09",
    );
  });

  expect(readWorkspace).toHaveBeenCalledWith(
    "course-b",
    "2026-12-09",
  );
  expect(workspace.course?.id).toBe("course-b");
  expect(workspace.day.date).toBe("2026-12-09");
});

test("较旧的 refresh 结果不能覆盖较新的课程选择", async () => {
  const backend = workspaceBackend().backend;
  const initial = workspaceForCourse(backend, "course-a", TEST_TODAY);
  const first = deferred<Workspace>();
  const second = deferred<Workspace>();
  const onSelectedCourseChanged = jest.fn();
  const readWorkspace = jest
    .fn<ReturnType<WorkspaceApi["readWorkspace"]>, Parameters<WorkspaceApi["readWorkspace"]>>()
    .mockImplementationOnce(() => first.promise)
    .mockImplementationOnce(() => second.promise);
  const api: WorkspaceApi = {
    catchUpAndReadWorkspace: jest.fn(async () => initial),
    readWorkspace,
  };

  const { result } = await renderHook(() =>
    useWorkspace({ api, onSelectedCourseChanged }),
  );
  await waitFor(() => {
    expect(result.current.boot.kind).toBe("ready");
  });

  let firstRefresh!: Promise<Workspace>;
  let secondRefresh!: Promise<Workspace>;
  await act(async () => {
    firstRefresh = result.current.refreshWorkspace(
      "course-b",
      TEST_TODAY,
    );
    secondRefresh = result.current.refreshWorkspace(
      "course-c",
      TEST_TODAY,
    );

    second.resolve(
      workspaceForCourse(backend, "course-c", TEST_TODAY),
    );
    await secondRefresh;

    first.resolve(
      workspaceForCourse(backend, "course-b", TEST_TODAY),
    );
    await firstRefresh;
  });

  expect(result.current.workspace?.course?.id).toBe("course-c");
  expect(onSelectedCourseChanged).toHaveBeenCalledTimes(1);
  expect(onSelectedCourseChanged).toHaveBeenCalledWith(
    expect.objectContaining({
      course: expect.objectContaining({ id: "course-c" }),
    }),
  );
});

test("切课前旧课程请求晚返回时不会覆盖已选课程", async () => {
  const backend = workspaceBackend().backend;
  const initial = workspaceForCourse(backend, "course-a", TEST_TODAY);
  const stale = deferred<Workspace>();
  const fresh = deferred<Workspace>();
  const readWorkspace = jest
    .fn<ReturnType<WorkspaceApi["readWorkspace"]>, Parameters<WorkspaceApi["readWorkspace"]>>()
    .mockImplementationOnce(() => stale.promise)
    .mockImplementationOnce(() => fresh.promise);
  const api: WorkspaceApi = {
    catchUpAndReadWorkspace: jest.fn(async () => initial),
    readWorkspace,
  };
  const { result } = await renderHook(() => useWorkspace({ api }));
  await waitFor(() => {
    expect(result.current.boot.kind).toBe("ready");
  });

  let staleRefresh!: Promise<Workspace>;
  let freshRefresh!: Promise<Workspace>;
  await act(async () => {
    staleRefresh = result.current.refreshWorkspace("course-b");
    freshRefresh = result.current.refreshWorkspace("course-c");

    fresh.resolve(workspaceForCourse(backend, "course-c", TEST_TODAY));
    await freshRefresh;
    stale.resolve(workspaceForCourse(backend, "course-b", TEST_TODAY));
    await staleRefresh;
  });

  expect(
    (result.current.workspace?.course as CourseDetailDTO | null)?.id,
  ).toBe("course-c");
});
