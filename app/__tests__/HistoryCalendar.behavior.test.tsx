/// <reference types="node" />

import { fireEvent, render, screen } from "@testing-library/react-native";
import { Alert } from "react-native";

import { createBackend, type BackendServices } from "../../backend/src/index.ts";
import {
  DATE,
  NEXT_DATE,
  TIMESTAMP,
  createTestDb,
  insertCourse,
  insertEpisode,
} from "../../backend/tests/helpers.ts";
import HistoryCalendar from "../components/HistoryCalendar.tsx";

let driver: ReturnType<typeof createTestDb>;
let backend: BackendServices;

beforeEach(() => {
  driver = createTestDb();
  backend = createBackend(driver, { now: () => new Date(TIMESTAMP) });
});

afterEach(() => {
  jest.restoreAllMocks();
  driver.close();
});

function planCourse(courseId: string, count: number) {
  insertCourse(driver, courseId);
  for (let ordinal = 1; ordinal <= count; ordinal++) {
    insertEpisode(driver, `${courseId}${ordinal}`, courseId, { ordinal });
  }
  const preview = backend.plans.preview(courseId, { dailyEpisodes: 1 });
  return backend.plans.apply(preview.changeId);
}

async function openCalendar(courseId: string) {
  await render(
    <HistoryCalendar
      backend={backend}
      course={backend.courses.get(courseId)}
      today={DATE}
      onChanged={async () => {}}
    />,
  );
}

async function press(testID: string) {
  await fireEvent.press(await screen.findByTestId(testID));
}

async function addEpisode(episodeId: string) {
  await press("history-add-episode-input");
  await press(`history-add-episode-option-${episodeId}`);
  await press("history-add-button");
}

async function confirmDelete(recordId: string) {
  const alert = jest
    .spyOn(Alert, "alert")
    .mockImplementation((_, __, buttons) => {
      buttons?.find((button) => button.style === "destructive")?.onPress?.();
    });
  await press(`history-delete-${recordId}`);
  expect(alert).toHaveBeenCalledTimes(1);
}

test("学习页停在 A 时，补记、改期和删除 B 的记录都保留两门课的排期", async () => {
  const planA = planCourse("A", 3);
  const [taskA] = backend.day.get(DATE).tasks;
  const move = backend.schedule.previewMove(taskA.id, NEXT_DATE);
  backend.schedule.apply(move.changeId, move.courseVersion);
  const planB = planCourse("B", 3);

  await openCalendar("A");
  await press("history-add-course-picker");
  await press("history-add-course-option-B");
  await addEpisode("B1");
  expect(screen.getByText(/已记录.*重新排期/)).toBeOnTheScreen();
  const [record] = backend.history.get(DATE, DATE).days[0].entries;
  expect(record).toMatchObject({ courseId: "B", episodeId: "B1" });
  const courseB = backend.courses.get("B");
  const expectedB = { planStale: true, activePlan: { id: planB.planId } };
  expect(courseB).toMatchObject(expectedB);

  const yesterday = "2026-11-24";
  await fireEvent.changeText(
    screen.getByTestId(`history-date-input-${record.id}`),
    yesterday,
  );
  await press(`history-save-date-${record.id}`);
  expect(screen.getByText("观看日期已更新。")).toBeOnTheScreen();
  expect(backend.courses.get("B")).toEqual(courseB);
  const [updated] = backend.history.get(yesterday, yesterday).days[0].entries;
  expect(updated.id).toBe(record.id);

  await press(`history-day-${yesterday}`);
  await confirmDelete(record.id);
  expect(screen.getByText(/记录已删除。.*重新排期/)).toBeOnTheScreen();
  expect(screen.queryByText(/已恢复为待完成/)).toBeNull();
  expect(backend.history.get(yesterday, yesterday).days[0].entries).toEqual([]);
  expect(backend.courses.get("B")).toMatchObject(expectedB);
  expect(backend.courses.get("A")?.activePlan?.id).toBe(planA.planId);
  expect(backend.day.get(DATE).tasks.map((task) => task.episodeId)).toEqual([
    "B1",
  ]);
  expect(backend.day.get(NEXT_DATE).tasks).toContainEqual(
    expect.objectContaining({ id: taskA.id }),
  );
});

test("单集补记后提示手动重排，重复补记保留已有记录", async () => {
  planCourse("A", 1);
  await openCalendar("A");
  await addEpisode("A1");
  expect(screen.getByText(/已记录.*重新排期/)).toBeOnTheScreen();
  expect(screen.queryByText(/已自动更新|自动重排今日任务失败/)).toBeNull();
  const history = backend.history.get(DATE, DATE);
  expect(history.days[0].entries).toHaveLength(1);
  await fireEvent.changeText(
    screen.getByTestId("history-add-date-input"),
    "2026-11-24",
  );
  await addEpisode("A1");
  expect(screen.getByText(/已记录.*2026-11-25/)).toBeOnTheScreen();
  expect(backend.history.get(DATE, DATE)).toEqual(history);
});

test("删除完成记录后提示恢复待办，保留原任务和计划", async () => {
  const plan = planCourse("A", 2);
  const [task] = backend.day.get(DATE).tasks;
  backend.tasks.complete(task.id, task.version);
  const [record] = backend.history.get(DATE, DATE).days[0].entries;
  await openCalendar("A");
  await confirmDelete(record.id);
  expect(screen.getByText(/关联任务已恢复为待完成.*重新排期/)).toBeOnTheScreen();
  expect(backend.day.get(DATE).tasks[0]).toMatchObject({
    id: task.id,
    status: "pending",
    planId: plan.planId,
  });
});
