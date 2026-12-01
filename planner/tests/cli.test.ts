import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cliPath = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const projectRoot = fileURLToPath(new URL("..", import.meta.url));

function runCli(file: string) {
  const result = spawnSync(
    process.execPath,
    ["--experimental-strip-types", cliPath, file],
    {
      cwd: projectRoot,
      encoding: "utf8",
    },
  );
  return {
    status: result.status,
    stderr: result.stderr,
    body: JSON.parse(result.stdout) as Record<string, any>,
  };
}

test("CLI 三种模式示例均返回 ok=true", () => {
  const cases = [
    ["examples/daily-minutes.json", "daily_minutes"],
    ["examples/daily-episodes.json", "daily_episodes"],
    ["examples/deadline.json", "deadline"],
  ] as const;
  for (const [file, mode] of cases) {
    const result = runCli(file);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.body.ok, true);
    assert.equal(result.body.data.mode, mode);
    assert.equal(result.body.data.coverageOk, true);
  }
});

test("CLI 非法 JSON、缺失参数和不存在文件均返回结构化错误", () => {
  const dir = mkdtempSync(join(tmpdir(), "kaoyan-m0-cli-"));
  try {
    const malformed = join(dir, "malformed.json");
    writeFileSync(malformed, "{", "utf8");
    const invalid = runCli(malformed);
    assert.equal(invalid.status, 1);
    assert.equal(invalid.body.ok, false);
    assert.equal(invalid.body.error.code, "INPUT_INVALID");

    const missingParams = join(dir, "missing-params.json");
    writeFileSync(
      missingParams,
      JSON.stringify({
        today: "2026-11-25",
        course: {
          id: "c_1",
          episodes: [{ id: "e_1", ordinal: 1, durationSec: 600 }],
        },
      }),
      "utf8",
    );
    const invalidParams = runCli(missingParams);
    assert.equal(invalidParams.status, 1);
    assert.equal(invalidParams.body.error.code, "VALIDATION_FAILED");

    const missing = runCli(join(dir, "does-not-exist.json"));
    assert.equal(missing.status, 1);
    assert.equal(missing.body.error.code, "INPUT_NOT_FOUND");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
