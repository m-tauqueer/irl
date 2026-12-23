import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("no query takes the newest or oldest reading without leaving out withdrawn and replaced ones", () => {
  const packages = fileURLToPath(new URL("../../../", import.meta.url));
  const found: string[] = [];
  for (const folder of ["identity/src/", "queue/src/", "../apps/api/src/", "../apps/worker/src/"]) for (const name of readdirSync(`${packages}${folder}`).filter((file) => file.endsWith(".ts"))) {
    const text = readFileSync(`${packages}${folder}${name}`, "utf8");
    for (const match of text.matchAll(/(?:max|min)\((?:\w+\.)?observed_at\)[^`]*?FROM (?:post|account)_snapshots/g)) {
      // The rest of this subquery or statement. A collected reading cannot be withdrawn (a database rule).
      const rest = text.slice(match.index, match.index + match[0].length + 260);
      found.push(name);
      assert.match(rest, /inEffect\(|source_kind = 'OFFICIAL_API'/, `${name}: ${rest.replace(/\s+/g, " ")}`);
    }
  }
  assert.ok(found.includes("report-evidence.ts") && found.length >= 6, found.join(", "));
});
