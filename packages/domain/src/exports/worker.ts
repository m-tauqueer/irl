import { parentPort, workerData } from "node:worker_threads";
import { parseExportFile } from "./parse.js";
import { ExportFileError } from "./types.js";

// Reads one file and ends. See read.ts.
try { parentPort!.postMessage({ parsed: parseExportFile(workerData as Uint8Array) }); }
catch (error) {
  if (!(error instanceof ExportFileError)) throw error;
  parentPort!.postMessage({ reason: error.reason, found: error.found });
}
