import { performance } from "node:perf_hooks";
import { planCourse } from "../src/planner.ts";
import type { CourseInput, EpisodeInput, PlanPreview } from "../src/types.ts";

const DEFAULT_RUNS = 10;
const EPISODE_COUNT = 1000;
const DURATION_SEC = 1800;
const TODAY = "2026-11-25";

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

function parseRuns(argv: string[], envValue: string | undefined): number {
  let raw = envValue;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument.startsWith("--runs=")) {
      raw = argument.slice("--runs=".length);
    } else if (argument === "--runs") {
      raw = argv[index + 1];
      if (raw === undefined) {
        throw new Error("--runs 后必须提供正整数");
      }
      index += 1;
    } else if (/^\d+$/.test(argument)) {
      raw = argument;
    }
  }
  if (raw === undefined) return DEFAULT_RUNS;
  const runs = Number(raw);
  if (!Number.isInteger(runs) || runs < 1) {
    throw new Error("runs 必须是 >= 1 的整数，可用 --runs 或 BENCH_RUNS 设置");
  }
  return runs;
}

function median(samples: readonly number[]): number {
  const sorted = [...samples].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function round(value: number): number {
  return Number(value.toFixed(2));
}

interface ScenarioReport {
  label: string;
  runs: number;
  samplesMs: number[];
  medianMs: number;
  slowestMs: number;
  targetMs: number;
  medianWithinTarget: boolean;
  ok: boolean;
  taskCount: number;
  dayCount: number;
  finishDate: string | null;
  coverageOk: boolean;
}

function benchmark(
  label: string,
  targetMs: number,
  runs: number,
  plan: () => PlanPreview,
): ScenarioReport {
  const samples: number[] = [];
  let last: PlanPreview | undefined;
  for (let run = 0; run < runs; run += 1) {
    const started = performance.now();
    last = plan();
    samples.push(performance.now() - started);
  }
  if (!last || !last.coverageOk) {
    throw new Error(`${label} produced an invalid preview`);
  }
  const medianMs = median(samples);
  return {
    label,
    runs,
    samplesMs: samples.map(round),
    medianMs: round(medianMs),
    slowestMs: round(Math.max(...samples)),
    targetMs,
    medianWithinTarget: medianMs < targetMs,
    ok: true,
    taskCount: last.days.reduce((total, day) => total + day.tasks.length, 0),
    dayCount: last.days.length,
    finishDate: last.finishDate,
    coverageOk: last.coverageOk,
  };
}

const runs = parseRuns(process.argv.slice(2), process.env.BENCH_RUNS);
const course = buildCourse(EPISODE_COUNT, DURATION_SEC);
const scenarios: ScenarioReport[] = [
  benchmark(
    "1000 episodes / daily_minutes 120",
    100,
    runs,
    () =>
      planCourse({
        today: TODAY,
        course,
        params: {
          mode: "daily_minutes",
          dailyMinutes: 120,
          speed: 1,
          noteFactor: 1,
          startDate: TODAY,
          restWeekdays: [7],
          skipDates: [],
        },
      }),
  ),
  benchmark(
    "1000 episodes / deadline 180 days / cap 180",
    1000,
    runs,
    () =>
      planCourse({
        today: TODAY,
        course,
        params: {
          mode: "deadline",
          deadline: "2027-05-24",
          maxDailyMinutes: 180,
          speed: 1,
          noteFactor: 1,
          startDate: TODAY,
          restWeekdays: [7],
          skipDates: [],
        },
      }),
  ),
];

console.log(
  JSON.stringify(
    {
      runtime: {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
      },
      dataset: {
        episodeCount: EPISODE_COUNT,
        durationSec: DURATION_SEC,
        today: TODAY,
      },
      config: { runs },
      scenarios,
    },
    null,
    2,
  ),
);
