import { fail } from "./errors.ts";
import type { CourseInput, EpisodeInput, TaskInput } from "./types.ts";

export interface RemoteEpisode {
  videoKey: string;
  title: string;
  bvid?: string | null;
  cid?: number | null;
  page?: number | null;
  durationSec: number;
  available?: boolean;
  coverUrl?: string | null;
}

export interface RefreshDiff {
  added: Array<{ videoKey: string; title: string; durationSec: number }>;
  readded: Array<{ episodeId: string; videoKey: string }>;
  removed: Array<{ episodeId: string; videoKey: string }>;
  durationChanged: Array<{
    episodeId: string;
    oldDurationSec: number;
    newDurationSec: number;
  }>;
  titleChanged: Array<{ episodeId: string; oldTitle: string; newTitle: string }>;
  coverChanged: Array<{ episodeId: string }>;
  cidChanged: Array<{ episodeId: string }>;
}

export interface RefreshResult {
  course: CourseInput;
  diff: RefreshDiff;
  planStale: boolean;
}

function emptyDiff(): RefreshDiff {
  return {
    added: [],
    readded: [],
    removed: [],
    durationChanged: [],
    titleChanged: [],
    coverChanged: [],
    cidChanged: [],
  };
}

export function applyRefresh(
  course: CourseInput,
  remoteEpisodes: RemoteEpisode[],
): RefreshResult {
  const updated = structuredClone(course);
  const diff = emptyDiff();
  const byKey = new Map<string, EpisodeInput>();
  for (const episode of updated.episodes) {
    if (episode.videoKey) byKey.set(episode.videoKey, episode);
  }
  const seenRemote = new Set<string>();
  let nextOrdinal =
    updated.episodes.reduce(
      (max, episode) => Math.max(max, episode.ordinal),
      0,
    ) + 1;
  let planStale = false;

  for (const remote of remoteEpisodes) {
    if (seenRemote.has(remote.videoKey)) continue;
    seenRemote.add(remote.videoKey);
    if (!remote.videoKey) {
      fail("VALIDATION_FAILED", "远端 Episode 缺少 videoKey");
    }
    if (!Number.isInteger(remote.durationSec) || remote.durationSec < 0) {
      fail("VALIDATION_FAILED", `远端 Episode 时长非法: ${remote.videoKey}`);
    }
    const existing = byKey.get(remote.videoKey);
    if (!existing) {
      if (remote.available === false) continue;
      const added: EpisodeInput = {
        id: `ep_added_${remote.videoKey.replace(/[^A-Za-z0-9]+/g, "_")}`,
        ordinal: nextOrdinal,
        videoKey: remote.videoKey,
        title: remote.title,
        bvid: remote.bvid ?? null,
        cid: remote.cid ?? null,
        page: remote.page ?? null,
        durationSec: remote.durationSec,
        coverUrl: remote.coverUrl ?? null,
        available: remote.available !== false,
        excludedFromPlan: false,
        positionSec: 0,
        tasks: [],
      };
      nextOrdinal += 1;
      updated.episodes.push(added);
      diff.added.push({
        videoKey: remote.videoKey,
        title: remote.title,
        durationSec: remote.durationSec,
      });
      planStale = true;
      continue;
    }

    if (remote.available === false) {
      if (existing.available !== false) {
        existing.available = false;
        diff.removed.push({
          episodeId: existing.id,
          videoKey: remote.videoKey,
        });
        planStale = true;
      }
      continue;
    }

    if (existing.available === false && remote.available !== false) {
      diff.readded.push({
        episodeId: existing.id,
        videoKey: remote.videoKey,
      });
      planStale = true;
    }
    if (existing.durationSec !== remote.durationSec) {
      diff.durationChanged.push({
        episodeId: existing.id,
        oldDurationSec: existing.durationSec,
        newDurationSec: remote.durationSec,
      });
      if (
        existing.available !== false &&
        existing.excludedFromPlan !== true
      ) {
        planStale = true;
      }
      existing.durationSec = remote.durationSec;
    }
    if ((existing.title ?? "") !== remote.title) {
      diff.titleChanged.push({
        episodeId: existing.id,
        oldTitle: existing.title ?? "",
        newTitle: remote.title,
      });
      existing.title = remote.title;
    }
    if ((existing.coverUrl ?? null) !== (remote.coverUrl ?? null)) {
      diff.coverChanged.push({ episodeId: existing.id });
      existing.coverUrl = remote.coverUrl ?? null;
    }
    if ((existing.cid ?? null) !== (remote.cid ?? null)) {
      diff.cidChanged.push({ episodeId: existing.id });
      existing.cid = remote.cid ?? null;
    }
    existing.available = remote.available !== false;
    existing.bvid = remote.bvid ?? existing.bvid ?? null;
    existing.page = remote.page ?? existing.page ?? null;
  }

  for (const episode of updated.episodes) {
    if (!episode.videoKey || seenRemote.has(episode.videoKey)) continue;
    if (episode.available === false) continue;
    episode.available = false;
    diff.removed.push({
      episodeId: episode.id,
      videoKey: episode.videoKey,
    });
    planStale = true;
  }

  return { course: updated, diff, planStale };
}

export function snapshotTasks(course: CourseInput): string {
  const tasks: TaskInput[] = course.episodes.flatMap(
    (episode) => episode.tasks ?? [],
  );
  return JSON.stringify(
    tasks
      .map((task) => ({ ...task }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  );
}
