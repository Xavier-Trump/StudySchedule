import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import {
  shanghaiToday,
  type PlanApplyDTO,
  type PlanMode,
  type PlanPreviewDTO,
} from "../../backend/src/index.ts";
import {
  MAX_DAILY_EPISODES,
  MIN_DAILY_EPISODES,
  clampDailyEpisodes,
  mergeCourseSummaries,
  toUiError,
  type UiError,
  type Workspace,
} from "./useWorkspace.ts";

export const PLAN_MODE_OPTIONS: ReadonlyArray<{
  value: PlanMode;
  label: string;
  hint: string;
}> = [
  {
    value: "daily_minutes",
    label: "每天分钟",
    hint: "按每天可用分钟拆集，可跨天学完一集",
  },
  {
    value: "daily_episodes",
    label: "每天集数",
    hint: "按每天整集数排期，不拆集",
  },
  {
    value: "deadline",
    label: "截止日期",
    hint: "从最晚学完日倒推每天的分钟预算",
  },
];

export const WEEKDAY_OPTIONS: ReadonlyArray<{
  value: number;
  label: string;
}> = [
  { value: 1, label: "周一" },
  { value: 2, label: "周二" },
  { value: 3, label: "周三" },
  { value: 4, label: "周四" },
  { value: 5, label: "周五" },
  { value: 6, label: "周六" },
  { value: 7, label: "周日" },
];

/**
 * Active plan summary fields supplied by the multi-mode backend. They are
 * read through this view so the hook stays usable with older summaries that
 * only carried dailyEpisodes.
 */
export interface ActivePlanParamsView {
  mode: PlanMode;
  dailyMinutes: number | null;
  dailyEpisodes: number | null;
  deadline: string | null;
  maxDailyMinutes: number | null;
  speed: number | null;
  noteFactor: number | null;
  restWeekdays: number[];
  skipDates: string[];
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : null;
}

function normalizeRestWeekdays(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value)]
    .filter(
      (item): item is number =>
        typeof item === "number" &&
        Number.isInteger(item) &&
        item >= 1 &&
        item <= 7,
    )
    .sort((left, right) => left - right);
}

function normalizeSkipDates(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(
    new Set(value.filter((item): item is string => typeof item === "string")),
  );
}

export function readActivePlanParams(
  activePlan: unknown,
): ActivePlanParamsView | null {
  if (!activePlan || typeof activePlan !== "object") return null;
  const raw = activePlan as Record<string, unknown>;
  const mode: PlanMode =
    raw.mode === "daily_minutes" ||
    raw.mode === "daily_episodes" ||
    raw.mode === "deadline"
      ? raw.mode
      : "daily_episodes";
  return {
    mode,
    dailyMinutes: asFiniteNumber(raw.dailyMinutes),
    dailyEpisodes: asFiniteNumber(raw.dailyEpisodes),
    deadline: typeof raw.deadline === "string" ? raw.deadline : null,
    maxDailyMinutes: asFiniteNumber(raw.maxDailyMinutes),
    speed: asFiniteNumber(raw.speed),
    noteFactor: asFiniteNumber(raw.noteFactor),
    restWeekdays: normalizeRestWeekdays(raw.restWeekdays),
    skipDates: normalizeSkipDates(raw.skipDates),
  };
}

interface PlanDraft {
  mode: PlanMode;
  dailyMinutesText: string;
  deadlineText: string;
  maxDailyMinutesText: string;
  speedText: string;
  noteFactorText: string;
  startDateText: string;
  restWeekdays: number[];
  skipDatesText: string;
}

function buildDraft(workspace: Workspace | null): PlanDraft {
  const settings = workspace?.settings;
  const active = readActivePlanParams(workspace?.course?.activePlan);
  const defaultDailyMinutes = settings?.defaultDailyMinutes ?? 90;
  const defaultSpeed = settings?.defaultSpeed ?? 1;
  const defaultNoteFactor = settings?.defaultNoteFactor ?? 1;
  const defaultRestWeekdays = normalizeRestWeekdays(
    settings?.defaultRestWeekdays ?? [7],
  );
  const restWeekdays =
    active
      ? active.restWeekdays
      : defaultRestWeekdays;

  return {
    mode: active?.mode ?? "daily_episodes",
    dailyMinutesText: String(
      active?.dailyMinutes ?? defaultDailyMinutes,
    ),
    deadlineText: active?.deadline ?? "",
    maxDailyMinutesText: String(
      active?.maxDailyMinutes ?? defaultDailyMinutes,
    ),
    speedText: String(active?.speed ?? defaultSpeed),
    noteFactorText: String(active?.noteFactor ?? defaultNoteFactor),
    startDateText: shanghaiToday(),
    restWeekdays,
    skipDatesText: (active?.skipDates ?? []).join(", "),
  };
}

function defaultDailyEpisodesText(workspace: Workspace | null): string {
  const active = readActivePlanParams(workspace?.course?.activePlan);
  return String(
    clampDailyEpisodes(
      active?.dailyEpisodes ??
        workspace?.settings.defaultDailyEpisodes ??
        MIN_DAILY_EPISODES,
    ),
  );
}

export interface UsePlanEditorOptions {
  workspace: Workspace | null;
  dailyEpisodesText: string;
  setDailyEpisodesText: Dispatch<SetStateAction<string>>;
  busyKey: string | null;
  setBusyKey: Dispatch<SetStateAction<string | null>>;
  setTodayError: (error: UiError | null) => void;
  updateWorkspace: (patch: Partial<Workspace>) => void;
}

export interface UsePlanEditorResult {
  planPreview: PlanPreviewDTO | null;
  planPreviewApplied: boolean;
  planApplyResult: PlanApplyDTO | null;
  planError: UiError | null;
  planInputValid: boolean;
  parsedDailyEpisodes: number | null;
  stepperValue: number;
  planMode: PlanMode;
  dailyMinutesText: string;
  dailyEpisodesText: string;
  deadlineText: string;
  maxDailyMinutesText: string;
  speedText: string;
  noteFactorText: string;
  startDateText: string;
  restWeekdays: number[];
  skipDatesText: string;
  acceptOverdue: boolean;
  changePlanMode: (mode: PlanMode) => void;
  changeDailyMinutesText: (next: string) => void;
  changeDeadlineText: (next: string) => void;
  changeMaxDailyMinutesText: (next: string) => void;
  changeSpeedText: (next: string) => void;
  changeNoteFactorText: (next: string) => void;
  changeStartDateText: (next: string) => void;
  toggleRestWeekday: (weekday: number) => void;
  changeSkipDatesText: (next: string) => void;
  setAcceptOverdue: (accepted: boolean) => void;
  previewPlan: () => Promise<void>;
  applyPlan: (acceptOverdueArg?: boolean) => Promise<void>;
  resetPlanFlow: () => void;
  invalidateUnappliedPreview: () => void;
  changeDailyEpisodesText: (next: string) => void;
  adjustDailyEpisodes: (delta: number) => void;
  commitDailyEpisodesInput: () => void;
}

function parseDailyEpisodes(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (
    !Number.isInteger(parsed) ||
    parsed < MIN_DAILY_EPISODES ||
    parsed > MAX_DAILY_EPISODES
  ) {
    return null;
  }
  return parsed;
}

function parseBoundedInteger(
  value: string,
  min: number,
  max: number,
): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    return null;
  }
  return parsed;
}

function parseDecimal(
  value: string,
  min: number,
  max: number,
): number | null {
  const trimmed = value.trim();
  if (!/^\d+(?:\.\d{1,3})?$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    return null;
  }
  return parsed;
}

function isIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function parseSkipDates(value: string): string[] | null {
  const tokens = value
    .split(/[,，、\s]+/)
    .map((token) => token.trim())
    .filter((token) => token !== "");
  if (tokens.length === 0) return [];
  if (tokens.some((token) => !isIsoDate(token))) return null;
  return Array.from(new Set(tokens));
}

interface PlanPreviewRequest {
  mode: PlanMode;
  dailyMinutes: number | null;
  dailyEpisodes: number | null;
  deadline: string | null;
  maxDailyMinutes: number | null;
  speed: number;
  noteFactor: number;
  startDate: string;
  restWeekdays: number[];
  skipDates: string[];
}

export function buildPlanPreviewRequest(
  draft: PlanDraft,
  dailyEpisodesText: string,
): { input: PlanPreviewRequest } | { error: UiError } {
  const speed = parseDecimal(draft.speedText, 0.5, 3);
  if (speed === null) {
    return {
      error: {
        code: "VALIDATION_FAILED",
        message: "倍速必须是 0.5–3.0 的数字，最多 3 位小数。",
      },
    };
  }
  const noteFactor = parseDecimal(draft.noteFactorText, 1, 3);
  if (noteFactor === null) {
    return {
      error: {
        code: "VALIDATION_FAILED",
        message: "笔记系数必须是 1.0–3.0 的数字，最多 3 位小数。",
      },
    };
  }
  const startDate = draft.startDateText.trim();
  if (startDate !== "" && !isIsoDate(startDate)) {
    return {
      error: {
        code: "VALIDATION_FAILED",
        message: "开始日期必须是有效日期（YYYY-MM-DD）。",
      },
    };
  }
  const skipDates = parseSkipDates(draft.skipDatesText);
  if (skipDates === null) {
    return {
      error: {
        code: "VALIDATION_FAILED",
        message: "单次跳过日期必须是 YYYY-MM-DD，多个日期用逗号分隔。",
      },
    };
  }
  if (draft.restWeekdays.length >= 7) {
    return {
      error: {
        code: "NO_WORKDAYS",
        message: "每周休息日不能覆盖全部七天，请至少保留一个学习日。",
      },
    };
  }

  const shared = {
    speed,
    noteFactor,
    startDate: startDate === "" ? shanghaiToday() : startDate,
    restWeekdays: [...draft.restWeekdays].sort(
      (left, right) => left - right,
    ),
    skipDates,
  };

  if (draft.mode === "daily_minutes") {
    const dailyMinutes = parseBoundedInteger(
      draft.dailyMinutesText,
      1,
      1440,
    );
    if (dailyMinutes === null) {
      return {
        error: {
          code: "VALIDATION_FAILED",
          message: "每天分钟必须是 1–1440 的整数。",
        },
      };
    }
    return {
      input: {
        mode: "daily_minutes",
        dailyMinutes,
        dailyEpisodes: null,
        deadline: null,
        maxDailyMinutes: null,
        ...shared,
      },
    };
  }

  if (draft.mode === "deadline") {
    const deadline = draft.deadlineText.trim();
    if (deadline === "") {
      return {
        error: {
          code: "VALIDATION_FAILED",
          message: "请填写最晚学完日（YYYY-MM-DD）。",
        },
      };
    }
    if (!isIsoDate(deadline)) {
      return {
        error: {
          code: "VALIDATION_FAILED",
          message: "最晚学完日必须是有效日期（YYYY-MM-DD）。",
        },
      };
    }
    const maxDailyMinutes = parseBoundedInteger(
      draft.maxDailyMinutesText,
      1,
      1440,
    );
    if (maxDailyMinutes === null) {
      return {
        error: {
          code: "VALIDATION_FAILED",
          message: "每天分钟上限必须是 1–1440 的整数。",
        },
      };
    }
    return {
      input: {
        mode: "deadline",
        dailyMinutes: null,
        dailyEpisodes: null,
        deadline,
        maxDailyMinutes,
        ...shared,
      },
    };
  }

  const dailyEpisodes = parseDailyEpisodes(dailyEpisodesText);
  if (dailyEpisodes === null) {
    return {
      error: {
        code: "VALIDATION_FAILED",
        message: `每天集数必须是 ${MIN_DAILY_EPISODES}–${MAX_DAILY_EPISODES} 的整数。`,
      },
    };
  }
  return {
    input: {
      mode: "daily_episodes",
      dailyMinutes: null,
      dailyEpisodes,
      deadline: null,
      maxDailyMinutes: null,
      ...shared,
    },
  };
}

export function usePlanEditor({
  workspace,
  dailyEpisodesText,
  setDailyEpisodesText,
  busyKey,
  setBusyKey,
  setTodayError,
  updateWorkspace,
}: UsePlanEditorOptions): UsePlanEditorResult {
  const [planPreview, setPlanPreview] =
    useState<PlanPreviewDTO | null>(null);
  const [planPreviewApplied, setPlanPreviewApplied] = useState(false);
  const [planApplyResult, setPlanApplyResult] =
    useState<PlanApplyDTO | null>(null);
  const [planError, setPlanError] = useState<UiError | null>(null);
  const [acceptOverdue, setAcceptOverdueState] = useState(false);
  const [draft, setDraft] = useState<PlanDraft>(() =>
    buildDraft(workspace),
  );
  const courseId = workspace?.course?.id ?? null;
  const activePlanSignature = (() => {
    const active = readActivePlanParams(
      workspace?.course?.activePlan,
    );
    if (!active) return "none";
    return [
      active.mode,
      active.dailyMinutes ?? "",
      active.dailyEpisodes ?? "",
      active.deadline ?? "",
      active.maxDailyMinutes ?? "",
      active.speed ?? "",
      active.noteFactor ?? "",
      active.restWeekdays.join("."),
      active.skipDates.join("."),
    ].join("|");
  })();
  const previousCourseIdRef = useRef<string | null>(courseId);
  const previousPlanSignatureRef = useRef<string>(
    activePlanSignature,
  );

  const parsedDailyEpisodes = parseDailyEpisodes(dailyEpisodesText);
  const numericalDailyEpisodes = Number(dailyEpisodesText);
  const stepperValue =
    parsedDailyEpisodes ??
    clampDailyEpisodes(
      Number.isFinite(numericalDailyEpisodes)
        ? numericalDailyEpisodes
        : (workspace?.settings.defaultDailyEpisodes ??
            MIN_DAILY_EPISODES),
    );

  const previewRequest = buildPlanPreviewRequest(
    draft,
    dailyEpisodesText,
  );
  const planInputValid = "input" in previewRequest;

  function resetPlanFlow() {
    setPlanPreview(null);
    setPlanPreviewApplied(false);
    setPlanApplyResult(null);
    setPlanError(null);
    setAcceptOverdueState(false);
  }

  function invalidateUnappliedPreview() {
    if (planPreview && !planPreviewApplied) {
      setPlanPreview(null);
      setPlanError(null);
      setAcceptOverdueState(false);
    }
  }

  function modifyDraft(patch: Partial<PlanDraft>) {
    setDraft((current) => ({ ...current, ...patch }));
    resetPlanFlow();
  }

  function changePlanMode(mode: PlanMode) {
    if (mode === draft.mode) return;
    const patch: Partial<PlanDraft> = { mode };
    if (mode === "daily_minutes") {
      if (draft.dailyMinutesText === "") {
        patch.dailyMinutesText = String(
          readActivePlanParams(workspace?.course?.activePlan)
            ?.dailyMinutes ??
            workspace?.settings.defaultDailyMinutes ??
            90,
        );
      }
    } else {
      patch.dailyMinutesText = "";
    }
    if (mode === "daily_episodes") {
      setDailyEpisodesText(defaultDailyEpisodesText(workspace));
    } else {
      setDailyEpisodesText("");
    }
    if (mode === "deadline") {
      if (draft.maxDailyMinutesText === "") {
        patch.maxDailyMinutesText = String(
          workspace?.settings.defaultDailyMinutes ?? 90,
        );
      }
    } else {
      patch.deadlineText = "";
      patch.maxDailyMinutesText = "";
    }
    modifyDraft(patch);
  }

  function changeDailyMinutesText(next: string) {
    modifyDraft({
      dailyMinutesText: next.replace(/[^0-9]/g, "").slice(0, 4),
    });
  }

  function changeDeadlineText(next: string) {
    modifyDraft({
      deadlineText: next.replace(/[^0-9-]/g, "").slice(0, 10),
    });
  }

  function changeMaxDailyMinutesText(next: string) {
    modifyDraft({
      maxDailyMinutesText: next.replace(/[^0-9]/g, "").slice(0, 4),
    });
  }

  function changeSpeedText(next: string) {
    modifyDraft({
      speedText: next.replace(/[^0-9.]/g, "").slice(0, 5),
    });
  }

  function changeNoteFactorText(next: string) {
    modifyDraft({
      noteFactorText: next.replace(/[^0-9.]/g, "").slice(0, 5),
    });
  }

  function changeStartDateText(next: string) {
    modifyDraft({
      startDateText: next.replace(/[^0-9-]/g, "").slice(0, 10),
    });
  }

  function toggleRestWeekday(weekday: number) {
    const current = draft.restWeekdays;
    const next = current.includes(weekday)
      ? current.filter((value) => value !== weekday)
      : [...current, weekday].sort((left, right) => left - right);
    modifyDraft({ restWeekdays: next });
  }

  function changeSkipDatesText(next: string) {
    modifyDraft({ skipDatesText: next });
  }

  function setAcceptOverdue(accepted: boolean) {
    setAcceptOverdueState(accepted);
  }

  function changeDailyEpisodesText(next: string) {
    const digits = next.replace(/[^0-9]/g, "").slice(0, 2);
    setDailyEpisodesText(digits);
    resetPlanFlow();
  }

  function adjustDailyEpisodes(delta: number) {
    const next = Math.min(
      MAX_DAILY_EPISODES,
      Math.max(
        MIN_DAILY_EPISODES,
        clampDailyEpisodes(stepperValue + delta),
      ),
    );
    setDailyEpisodesText(String(next));
    resetPlanFlow();
  }

  function commitDailyEpisodesInput() {
    setDailyEpisodesText(
      String(
        clampDailyEpisodes(
          Number.isFinite(numericalDailyEpisodes)
            ? numericalDailyEpisodes
            : (workspace?.settings.defaultDailyEpisodes ??
                MIN_DAILY_EPISODES),
        ),
      ),
    );
  }

  async function previewPlan() {
    if (!workspace?.course || busyKey !== null) return;
    const request = buildPlanPreviewRequest(
      draft,
      dailyEpisodesText,
    );
    if ("error" in request) {
      setPlanError(request.error);
      return;
    }

    setBusyKey("plan-preview");
    setPlanPreview(null);
    setPlanPreviewApplied(false);
    setPlanApplyResult(null);
    setPlanError(null);
    setAcceptOverdueState(false);
    try {
      const preview =
        await workspace.session.backend.plans.preview(
          workspace.course.id,
          request.input,
        );
      setPlanPreview(preview);
    } catch (error) {
      setPlanError(toUiError(error));
    } finally {
      setBusyKey(null);
    }
  }

  async function applyPlan(acceptOverdueArg?: boolean) {
    if (
      !workspace?.course ||
      !planPreview ||
      busyKey !== null ||
      !planPreview.coverageOk
    ) {
      return;
    }
    if (planPreview.courseId !== workspace.course.id) {
      resetPlanFlow();
      return;
    }
    const accepted =
      acceptOverdueArg === true || acceptOverdue;
    if (!planPreview.feasible && !accepted) {
      setPlanError({
        code: "DEADLINE_INFEASIBLE",
        message: "请先勾选“接受超期任务”，再保存该计划。",
      });
      return;
    }

    setBusyKey("plan-apply");
    setPlanError(null);
    setTodayError(null);

    let result: PlanApplyDTO;
    try {
      result = !planPreview.feasible
        ? await workspace.session.backend.plans.apply(
            planPreview.changeId,
            true,
          )
        : await workspace.session.backend.plans.apply(
            planPreview.changeId,
          );
      setPlanApplyResult(result);
      setPlanPreviewApplied(true);
      setPlanPreview(null);
      setAcceptOverdueState(false);
    } catch (error) {
      setPlanError(toUiError(error));
      setPlanPreview(null);
      setBusyKey(null);
      return;
    }

    try {
      const day =
        await workspace.session.backend.day.get(shanghaiToday());
      const course =
        await workspace.session.backend.courses.get(
          workspace.course.id,
        );
      const courses =
        await workspace.session.backend.courses.list();
      updateWorkspace({
        day,
        course: course ?? workspace.course,
        courses: mergeCourseSummaries(workspace.courses, courses),
      });
    } catch (error) {
      const refreshError = toUiError(error);
      setTodayError({
        code: refreshError.code,
        message: `计划已应用，但刷新今日数据失败：${refreshError.message}`,
      });
    } finally {
      setBusyKey(null);
    }
  }

  useEffect(() => {
    if (previousCourseIdRef.current === courseId) return;
    previousCourseIdRef.current = courseId;
    setDraft(buildDraft(workspace));
    setDailyEpisodesText(defaultDailyEpisodesText(workspace));
    resetPlanFlow();
  }, [courseId]);

  useEffect(() => {
    if (previousPlanSignatureRef.current === activePlanSignature) {
      return;
    }
    previousPlanSignatureRef.current = activePlanSignature;
    setDraft(buildDraft(workspace));
    setDailyEpisodesText(defaultDailyEpisodesText(workspace));
    setPlanPreview(null);
    setPlanError(null);
    setAcceptOverdueState(false);
  }, [activePlanSignature]);

  return {
    planPreview,
    planPreviewApplied,
    planApplyResult,
    planError,
    planInputValid,
    parsedDailyEpisodes,
    stepperValue,
    planMode: draft.mode,
    dailyMinutesText: draft.dailyMinutesText,
    dailyEpisodesText,
    deadlineText: draft.deadlineText,
    maxDailyMinutesText: draft.maxDailyMinutesText,
    speedText: draft.speedText,
    noteFactorText: draft.noteFactorText,
    startDateText: draft.startDateText,
    restWeekdays: draft.restWeekdays,
    skipDatesText: draft.skipDatesText,
    acceptOverdue,
    changePlanMode,
    changeDailyMinutesText,
    changeDeadlineText,
    changeMaxDailyMinutesText,
    changeSpeedText,
    changeNoteFactorText,
    changeStartDateText,
    toggleRestWeekday,
    changeSkipDatesText,
    setAcceptOverdue,
    previewPlan,
    applyPlan,
    resetPlanFlow,
    invalidateUnappliedPreview,
    changeDailyEpisodesText,
    adjustDailyEpisodes,
    commitDailyEpisodesInput,
  };
}
