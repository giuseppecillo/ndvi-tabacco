import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import legacyPool from "./db";
import { pool } from "@workspace/db";

test("users, observations, plans and startup share exactly one operational pool", () => {
  assert.strictEqual(legacyPool, pool);
});

test("runtime modules cannot construct another database connection or read legacy URLs", () => {
  function check(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!["tools", "scripts", "diagnostics"].includes(entry.name)) check(path);
      } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
        const text = readFileSync(path, "utf8");
        assert.doesNotMatch(text, /new\s+(?:Pool|Client)\s*\(/, path);
        assert.doesNotMatch(text, /process\.env(?:\.(?:DATABASE_URL|NITROCROP_RUNTIME_DATABASE_URL)|\[\s*["'](?:DATABASE_URL|NITROCROP_RUNTIME_DATABASE_URL)["']\s*\])/, path);
      }
    }
  }
  check("src");
});
