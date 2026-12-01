import test from "node:test";
import assert from "node:assert/strict";
import {
  readFileSync,
  readdirSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const SOURCE_DIR = new URL("../src/", import.meta.url);
const NODE_IMPORT_PATTERN =
  /(?:\bfrom\s+["']node:|\bimport\s*\(\s*["']node:|\brequire\s*\(\s*["']node:)/;

function listTypeScriptFiles(directory: URL): URL[] {
  const result: URL[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const child = new URL(`${entry.name}${entry.isDirectory() ? "/" : ""}`, directory);
    if (entry.isDirectory()) {
      result.push(...listTypeScriptFiles(child));
    } else if (entry.name.endsWith(".ts")) {
      result.push(child);
    }
  }
  return result;
}

test("根入口与除 Node SQLite 适配器外的源码均不导入 node: 内置模块", () => {
  const sourceRoot = fileURLToPath(SOURCE_DIR);
  const nodeAdapter = path.join(sourceRoot, "db", "nodeSqlite.ts");
  const violations: string[] = [];

  for (const fileUrl of listTypeScriptFiles(SOURCE_DIR)) {
    const filePath = fileURLToPath(fileUrl);
    if (filePath === nodeAdapter) continue;
    const source = readFileSync(filePath, "utf8");
    if (NODE_IMPORT_PATTERN.test(source)) {
      violations.push(path.relative(sourceRoot, filePath));
    }
  }

  assert.deepEqual(violations, []);

  const rootEntry = readFileSync(
    new URL("../src/index.ts", import.meta.url),
    "utf8",
  );
  assert.equal(NODE_IMPORT_PATTERN.test(rootEntry), false);
});
