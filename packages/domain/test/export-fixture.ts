import { deflateRawSync } from "node:zlib";

// Invented files in the layouts the platforms use. No real export is copied here.
export const X_HEADER = "Post id,Date,Post text,Post Link,Impressions,Likes,Engagements,Bookmarks,Shares,New follows,Replies,Reposts,Profile visits,Detail Expands,URL Clicks,Hashtag Clicks,Permalink Clicks";
export const X_OLD_HEADER = "Post id,Date,Post text,Link,Impressions,Likes,Engagements,Bookmarks,Share,New follows,Replies,Reposts,Profile visits,Detail expands,Url clicks,Hashtag clicks,Permalink clicks";
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const xId = (at: string, sequence = 1): string => String(((BigInt(Date.parse(at)) - 1288834974657n) << 22n) + BigInt(sequence));
export const xDay = (at: string): string => { const day = new Date(at); return `${DAYS[day.getUTCDay()]}, ${MONTHS[day.getUTCMonth()]} ${day.getUTCDate()}, ${day.getUTCFullYear()}`; };
export const quote = (value: string): string => /[",\r\n]/.test(value) ? `"${value.replaceAll("\"", "\"\"")}"` : value;
export function xRow(at: string, counts: { impressions?: string; likes?: string; replies?: string; reposts?: string } = {}, options: { text?: string; handle?: string; id?: string; date?: string; link?: string } = {}): string {
  const id = options.id ?? xId(at);
  return [id, quote(options.date ?? xDay(at)), quote(options.text ?? "An invented post"), options.link ?? `https://x.com/${options.handle ?? "Demo_Writer"}/status/${id}`,
    counts.impressions ?? "100", counts.likes ?? "10", "15", "1", "0", "0", counts.replies ?? "2", counts.reposts ?? "3", "4", "5", "0", "0", "0"].join(",");
}

export const IG_HEADER = "Post ID,Account ID,Account username,Account name,Description,Duration (sec),Publish time,Permalink,Post type,Data comment,Date,Views,Reach,Likes,Shares,Follows,Comments,Saves";
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
export function igCode(at: string): string {
  let id = (BigInt(Date.parse(at)) - 1314220021721n) << 23n;
  let code = "";
  for (let index = 0; index < 11; index += 1) { code = ALPHABET[Number(id % 64n)] + code; id /= 64n; }
  return code;
}

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
export interface ZipPart { name: string; data: string | Buffer; claimedSize?: number; method?: number; flags?: number }
export function zip(parts: ZipPart[]): Buffer {
  const files: Buffer[] = [], entries: Buffer[] = [];
  let offset = 0;
  for (const part of parts) {
    const data = Buffer.from(part.data), name = Buffer.from(part.name), method = part.method ?? 8, packed = method === 8 ? deflateRawSync(data) : data;
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(part.flags ?? 0, 6); local.writeUInt16LE(method, 8); local.writeUInt16LE(name.length, 26);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(part.flags ?? 0, 8); central.writeUInt16LE(method, 10); central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(part.claimedSize ?? data.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    files.push(local, name, packed); entries.push(central, name);
    offset += 30 + name.length + packed.length;
  }
  const directory = Buffer.concat(entries), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(parts.length, 8); end.writeUInt16LE(parts.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, directory, end]);
}
/** Sheets as rows of cell texts, in the shared-string layout LinkedIn uses. `null` leaves a cell out. */
export function xlsxParts(sheets: Record<string, Array<Array<string | null>>>): ZipPart[] {
  const strings: string[] = [];
  const names = Object.keys(sheets);
  const bodies = names.map((name) => `<?xml version="1.0"?><worksheet><sheetData>${sheets[name]!.map((cells, row) => `<row r="${row + 1}">${cells.map((cell, column) => cell === null ? "" : `<c r="${String.fromCharCode(65 + column)}${row + 1}" t="s"><v>${strings.push(cell) - 1}</v></c>`).join("")}</row>`).join("")}</sheetData></worksheet>`);
  return [
    { name: "xl/workbook.xml", data: `<?xml version="1.0"?><workbook xmlns:r="r"><sheets>${names.map((name, index) => `<sheet name="${escape(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets></workbook>` },
    { name: "xl/_rels/workbook.xml.rels", data: `<Relationships>${names.map((_, index) => `<Relationship Id="rId${index + 1}" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}</Relationships>` },
    { name: "xl/sharedStrings.xml", data: `<sst>${strings.map((value) => `<si><t>${escape(value)}</t></si>`).join("")}</sst>` },
    ...bodies.map((data, index) => ({ name: `xl/worksheets/sheet${index + 1}.xml`, data })),
  ];
}
export const xlsx = (sheets: Record<string, Array<Array<string | null>>>): Buffer => zip(xlsxParts(sheets));
/** A LinkedIn post number created at this instant. */
export const linkedInId = (at: string): string => String(BigInt(Date.parse(at)) << 22n);
