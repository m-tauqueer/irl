import { columnsOf, decodeCsv, readCsv } from "./csv.js";
import { isInstagramContent, parseInstagramContent } from "./instagram-content.js";
import { parseLinkedInWorkbook } from "./linkedin.js";
import { EXPORT_FILE_LIMITS, ExportFileError, type ParsedExport } from "./types.js";
import { isXContent, parseXContent } from "./x-content.js";
import { openXlsx } from "./xlsx.js";

export { EXPORT_FILE_LIMITS, ExportFileError, cleanText, type ExportFormat, type ExportPost, type ExportRefusal, type ParsedExport, type RowSkip, type SkippedRow } from "./types.js";
export { xPostTime } from "./x-content.js";

/** Recognises a platform's file from its content (never its name) and reads it, or refuses it with a reason. */
export function parseExportFile(bytes: Uint8Array): ParsedExport {
  if (bytes.byteLength === 0) throw new ExportFileError("EMPTY");
  if (bytes.byteLength > EXPORT_FILE_LIMITS.maxBytes) throw new ExportFileError("TOO_LARGE", String(EXPORT_FILE_LIMITS.maxBytes));
  const starts = (...magic: number[]) => magic.every((byte, index) => bytes[index] === byte);
  if (starts(0x50, 0x4b)) return parseLinkedInWorkbook(openXlsx(bytes));
  if (starts(0xd0, 0xcf, 0x11, 0xe0)) throw new ExportFileError("OLD_EXCEL");
  const table = readCsv(decodeCsv(bytes));
  const header = table[0];
  if (!header) throw new ExportFileError("EMPTY");
  if (header[0]!.startsWith("Aggregated engagement metrics for your organic")) throw new ExportFileError("LINKEDIN_PAGE_FILE");
  const columns = columnsOf(header);
  const has = (...names: string[]) => names.every((name) => columns.has(name));
  if (has("observed_at")) throw new ExportFileError("OWN_CSV");
  if (has("date", "impressions", "unfollows") && !has("post id")) throw new ExportFileError("X_DAILY_TOTALS");
  if (has("post title", "post link", "campaign name")) throw new ExportFileError("LINKEDIN_PAGE_FILE");
  const x = isXContent(columns);
  if (!x && !isInstagramContent(columns)) throw new ExportFileError("UNKNOWN_FORMAT", header.join(", "));
  if (table.length < 2) throw new ExportFileError("NO_ROWS");
  return x ? parseXContent(table, columns) : parseInstagramContent(table, columns);
}
