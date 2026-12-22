import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { localInput, localInstant, refusalText, skipText } from "../lib/export-files.ts";

const source = readFileSync(new URL("../../../packages/domain/src/exports/types.ts", import.meta.url), "utf8");
const importer = readFileSync(new URL("../../../packages/identity/src/export-imports.ts", import.meta.url), "utf8");
const codes = (text: string, name: string) => [...text.slice(text.indexOf(`type ${name} =`)).split(";")[0]!.matchAll(/"([A-Z0-9_]+)"/g)].map((match) => match[1]!);
const FALLBACK = refusalText({});

test("every refusal the server can give has its own plain sentence", () => {
  const reasons = [...codes(source, "ExportRefusal"), ...codes(importer, "RefusalReason")];
  assert.ok(reasons.length > 25);
  const texts = reasons.map((reason) => refusalText({ reason, found: "7", at: "2026-10-20T12:00:00.000Z" }));
  for (const [index, text] of texts.entries()) { assert.notEqual(text, FALLBACK, reasons[index]); assert.doesNotMatch(text, /observation|undefined|null|[A-Z]{3,}_/, reasons[index]); }
  assert.equal(new Set(texts).size, texts.length);
  assert.match(refusalText({ reason: "UNKNOWN_FORMAT", found: "a, b" }), /contains “a, b”.*X analytics/);
  assert.equal(refusalText({ code: "CONFLICT" }), "The preview expired or the data changed. Nothing was imported. Preview the file again.");
});

test("every reason for leaving a row out is worded for one and for many", () => {
  const reasons = [...codes(source, "RowSkip"), ...codes(importer, "ExportRowSkip")];
  assert.ok(reasons.length > 15);
  for (const reason of reasons) {
    const [one, many] = [1, 1200].map((count) => skipText({ reason, count, rows: [] }, "2026-10-07T00:00:00.000Z"));
    assert.match(one!, /^1 (row|post) /, reason);
    assert.match(many!, /^1,200 (rows|posts) /, reason);
    assert.doesNotMatch(`${one} ${many}`, /cannot be used/, reason);
  }
  assert.match(skipText({ reason: "BEFORE_TRACKING", count: 3, rows: [] }, "2026-10-07T00:00:00.000Z"), /3 posts were published before 7 Oct 2026/);
});

test("a download time goes to the reader's clock and back without moving", () => {
  const at = Date.parse("2026-10-20T12:34:56.000Z");
  assert.equal(localInstant(localInput(at)), "2026-10-20T12:34:56.000Z");
  assert.equal(localInstant(""), null);
  assert.equal(localInstant("yesterday"), null);
});
