import { sha256 } from "../modules/study-tools";
import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import {
  createBackend,
  isBackendError,
  migrate,
  shanghaiToday,
  type BackendServices,
  type CatchUpOverdueResultDTO,
  type CourseDetailDTO,
  type CourseSummaryDTO,
  type DayView,
  type HiddenCourseSummaryDTO,
  type MigrationResult,
  type Settings,
} from "../../backend/src/index.ts";
import { openExpoDatabase } from "../../backend/src/db/openExpoDatabase.ts";

const DATABASE_NAME = "kaoyan.db";

export const MIN_DAILY_EPISODES = 1;
export const MAX_DAILY_EPISODES = 10;

export interface AppSession {
  backend: BackendServices;
  migration: MigrationResult;
}

export interface Workspace {
  session: AppSession;
  settings: Settings;
  courses: CourseSummaryDTO[];
  hiddenCourses: HiddenCourseSummaryDTO[];
  course: CourseDetailDTO | null;
  day: DayView;
  catchUp: CatchUpOverdueResultDTO | null;
}

export interface UiError {
  code: string;
  message: string;
}

export type BootState =
  | { kind: "loading" }
  | { kind: "error"; error: UiError }
  | { kind: "ready"; workspace: Workspace };

let sessionPromise: Promise<AppSession> | null = null;

async function initializeSession(): Promise<AppSession> {
  // Let the initial loading screen paint before synchronous SQLite work.
  await Promise.resolve();
  const driver = openExpoDatabase(DATABASE_NAME);
  try {
    const migration = migrate(driver, { now: () => new Date() });
    return {
      backend: createBackend(driver, { sha256 }),
      migration,
    };
  } catch (error) {
    driver.close?.();
    throw error;
  }
}

function getSession(): Promise<AppSession> {
  if (!sessionPromise) {
    sessionPromise = initializeSession().catch((error: unknown) => {
      sessionPromise = null;
      throw error;
    });
  }
  return sessionPromise;
}

async function readWorkspaceWithSession(
  session: AppSession,
  preferredCourseId: string | null,
  today: string,
): Promise<Workspace> {
  const settings = await session.backend.settings.get();
  const courseSummaries = await session.backend.courses.list();
  const hiddenCourses = await session.backend.courses.listHidden();

  preferredCourseId ??= session.backend.preferences?.last() ?? null;
  const preferred = preferredCourseId
    ? courseSummaries.find((summary) => summary.id === preferredCourseId)
    : undefined;
  const fallback = courseSummaries[0];
  const target = preferred ?? fallback;

  let course: CourseDetailDTO | null = null;
  if (target) {
    course = await session.backend.courses.get(target.id);
  }
  if (!course && fallback) {
    course = await session.backend.courses.get(fallback.id);
  }

  const day = await session.backend.day.get(today);
  return {
    session,
    settings,
    courses: courseSummaries,
    hiddenCourses,
    course,
    day,
    catchUp: null,
  };
}

export interface WorkspaceApi {
  readWorkspace(
    preferredCourseId?: string | null,
    today?: string,
  ): Promise<Workspace>;
  catchUpAndReadWorkspace(
    preferredCourseId?: string | null,
  ): Promise<Workspace>;
}

export function createWorkspaceApi(
  loadSession: () => Promise<AppSession> = getSession,
): WorkspaceApi {
  return {
    async readWorkspace(
      preferredCourseId = null,
      today = shanghaiToday(),
    ) {
      const session = await loadSession();
      return readWorkspaceWithSession(
        session,
        preferredCourseId,
        today,
      );
    },

    async catchUpAndReadWorkspace(preferredCourseId = null) {
      const session = await loadSession();
      const catchUp = await session.backend.tasks.catchUpOverdue();
      const workspace = await readWorkspaceWithSession(
        session,
        preferredCourseId,
        catchUp.today,
      );
      return { ...workspace, catchUp };
    },
  };
}

const defaultWorkspaceApi = createWorkspaceApi();

export function readWorkspace(
  preferredCourseId: string | null = null,
  today: string = shanghaiToday(),
): Promise<Workspace> {
  return defaultWorkspaceApi.readWorkspace(preferredCourseId, today);
}

export function catchUpAndReadWorkspace(
  preferredCourseId: string | null = null,
): Promise<Workspace> {
  return defaultWorkspaceApi.catchUpAndReadWorkspace(preferredCourseId);
}

export function toUiError(error: unknown): UiError {
  if (isBackendError(error)) {
    return { code: error.code, message: error.message };
  }
  if (error instanceof Error) {
    return {
      code: error.name || "ERROR",
      message: error.message || String(error),
    };
  }
  return { code: "UNKNOWN", message: String(error) };
}

export function mergeCourseSummaries(
  previous: CourseSummaryDTO[],
  next: CourseSummaryDTO[],
): CourseSummaryDTO[] {
  // Saved positions take precedence over the in-session fallback.
  if (next.every((course) => course.sortIndex !== undefined)) return next;
  const nextById = new Map(next.map((course) => [course.id, course]));
  const merged: CourseSummaryDTO[] = [];
  const seen = new Set<string>();

  for (const course of previous) {
    const latest = nextById.get(course.id);
    if (latest) {
      merged.push(latest);
      seen.add(latest.id);
    }
  }

  for (const course of next) {
    if (!seen.has(course.id)) {
      merged.push(course);
    }
  }

  return merged;
}

export function clampDailyEpisodes(value: number): number {
  if (!Number.isFinite(value)) return MIN_DAILY_EPISODES;
  return Math.min(
    MAX_DAILY_EPISODES,
    Math.max(MIN_DAILY_EPISODES, Math.round(value)),
  );
}

export interface UseWorkspaceOptions {
  onSelectedCourseChanged?: (workspace: Workspace) => void;
  api?: WorkspaceApi;
}

export interface UseWorkspaceResult {
  bootAttempt: number;
  boot: BootState;
  workspace: Workspace | null;
  dailyEpisodesText: string;
  setDailyEpisodesText: Dispatch<SetStateAction<string>>;
  retry: () => void;
  readWorkspace: (
    preferredCourseId?: string | null,
    today?: string,
  ) => Promise<Workspace>;
  updateWorkspace: (patch: Partial<Workspace>) => void;
  refreshWorkspace: (
    preferredCourseId?: string,
    today?: string,
  ) => Promise<Workspace>;
}

export function useWorkspace(
  options: UseWorkspaceOptions = {},
): UseWorkspaceResult {
  const [bootAttempt, setBootAttempt] = useState(0);
  const [boot, setBoot] = useState<BootState>({ kind: "loading" });
  const [dailyEpisodesText, setDailyEpisodesText] = useState("2");
  const workspaceRef = useRef<Workspace | null>(null);
  const refreshSequenceRef = useRef(0);
  const workspaceApiRef = useRef<WorkspaceApi>(
    options.api ?? defaultWorkspaceApi,
  );
  const onSelectedCourseChangedRef = useRef(
    options.onSelectedCourseChanged,
  );

  workspaceApiRef.current = options.api ?? defaultWorkspaceApi;
  onSelectedCourseChangedRef.current = options.onSelectedCourseChanged;

  function commitBoot(next: BootState) {
    workspaceRef.current = next.kind === "ready" ? next.workspace : null;
    setBoot(next);
  }

  useEffect(() => {
    let active = true;
    refreshSequenceRef.current += 1;
    commitBoot({ kind: "loading" });

    void workspaceApiRef.current
      .catchUpAndReadWorkspace()
      .then((workspace) => {
        if (!active) return;
        setDailyEpisodesText(
          String(
            clampDailyEpisodes(
              workspace.course?.activePlan?.dailyEpisodes ??
                workspace.settings.defaultDailyEpisodes,
            ),
          ),
        );
        commitBoot({ kind: "ready", workspace });
      })
      .catch((error: unknown) => {
        if (active) {
          commitBoot({ kind: "error", error: toUiError(error) });
        }
      });

    return () => {
      active = false;
    };
  }, [bootAttempt]);

  const workspace = boot.kind === "ready" ? boot.workspace : null;

  function updateWorkspace(patch: Partial<Workspace>) {
    const current = workspaceRef.current;
    if (!current) return;
    const next = { ...current, ...patch };
    workspaceRef.current = next;
    setBoot({ kind: "ready", workspace: next });
  }

  async function refreshWorkspace(
    preferredCourseId?: string,
    today?: string,
  ): Promise<Workspace> {
    const sequence = refreshSequenceRef.current + 1;
    refreshSequenceRef.current = sequence;
    const previousWorkspace = workspaceRef.current;
    const previousCourses = previousWorkspace?.courses ?? [];
    const previousCourseId = previousWorkspace?.course?.id ?? null;
    const currentCourseId =
      preferredCourseId ?? previousWorkspace?.course?.id ?? null;
    const next = await workspaceApiRef.current.readWorkspace(
      currentCourseId,
      today,
    );
    const mergedNext: Workspace = {
      ...next,
      courses: mergeCourseSummaries(previousCourses, next.courses),
      catchUp: next.catchUp,
    };
    if (sequence !== refreshSequenceRef.current) {
      return mergedNext;
    }
    workspaceRef.current = mergedNext;
    setBoot({ kind: "ready", workspace: mergedNext });
    if (mergedNext.course?.id !== previousCourseId) {
      setDailyEpisodesText(
        String(
          clampDailyEpisodes(
            mergedNext.course?.activePlan?.dailyEpisodes ??
              mergedNext.settings.defaultDailyEpisodes,
          ),
        ),
      );
      onSelectedCourseChangedRef.current?.(mergedNext);
    }
    return mergedNext;
  }

  function retry() {
    setBootAttempt((value) => value + 1);
  }

  function readCurrentWorkspace(
    preferredCourseId: string | null = null,
    today: string = shanghaiToday(),
  ): Promise<Workspace> {
    return workspaceApiRef.current.readWorkspace(
      preferredCourseId,
      today,
    );
  }

  return {
    bootAttempt,
    boot,
    workspace,
    dailyEpisodesText,
    setDailyEpisodesText,
    retry,
    readWorkspace: readCurrentWorkspace,
    updateWorkspace,
    refreshWorkspace,
  };
}
