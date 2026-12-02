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
  parsedDailyEpisodes: number | null;
  stepperValue: number;
  previewPlan: () => Promise<void>;
  applyPlan: () => Promise<void>;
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
  const courseId = workspace?.course?.id ?? null;
  const previousCourseIdRef = useRef<string | null>(courseId);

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

  function resetPlanFlow() {
    setPlanPreview(null);
    setPlanPreviewApplied(false);
    setPlanApplyResult(null);
    setPlanError(null);
  }

  function invalidateUnappliedPreview() {
    if (planPreview && !planPreviewApplied) {
      setPlanPreview(null);
      setPlanError(null);
    }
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
    const dailyEpisodes = parseDailyEpisodes(dailyEpisodesText);
    if (dailyEpisodes === null) {
      setPlanError({
        code: "VALIDATION_FAILED",
        message: `每天集数必须是 ${MIN_DAILY_EPISODES}–${MAX_DAILY_EPISODES} 的整数。`,
      });
      return;
    }

    setBusyKey("plan-preview");
    setPlanPreview(null);
    setPlanPreviewApplied(false);
    setPlanApplyResult(null);
    setPlanError(null);
    try {
      const preview =
        await workspace.session.backend.plans.preview(
          workspace.course.id,
          { dailyEpisodes },
        );
      setPlanPreview(preview);
    } catch (error) {
      setPlanError(toUiError(error));
    } finally {
      setBusyKey(null);
    }
  }

  async function applyPlan() {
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

    setBusyKey("plan-apply");
    setPlanError(null);
    setTodayError(null);

    let result: PlanApplyDTO;
    try {
      result = await workspace.session.backend.plans.apply(
        planPreview.changeId,
      );
      setPlanApplyResult(result);
      setPlanPreviewApplied(true);
      setPlanPreview(null);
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
    resetPlanFlow();
  }, [courseId]);

  return {
    planPreview,
    planPreviewApplied,
    planApplyResult,
    planError,
    parsedDailyEpisodes,
    stepperValue,
    previewPlan,
    applyPlan,
    resetPlanFlow,
    invalidateUnappliedPreview,
    changeDailyEpisodesText,
    adjustDailyEpisodes,
    commitDailyEpisodesInput,
  };
}
