import { run } from "node:test";
import { fileURLToPath } from "node:url";

// Observe the actual assertion failure. A spawn error or an arbitrary nonzero
// command exit is not evidence that the verification gate caught a bad test.
const stream = run({ files: [fileURLToPath(new URL("./intentional-failure.test.mjs", import.meta.url))], isolation: "none" });
let expectedFailures = 0;
let unexpected = false;
let output = "";
for await (const event of stream) {
  if (event.type === "test:stdout" || event.type === "test:stderr") output += event.data.message;
  if (event.type === "test:pass") unexpected = true;
  if (event.type === "test:fail") {
    if (event.data.name === "representative fixture fails on purpose" && event.data.details.error?.cause?.code === "ERR_ASSERTION") expectedFailures += 1;
    else unexpected = true;
  }
}
if (expectedFailures !== 1 || unexpected) {
  process.stderr.write("the verification gate did not observe the intended assertion failure\n");
  process.exit(1);
}
if (/postgres(?:ql)?:\/\//i.test(output) || /SESSION_SECRET=/.test(output)) {
  process.stderr.write("the red fixture printed a secret\n");
  process.exit(1);
}
process.stdout.write("red fixture failed as expected and printed no secrets\n");
