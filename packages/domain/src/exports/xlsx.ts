import { inflateRawSync } from "node:zlib";
import { EXPORT_FILE_LIMITS, ExportFileError } from "./types.js";

// A minimal .xlsx reader: names of sheets and the plain values of one sheet. It never evaluates a formula, never
// follows a link, never resolves an XML entity, and unpacks only the parts it needs, under a fixed total size.

// The largest part in a real file is 12 KB. These sizes allow a year of daily rows many times over.
const LIMITS = Object.freeze({ entries: 200, partBytes: 2 * 1024 * 1024, totalBytes: 4 * 1024 * 1024, cells: 100_000, sheets: 50, depth: 32, elements: 300_000, tagChars: 8192, nameChars: 100, attributes: 40 });
const broken = (): never => { throw new ExportFileError("BROKEN_XLSX"); };
const unsafe = (): never => { throw new ExportFileError("UNSAFE_XLSX"); };

interface Entry { method: number; packed: number; size: number; offset: number }

function directory(file: Buffer): Map<string, Entry> {
  let end = -1;
  for (let at = file.length - 22; at >= Math.max(0, file.length - 22 - 65_535); at -= 1) if (file.readUInt32LE(at) === 0x06054b50) { end = at; break; }
  if (end < 0) broken();
  const count = file.readUInt16LE(end + 10);
  let at = file.readUInt32LE(end + 16);
  // Split archives and the 64-bit form are never needed for a file this small.
  if (file.readUInt16LE(end + 4) !== 0 || file.readUInt16LE(end + 6) !== 0 || file.readUInt16LE(end + 8) !== count || count === 0xffff || at === 0xffffffff) unsafe();
  if (count > LIMITS.entries) unsafe();
  const entries = new Map<string, Entry>();
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > end || file.readUInt32LE(at) !== 0x02014b50) broken();
    const flags = file.readUInt16LE(at + 8), nameLength = file.readUInt16LE(at + 28);
    const next = at + 46 + nameLength + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32);
    if (next > end) broken();
    if (flags & 0x2041) unsafe(); // encrypted
    const name = file.toString("utf8", at + 46, at + 46 + nameLength);
    if (entries.has(name)) unsafe();
    entries.set(name, { method: file.readUInt16LE(at + 10), packed: file.readUInt32LE(at + 20), size: file.readUInt32LE(at + 24), offset: file.readUInt32LE(at + 42) });
    at = next;
  }
  return entries;
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };
function unescapeXml(value: string): string {
  if (!value.includes("&")) return value;
  return value.replace(/&([^;&]{0,12});?/g, (whole, name: string) => {
    if (!whole.endsWith(";")) return broken();
    const named = NAMED[name];
    if (named !== undefined) return named;
    const code = /^#(?:x([0-9a-fA-F]{1,6})|(\d{1,7}))$/.exec(name);
    const point = code ? (code[1] ? parseInt(code[1], 16) : Number(code[2])) : 0;
    // Only the five standard names exist here, because a document type is never accepted.
    if (point < 1 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return unsafe();
    return String.fromCodePoint(point);
  });
}

interface Handler { open?(name: string, attributes: Map<string, string>): void; text?(value: string): void; close?(name: string): void }
const local = (name: string) => name.slice(name.indexOf(":") + 1);
const SPACE = new Set([" ", "\t", "\r", "\n"]);

/** One tag, read once from left to right: every character is looked at a fixed number of times. */
function readTag(xml: string, from: number): { name: string; attributes: Map<string, string>; closing: boolean; empty: boolean; end: number } {
  const stop = Math.min(xml.length, from + LIMITS.tagChars);
  let at = from;
  const space = () => { while (at < stop && SPACE.has(xml[at]!)) at += 1; };
  const word = (): string => {
    const start = at;
    while (at < stop && /[A-Za-z0-9_:.-]/.test(xml[at]!)) at += 1;
    if (at === start) broken();
    if (at - start > LIMITS.nameChars) unsafe();
    return xml.slice(start, at);
  };
  const closing = xml[at] === "/";
  if (closing) at += 1;
  const name = word();
  const attributes = new Map<string, string>();
  for (;;) {
    space();
    if (at >= stop) return xml.length > stop ? unsafe() : broken();
    if (xml[at] === ">") return { name, attributes, closing, empty: false, end: at + 1 };
    if (xml[at] === "/" && xml[at + 1] === ">" && !closing) return { name, attributes, closing, empty: true, end: at + 2 };
    if (closing) broken();
    const key = word();
    space();
    if (xml[at] !== "=") broken();
    at += 1;
    space();
    const quote = xml[at];
    if (quote !== "\"" && quote !== "'") broken();
    const start = at += 1;
    while (at < stop && xml[at] !== quote) at += 1;
    if (at >= stop) return xml.length > stop ? unsafe() : broken();
    if (attributes.has(key)) broken();
    if (attributes.size >= LIMITS.attributes) unsafe();
    attributes.set(key, unescapeXml(xml.slice(start, at)));
    at += 1;
  }
}

function walkXml(xml: string, handler: Handler): void {
  const stack: string[] = [];
  let at = 0, elements = 0;
  while (at < xml.length) {
    const open = xml.indexOf("<", at);
    const text = xml.slice(at, open < 0 ? xml.length : open);
    if (text && stack.length > 0) handler.text?.(unescapeXml(text));
    if (open < 0) break;
    if ((elements += 1) > LIMITS.elements) unsafe();
    const past = (mark: string, from: number): number => { const end = xml.indexOf(mark, from); return end < 0 ? broken() : end; };
    if (xml.startsWith("<?", open)) { at = past("?>", open) + 2; continue; }
    if (xml.startsWith("<!--", open)) { at = past("-->", open + 4) + 3; continue; }
    if (xml.startsWith("<![CDATA[", open)) { const end = past("]]>", open); handler.text?.(xml.slice(open + 9, end)); at = end + 3; continue; }
    if (xml[open + 1] === "!") unsafe(); // DOCTYPE and ENTITY
    const tag = readTag(xml, open + 1);
    at = tag.end;
    if (tag.closing) { if (stack.pop() !== tag.name) broken(); handler.close?.(local(tag.name)); continue; }
    handler.open?.(local(tag.name), tag.attributes);
    if (tag.empty) handler.close?.(local(tag.name));
    else { stack.push(tag.name); if (stack.length > LIMITS.depth) unsafe(); }
  }
  if (stack.length > 0) broken();
}

export interface Workbook {
  sheets: string[];
  /** Cell texts by row number, then by column (0 is A). Absent rows and cells are blank. */
  read(sheet: string): Map<number, string[]>;
}

export function openXlsx(bytes: Uint8Array): Workbook {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (file.length < 22) broken();
  const entries = directory(file);
  let unpacked = 0;
  function part(name: string): string {
    const entry = entries.get(name);
    if (!entry) return broken();
    const { offset, packed, size, method } = entry;
    unpacked += size;
    // The stated size is checked first and enforced while unpacking, so a false one gains nothing.
    if (size > LIMITS.partBytes || unpacked > LIMITS.totalBytes) unsafe();
    if (offset + 30 > file.length || file.readUInt32LE(offset) !== 0x04034b50) broken();
    const start = offset + 30 + file.readUInt16LE(offset + 26) + file.readUInt16LE(offset + 28);
    if (start + packed > file.length) broken();
    const raw = file.subarray(start, start + packed);
    let data: Buffer;
    if (method === 0) data = raw;
    else if (method === 8) {
      try { data = inflateRawSync(raw, { maxOutputLength: Math.max(1, size) }); }
      catch (error) { return (error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE" ? unsafe() : broken(); }
    } else return unsafe();
    if (data.length !== size) broken();
    try { return new TextDecoder("utf-8", { fatal: true }).decode(data); } catch { return broken(); }
  }

  const targets = new Map<string, string>();
  walkXml(part("xl/_rels/workbook.xml.rels"), { open(name, attributes) {
    if (name !== "Relationship" || attributes.get("TargetMode") === "External") return;
    const target = /^(?:\/xl\/)?((?:worksheets\/)?[A-Za-z0-9_-]+\.xml)$/.exec(attributes.get("Target") ?? "")?.[1];
    if (target && attributes.has("Id")) targets.set(attributes.get("Id")!, `xl/${target}`);
  } });
  const sheets = new Map<string, string>();
  walkXml(part("xl/workbook.xml"), { open(name, attributes) {
    if (name !== "sheet") return;
    const link = [...attributes].find(([key]) => /^\w+:id$/.test(key))?.[1];
    if (sheets.size >= LIMITS.sheets) unsafe();
    sheets.set(attributes.get("name") ?? "", targets.get(link ?? "") ?? "");
  } });

  let shared: string[] | undefined;
  function sharedStrings(): string[] {
    if (shared) return shared;
    const values: string[] = [];
    if (!entries.has("xl/sharedStrings.xml")) return shared = values;
    let current: string | null = null, inText = false, phonetic = false;
    walkXml(part("xl/sharedStrings.xml"), {
      open(name) { if (name === "si") current = ""; else if (name === "rPh") phonetic = true; else if (name === "t") inText = !phonetic; },
      text(value) { if (inText && current !== null) current += value; },
      close(name) { if (name === "t") inText = false; else if (name === "rPh") phonetic = false; else if (name === "si") { values.push(current ?? ""); current = null; if (values.length > LIMITS.cells) unsafe(); } },
    });
    return shared = values;
  }

  return {
    sheets: [...sheets.keys()],
    read(sheet) {
      const path = sheets.get(sheet);
      if (!path) return broken();
      const strings = sharedStrings();
      const rows = new Map<number, string[]>();
      let row = 0, column = 0, type = "n", value = "", inValue = false, cells = 0;
      walkXml(part(path), {
        open(name, attributes) {
          if (name === "row") {
            row = attributes.has("r") ? Number(attributes.get("r")) : row + 1;
            column = -1;
            if (!Number.isSafeInteger(row) || row < 1 || row > EXPORT_FILE_LIMITS.maxRows || rows.has(row)) unsafe();
            rows.set(row, []);
          } else if (name === "c") {
            const letters = /^([A-Z]{1,3})\d+$/.exec(attributes.get("r") ?? "")?.[1];
            column = letters ? Array.from(letters).reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1 : column + 1;
            if (row === 0 || column >= EXPORT_FILE_LIMITS.maxColumns || (cells += 1) > LIMITS.cells) unsafe();
            type = attributes.get("t") ?? "n";
            value = "";
          } else if (name === "f") throw new ExportFileError("XLSX_FORMULAS", sheet);
          else if (name === "v" || name === "t") inValue = true;
        },
        text(part) { if (inValue) { value += part; if (value.length > EXPORT_FILE_LIMITS.maxFieldChars) unsafe(); } },
        close(name) {
          if (name === "v" || name === "t") inValue = false;
          else if (name === "c") {
            const text = type === "s" ? (/^\d{1,7}$/.test(value) ? strings[Number(value)] : undefined) : type === "n" ? value.replace(/^(\d+)\.0+$/, "$1") : value;
            if (text === undefined) broken();
            const cellsOfRow = rows.get(row)!;
            while (cellsOfRow.length < column) cellsOfRow.push("");
            cellsOfRow[column] = text!;
          }
        },
      });
      return rows;
    },
  };
}
