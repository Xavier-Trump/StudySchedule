import { readFile } from "node:fs/promises";
import { PlannerError } from "./errors.ts";
import { planCourse } from "./planner.ts";
import type { PlannerInput } from "./types.ts";

async function readInput(): Promise<PlannerInput> {
  const file = process.argv[2];
  if (!file) {
    throw new PlannerError(
      "USAGE_ERROR",
      "用法: node --experimental-strip-types src/cli.ts <input.json>",
    );
  }
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      throw new PlannerError("INPUT_NOT_FOUND", "找不到输入文件", { file });
    }
    throw new PlannerError("INPUT_READ_FAILED", "读取输入文件失败", {
      file,
    });
  }
  try {
    return JSON.parse(text) as PlannerInput;
  } catch {
    throw new PlannerError("INPUT_INVALID", "输入文件不是合法 JSON", {
      file,
    });
  }
}

async function main(): Promise<void> {
  try {
    const input = await readInput();
    const preview = planCourse(input);
    process.stdout.write(`${JSON.stringify({ ok: true, data: preview }, null, 2)}\n`);
  } catch (error) {
    const normalized =
      error instanceof PlannerError
        ? error
        : new PlannerError("INTERNAL_ERROR", "规划器内部错误", {
            errorType:
              error instanceof Error ? error.name : typeof error,
          });
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: false,
          error: {
            code: normalized.code,
            message: normalized.message,
            details: normalized.details,
          },
        },
        null,
        2,
      )}\n`,
    );
    process.exitCode = 1;
  }
}

await main();
