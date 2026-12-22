import { EXPORT_FILE_LIMITS, ExportFileError } from "./types.js";

/** UTF-8 only. A byte order mark is dropped; other encodings are refused instead of guessed. */
export function decodeCsv(bytes: Uint8Array): string {
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { throw new ExportFileError("NOT_UTF8"); }
  if (text.includes("\u0000")) throw new ExportFileError("NOT_UTF8");
  return text;
}

/** RFC 4180: comma separated, optional quotes, "" for a quote. Bounded, and values are never evaluated. */
export function readCsv(text: string): string[][] {
  const { maxRows, maxColumns, maxFieldChars } = EXPORT_FILE_LIMITS;
  const rows: string[][] = [];
  let row: string[] = [];
  let at = 0, lines = 0;
  const endRow = () => {
    // Blank lines are free in a file, but not to read.
    if ((lines += 1) > 2 * maxRows + 2) throw new ExportFileError("TOO_MANY_ROWS", String(maxRows));
    // A blank line is not a record.
    if (!(row.length === 1 && row[0]!.trim() === "")) rows.push(row);
    row = [];
    if (rows.length > maxRows + 1) throw new ExportFileError("TOO_MANY_ROWS", String(maxRows));
  };
  const add = (field: string) => {
    if (field.length > maxFieldChars) throw new ExportFileError("FIELD_TOO_LONG", String(rows.length + 1));
    row.push(field);
    if (row.length > maxColumns) throw new ExportFileError("BROKEN_CSV", String(rows.length + 1));
  };
  const plain = /[^",\r\n]*/y;
  while (at < text.length) {
    let field = "";
    if (text[at] === "\"") {
      at += 1;
      for (;;) {
        const close = text.indexOf("\"", at);
        if (close < 0) throw new ExportFileError("BROKEN_CSV", String(rows.length + 1));
        field += text.slice(at, close);
        at = close + 1;
        if (field.length > maxFieldChars) throw new ExportFileError("FIELD_TOO_LONG", String(rows.length + 1));
        if (text[at] !== "\"") break;
        field += "\"";
        at += 1;
      }
    } else {
      plain.lastIndex = at;
      field = plain.exec(text)![0];
      at += field.length;
    }
    add(field);
    const next = text[at];
    if (next === undefined) break;
    if (next === ",") { at += 1; if (at === text.length) add(""); continue; }
    if (next !== "\r" && next !== "\n") throw new ExportFileError("BROKEN_CSV", String(rows.length + 1));
    at += next === "\r" && text[at + 1] === "\n" ? 2 : 1;
    endRow();
  }
  if (row.length > 0) endRow();
  return rows;
}

export const columnKey = (name: string): string => name.normalize("NFC").trim().toLowerCase();

/** Column positions by name. A name used twice would make a value ambiguous, so the file is refused. */
export function columnsOf(header: string[]): Map<string, number> {
  const columns = new Map<string, number>();
  for (const [index, name] of header.entries()) {
    const key = columnKey(name);
    if (columns.has(key)) throw new ExportFileError("DUPLICATE_COLUMNS", name || "(blank)");
    columns.set(key, index);
  }
  return columns;
}
