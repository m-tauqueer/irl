import { Worker } from "node:worker_threads";
import { ExportFileError, type ExportRefusal, type ParsedExport } from "./types.js";

const MAX_RUNNING = 2;
const MAX_WAITING = 20;
const TIME_LIMIT_MS = 10_000;

let running = 0;
const waiting: Array<() => void> = [];

/**
 * Reads an uploaded file on its own thread, so nobody else's request waits for it. The readers do linear work under
 * fixed limits; the time and memory limits here are the second line, for a file nobody thought of.
 */
export async function readExportFile(bytes: Uint8Array, options: { timeLimitMs?: number } = {}): Promise<ParsedExport> {
  if (running >= MAX_RUNNING) {
    if (waiting.length >= MAX_WAITING) throw new ExportFileError("READER_BUSY");
    await new Promise<void>((resolve) => { waiting.push(resolve); });
  } else running += 1;
  try { return await onThread(bytes, options.timeLimitMs ?? TIME_LIMIT_MS); }
  // The place is handed to the next one in line, or given back.
  finally { const next = waiting.shift(); if (next) next(); else running -= 1; }
}

function onThread(bytes: Uint8Array, timeLimitMs: number): Promise<ParsedExport> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./worker.js", import.meta.url), { workerData: bytes, execArgv: [], env: {}, resourceLimits: { maxOldGenerationSizeMb: 256 } });
    const settle = (work: () => void) => { clearTimeout(timer); work(); void worker.terminate(); };
    const timer = setTimeout(() => settle(() => reject(new ExportFileError("TOO_SLOW"))), timeLimitMs);
    worker.once("message", (answer: { parsed: ParsedExport } | { reason: ExportRefusal; found: string | null }) =>
      settle(() => "parsed" in answer ? resolve(answer.parsed) : reject(new ExportFileError(answer.reason, answer.found))));
    worker.once("error", (error: Error & { code?: string }) => settle(() => reject(error.code === "ERR_WORKER_OUT_OF_MEMORY" ? new ExportFileError("TOO_SLOW") : error)));
    worker.once("exit", () => settle(() => reject(new Error("the file reader stopped without an answer"))));
  });
}
