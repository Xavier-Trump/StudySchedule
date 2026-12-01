import { performance } from "node:perf_hooks";
import { planCourse } from "../src/planner.ts";
import type { CourseInput, EpisodeInput } from "../src/types.ts";

function buildCourse(count: number, durationSec: number): CourseInput {
  const episodes: EpisodeInput[] = Array.from({ length: count }, (_, index) => ({
    id: `ep_${index + 1}`,
    ordinal: index + 1,
    title: `第 ${index + 1} 集`,
    durationSec,
    available: true,
    excludedFromPlan: false,
    positionSec: 0,
    tasks: [],
  }));
  return { id: "c_bench", title: "Benchmark", version: 1, episodes };
}

function bench(label: string, fn: () => unknown): void {
  const started = performance.now();
  const result = fn();
  const elapsed = performance.now() - started;
  console.log(
    JSON.stringify({
      label,
      elapsedMs: Number(elapsed.toFixed(2)),
      ok: result !== undefined,
    }),
  );
}

const today = "2026-11-25";
const course = buildCourse(1000, 1800);

bench("1000 episodes / daily_minutes 120", () =>
  planCourse({
    today,
    course,
    params: {
      mode: "daily_minutes",
      dailyMinutes: 120,
      speed: 1,
      noteFactor: 1,
      startDate: today,
      restWeekdays: [7],
      skipDates: [],
    },
  }),
);

bench("1000 episodes / deadline 180 days / cap 180", () =>
  planCourse({
    today,
    course,
    params: {
      mode: "deadline",
      deadline: "2027-05-24",
      maxDailyMinutes: 180,
      speed: 1,
      noteFactor: 1,
      startDate: today,
      restWeekdays: [7],
      skipDates: [],
    },
  }),
);
