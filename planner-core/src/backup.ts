import { fail } from "./errors.ts";
import type { SupersessionMapping } from "./mapping.ts";

export interface SupersessionBundle {
  schemaVersion: 1;
  exportedAt: string;
  taskSupersessions: SupersessionMapping[];
}

export function exportSupersessionBundle(
  mappings: SupersessionMapping[],
  exportedAt: string,
): string {
  const seenNewTaskIds = new Set<string>();
  for (const mapping of mappings) {
    if (!mapping.oldTaskId || !mapping.newTaskId) {
      fail("IMPORT_INVALID", "替代映射缺少任务 ID");
    }
    if (mapping.oldTaskId === mapping.newTaskId) {
      fail("IMPORT_INVALID", "旧任务和新任务不能相同", {
        taskId: mapping.oldTaskId,
      });
    }
    if (seenNewTaskIds.has(mapping.newTaskId)) {
      fail("IMPORT_INVALID", "同一新任务不能有多个旧来源", {
        newTaskId: mapping.newTaskId,
      });
    }
    seenNewTaskIds.add(mapping.newTaskId);
  }
  const bundle: SupersessionBundle = {
    schemaVersion: 1,
    exportedAt,
    taskSupersessions: mappings.map((item) => ({ ...item })),
  };
  return JSON.stringify(bundle);
}

export function importSupersessionBundle(text: string): SupersessionBundle {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail("IMPORT_INVALID", "替代映射备份不是合法 JSON");
  }
  if (!parsed || typeof parsed !== "object") {
    fail("IMPORT_INVALID", "替代映射备份结构非法");
  }
  const bundle = parsed as Partial<SupersessionBundle>;
  if (bundle.schemaVersion !== 1) {
    fail("IMPORT_INVALID", "不支持的 schemaVersion");
  }
  if (typeof bundle.exportedAt !== "string" || !bundle.exportedAt) {
    fail("IMPORT_INVALID", "缺少 exportedAt");
  }
  if (!Array.isArray(bundle.taskSupersessions)) {
    fail("IMPORT_INVALID", "缺少 taskSupersessions");
  }
  const seen = new Set<string>();
  const mappings: SupersessionMapping[] = [];
  for (const raw of bundle.taskSupersessions) {
    if (
      !raw ||
      typeof raw.oldTaskId !== "string" ||
      typeof raw.newTaskId !== "string" ||
      !raw.oldTaskId ||
      !raw.newTaskId
    ) {
      fail("IMPORT_INVALID", "替代映射缺少任务 ID");
    }
    if (
      raw.reason !== "REPLAN" &&
      raw.reason !== "POSITION_SPLIT" &&
      raw.reason !== "DURATION_CLIPPED"
    ) {
      fail("IMPORT_INVALID", `未知替代原因: ${String(raw.reason)}`);
    }
    if (raw.oldTaskId === raw.newTaskId) {
      fail("IMPORT_INVALID", "旧任务和新任务不能相同", {
        taskId: raw.oldTaskId,
      });
    }
    if (seen.has(raw.newTaskId)) {
      fail("IMPORT_INVALID", "同一新任务不能有多个旧来源", {
        newTaskId: raw.newTaskId,
      });
    }
    seen.add(raw.newTaskId);
    mappings.push({
      oldTaskId: raw.oldTaskId,
      newTaskId: raw.newTaskId,
      reason: raw.reason,
    });
  }
  return {
    schemaVersion: 1,
    exportedAt: bundle.exportedAt,
    taskSupersessions: mappings,
  };
}
