import {
  fireEvent,
  render,
  screen,
  userEvent,
  waitFor,
  within,
} from "@testing-library/react-native";

import type {
  ActivePlanSummaryDTO,
  BackendServices,
  CourseSummaryDTO,
} from "../../backend/src/index.ts";
import CourseLibrary from "../components/CourseLibrary.tsx";

type LibraryCourse = CourseSummaryDTO & { originalTitle?: string };

const ACTIVE_PLAN: ActivePlanSummaryDTO = {
  id: "plan-a",
  version: 1,
  mode: "daily_episodes",
  dailyEpisodes: 2,
  startDate: "2026-12-02",
  finishDate: "2026-12-20",
  restWeekdays: [7],
  skipDates: [],
};

function makeCourse(
  id: string,
  overrides: Partial<LibraryCourse> = {},
): LibraryCourse {
  return {
    id,
    title: `课程 ${id}`,
    sourceType: "video",
    sourceUrl: null,
    ownerName: null,
    coverUrl: null,
    episodeCount: 12,
    plannableCount: 10,
    version: 1,
    planStale: false,
    activePlan: null,
    ...overrides,
  };
}

function makeBackend(
  setAlias: jest.Mock = jest.fn(async () => undefined),
  setOrder: jest.Mock = jest.fn(async () => undefined),
): BackendServices {
  return {
    preferences: { setAlias, setOrder },
  } as unknown as BackendServices;
}

test("搜索覆盖原名、别名和作者，并可叠加筛选且保留全库序号", async () => {
  const onSelect = jest.fn();
  const onChanged = jest.fn(async () => undefined);
  const courses: LibraryCourse[] = [
    makeCourse("a", {
      title: "Linear Algebra 强化",
      originalTitle: "考研数学线性代数",
      ownerName: "张宇",
      activePlan: ACTIVE_PLAN,
    }),
    makeCourse("b", {
      title: "English Writing",
      originalTitle: "考研英语写作",
      ownerName: "Coach Li",
      activePlan: ACTIVE_PLAN,
    }),
    makeCourse("c", {
      title: "政治未排期",
      ownerName: "徐涛",
      planStale: true,
    }),
    makeCourse("d", {
      title: "计算机网络待重排",
      originalTitle: "408 计算机网络",
      ownerName: "王道",
      activePlan: ACTIVE_PLAN,
      planStale: true,
    }),
  ];
  const user = userEvent.setup();

  await render(
    <CourseLibrary
      backend={makeBackend()}
      busy={false}
      courses={courses}
      currentId="b"
      onChanged={onChanged}
      onSelect={onSelect}
    />,
  );

  const search = screen.getByTestId("course-search-input");
  await user.type(search, "  LINEAR algebra ");
  expect(screen.getByTestId("course-card-a")).toBeOnTheScreen();
  expect(screen.queryByTestId("course-card-b")).toBeNull();
  expect(onSelect).not.toHaveBeenCalled();

  await user.clear(search);
  await user.type(search, "张宇");
  expect(screen.getByTestId("course-card-a")).toBeOnTheScreen();
  expect(screen.queryByTestId("course-card-d")).toBeNull();

  await user.clear(search);
  await user.type(search, "  COACH  ");
  expect(
    within(screen.getByTestId("course-card-b")).getByText("02"),
  ).toBeOnTheScreen();
  await user.press(screen.getByTestId("course-library-item-b"));
  expect(onSelect).toHaveBeenCalledWith("b");

  await user.clear(search);
  await user.type(search, "408 计算机");
  expect(screen.getByTestId("course-card-d")).toBeOnTheScreen();

  await user.clear(search);
  await user.press(screen.getByTestId("course-filter-stale"));
  expect(screen.getByTestId("course-card-d")).toBeOnTheScreen();
  expect(screen.queryByTestId("course-card-c")).toBeNull();

  await user.press(screen.getByTestId("course-filter-unplanned"));
  expect(screen.getByTestId("course-card-c")).toBeOnTheScreen();
  expect(screen.queryByTestId("course-card-a")).toBeNull();

  await user.press(screen.getByTestId("course-filter-planned"));
  await user.type(search, "coach");
  expect(screen.getByTestId("course-card-b")).toBeOnTheScreen();
  expect(screen.queryByTestId("course-card-a")).toBeNull();

  await user.clear(search);
  await user.type(search, "没有这门课");
  expect(screen.getByTestId("course-filter-empty")).toBeOnTheScreen();
  await user.press(screen.getByTestId("course-filter-clear-empty"));
  expect(screen.getByTestId("course-card-a")).toBeOnTheScreen();
  expect(screen.getByTestId("course-search-input").props.value).toBe("");
});

test("本地名称去空白校验、保存和恢复原名互不混淆", async () => {
  const setAlias = jest.fn(async () => undefined);
  const setOrder = jest.fn(async () => undefined);
  const onChanged = jest.fn(async () => undefined);
  const courses: LibraryCourse[] = [
    makeCourse("a", {
      title: "我的线代",
      originalTitle: "考研数学线性代数",
    }),
    makeCourse("b", {
      title: "我的英语",
      originalTitle: "考研英语写作",
    }),
  ];
  const user = userEvent.setup();

  const view = await render(
    <CourseLibrary
      backend={makeBackend(setAlias, setOrder)}
      busy={false}
      courses={courses}
      currentId={null}
      onChanged={onChanged}
      onSelect={jest.fn()}
    />,
  );

  await user.press(screen.getByTestId("course-alias-a"));
  expect(
    within(
      screen.getByTestId("course-alias-editor-a"),
    ).getByText("原名：考研数学线性代数"),
  ).toBeOnTheScreen();
  expect(
    screen.getByTestId("course-alias-input-a").props.value,
  ).toBe("我的线代");

  await fireEvent.changeText(
    screen.getByTestId("course-alias-input-a"),
    "   ",
  );
  await user.press(screen.getByTestId("course-alias-save-a"));
  expect(
    screen.getByTestId("course-alias-validation-a"),
  ).toHaveTextContent(/本地名称不能为空/);
  expect(setAlias).not.toHaveBeenCalled();

  await fireEvent.changeText(
    screen.getByTestId("course-alias-input-a"),
    "a".repeat(201),
  );
  await user.press(screen.getByTestId("course-alias-save-a"));
  expect(
    screen.getByTestId("course-alias-validation-a"),
  ).toHaveTextContent(/最多 200 个字符/);
  expect(
    screen.getByTestId("course-alias-input-a").props.value,
  ).toHaveLength(201);
  expect(setAlias).not.toHaveBeenCalled();

  await fireEvent.changeText(
    screen.getByTestId("course-alias-input-a"),
    "  新线性代数  ",
  );
  await user.press(screen.getByTestId("course-alias-save-a"));
  await waitFor(() => {
    expect(setAlias).toHaveBeenCalledWith("a", "新线性代数");
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
  expect(
    within(screen.getByTestId("course-card-a")).getByText(
      "新线性代数",
    ),
  ).toBeOnTheScreen();

  await view.rerender(
    <CourseLibrary
      backend={makeBackend(setAlias, setOrder)}
      busy={false}
      courses={[
        {
          ...courses[0],
          title: "新线性代数",
          originalTitle: "远端更新后的原名",
        },
        courses[1],
      ]}
      currentId={null}
      onChanged={onChanged}
      onSelect={jest.fn()}
    />,
  );
  expect(
    within(screen.getByTestId("course-card-a")).getByText(
      "新线性代数",
    ),
  ).toBeOnTheScreen();
  await user.press(screen.getByTestId("course-alias-a"));
  expect(
    within(
      screen.getByTestId("course-alias-editor-a"),
    ).getByText("原名：远端更新后的原名"),
  ).toBeOnTheScreen();

  await user.press(screen.getByTestId("course-alias-restore-a"));
  await waitFor(() => {
    expect(setAlias).toHaveBeenLastCalledWith("a", null);
    expect(onChanged).toHaveBeenCalledTimes(2);
  });
  expect(
    within(screen.getByTestId("course-card-a")).getByText(
      "远端更新后的原名",
    ),
  ).toBeOnTheScreen();
});

test("允许本地重名，且写入期间连续点击只提交一次", async () => {
  let resolveAlias!: () => void;
  const setAlias = jest.fn(
    () =>
      new Promise<void>((resolve) => {
        resolveAlias = resolve;
      }),
  );
  const onChanged = jest.fn(async () => undefined);
  const courses = [
    makeCourse("a", {
      title: "同名课程",
      originalTitle: "原名 A",
    }),
    makeCourse("b", {
      title: "同名课程",
      originalTitle: "原名 B",
    }),
  ];
  const user = userEvent.setup();

  await render(
    <CourseLibrary
      backend={makeBackend(setAlias)}
      busy={false}
      courses={courses}
      currentId={null}
      onChanged={onChanged}
      onSelect={jest.fn()}
    />,
  );

  await user.press(screen.getByTestId("course-alias-a"));
  await fireEvent.changeText(
    screen.getByTestId("course-alias-input-a"),
    "共享名称",
  );
  const save = screen.getByTestId("course-alias-save-a");
  await fireEvent.press(save);
  await fireEvent.press(save);

  expect(setAlias).toHaveBeenCalledTimes(1);
  expect(setAlias).toHaveBeenCalledWith("a", "共享名称");

  resolveAlias();
  await waitFor(() => {
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  await user.press(screen.getByTestId("course-alias-b"));
  await fireEvent.changeText(
    screen.getByTestId("course-alias-input-b"),
    "共享名称",
  );
  await user.press(screen.getByTestId("course-alias-save-b"));
  await waitFor(() => {
    expect(setAlias).toHaveBeenLastCalledWith("b", "共享名称");
  });
});

test("排序上移下移保存同步，取消或写入失败保留旧序", async () => {
  const onChanged = jest.fn(async () => undefined);
  const courses = [
    makeCourse("a"),
    makeCourse("b"),
    makeCourse("c"),
  ];
  const user = userEvent.setup();
  const setOrder = jest.fn(async () => undefined);

  const view = await render(
    <CourseLibrary
      backend={makeBackend(undefined, setOrder)}
      busy={false}
      courses={courses}
      currentId="a"
      onChanged={onChanged}
      onSelect={jest.fn()}
    />,
  );

  await user.press(screen.getByTestId("course-order-start"));
  expect(
    screen.getByTestId("course-order-up-a").props
      .accessibilityState.disabled,
  ).toBe(true);
  await user.press(screen.getByTestId("course-order-down-a"));
  expect(
    within(screen.getByTestId("course-card-b")).getByText("01"),
  ).toBeOnTheScreen();
  await user.press(screen.getByTestId("course-order-cancel"));
  expect(setOrder).not.toHaveBeenCalled();
  expect(
    within(screen.getByTestId("course-card-a")).getByText("01"),
  ).toBeOnTheScreen();

  await user.press(screen.getByTestId("course-order-start"));
  await user.press(screen.getByTestId("course-order-down-a"));
  await user.press(screen.getByTestId("course-order-save"));
  await waitFor(() => {
    expect(setOrder).toHaveBeenCalledWith(["b", "a", "c"]);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
  expect(
    within(screen.getByTestId("course-card-b")).getByText("01"),
  ).toBeOnTheScreen();

  await view.unmount();

  const failingSetOrder = jest
    .fn()
    .mockRejectedValueOnce(new Error("order write failed"))
    .mockResolvedValueOnce(undefined);
  await render(
    <CourseLibrary
      backend={makeBackend(undefined, failingSetOrder)}
      busy={false}
      courses={courses}
      currentId="a"
      onChanged={onChanged}
      onSelect={jest.fn()}
    />,
  );
  await user.press(screen.getByTestId("course-order-start"));
  await user.press(screen.getByTestId("course-order-down-a"));
  await user.press(screen.getByTestId("course-order-save"));
  await waitFor(() => {
    expect(screen.getByTestId("course-library-error")).toBeOnTheScreen();
  });
  expect(screen.getByText("order write failed")).toBeOnTheScreen();
  expect(
    within(screen.getByTestId("course-card-a")).getByText("01"),
  ).toBeOnTheScreen();
  expect(
    within(screen.getByTestId("course-card-b")).queryByText("01"),
  ).not.toBeOnTheScreen();
  expect(screen.queryByTestId("course-order-save")).toBeNull();
  expect(failingSetOrder).toHaveBeenCalledTimes(1);

  await user.press(screen.getByTestId("course-library-retry"));
  await waitFor(() => {
    expect(failingSetOrder).toHaveBeenCalledTimes(2);
    expect(failingSetOrder).toHaveBeenLastCalledWith([
      "b",
      "a",
      "c",
    ]);
    expect(screen.queryByTestId("course-library-error")).toBeNull();
  });
  expect(
    within(screen.getByTestId("course-card-b")).getByText("01"),
  ).toBeOnTheScreen();
});

test("写入成功但刷新失败时保留结果，重试只读且写入不重复", async () => {
  const setAlias = jest.fn(async () => undefined);
  const onChanged = jest
    .fn()
    .mockRejectedValueOnce(new Error("refresh unavailable"))
    .mockResolvedValueOnce(undefined);
  const courses = [
    makeCourse("a", {
      title: "原显示名",
      originalTitle: "远端原名",
    }),
  ];
  const user = userEvent.setup();

  await render(
    <CourseLibrary
      backend={makeBackend(setAlias)}
      busy={false}
      courses={courses}
      currentId={null}
      onChanged={onChanged}
      onSelect={jest.fn()}
    />,
  );

  await user.press(screen.getByTestId("course-alias-a"));
  await fireEvent.changeText(
    screen.getByTestId("course-alias-input-a"),
    "刷新失败也保留",
  );
  await user.press(screen.getByTestId("course-alias-save-a"));
  await waitFor(() => {
    expect(screen.getByTestId("course-library-error")).toBeOnTheScreen();
  });
  expect(
    screen.getByText("已保存，刷新失败：refresh unavailable"),
  ).toBeOnTheScreen();
  expect(setAlias).toHaveBeenCalledTimes(1);
  expect(
    within(screen.getByTestId("course-card-a")).getByText(
      "刷新失败也保留",
    ),
  ).toBeOnTheScreen();

  await user.press(screen.getByTestId("course-library-retry"));
  await waitFor(() => {
    expect(onChanged).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("course-library-error")).toBeNull();
  });
  expect(setAlias).toHaveBeenCalledTimes(1);
});
