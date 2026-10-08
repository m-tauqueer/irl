import { spawnSync } from "node:child_process";

const result = spawnSync(process.execPath, ["--test", "scripts/intentional-failure.test.mjs"], {
  encoding: "utf8",
});
const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
if (result.status === 0) {
  process.stderr.write("the red fixture passed; the verification gate did not catch it\n");
  process.exit(1);
}
if (/postgres(?:ql)?:\/\//i.test(output) || /SESSION_SECRET=/.test(output)) {
  process.stderr.write("the red fixture printed a secret\n");
  process.exit(1);
}
process.stdout.write("red fixture failed as expected and printed no secrets\n");
