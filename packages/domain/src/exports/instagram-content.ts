import { ExportFileError, exportCount, withoutRepeats, type ExportPost, type ParsedExport, type SkippedRow } from "./types.js";

// Column names seen in real English, Spanish and Portuguese files. Order varies, so columns are matched by name.
const NAMES = {
  id: ["post id", "identificador de la publicación", "identificação da publicação"],
  username: ["account username", "nombre de usuario de la cuenta", "nome de usuário da conta"],
  text: ["description", "descripción", "descrição"],
  published: ["publish time", "hora de publicación", "horário de publicação"],
  link: ["permalink", "enlace permanente", "link permanente"],
  type: ["post type", "tipo de publicación", "tipo de publicação"],
  period: ["date", "fecha", "data"],
} as const;
const COUNTS = {
  views: ["views", "visualizaciones", "visualizações"],
  reach: ["reach", "alcance"],
  likes: ["likes", "me gusta", "curtidas"],
  shares: ["shares", "veces que se compartió", "compartilhamentos"],
  follows: ["follows", "seguimientos", "seguimentos"],
  comments: ["comments", "comentarios", "comentários"],
  saves: ["saves", "veces que se guardó", "salvamentos"],
} as const;
/** Known and deliberately unused. Impressions and plays from 2024 files are not views (decision 0022). */
const UNUSED = ["account id", "identificador de la cuenta", "identificação da conta", "account name", "nombre de la cuenta", "nome da conta",
  "duration (sec)", "duration (secs)", "duración (segundos)", "duração (segundos)", "data comment", "comentario sobre los datos", "comentário de dados"];
const LIFETIME = ["lifetime", "total", "vitalício"];
const STORY_COLUMNS = ["navigation", "profile visits", "replies", "sticker taps", "link clicks"];
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const MINUTE = 60_000;

type Columns = Map<string, number>;
const find = (columns: Columns, names: readonly string[]): number | undefined => names.map((name) => columns.get(name)).find((index) => index !== undefined);

export const isInstagramContent = (columns: Columns): boolean => [NAMES.id, NAMES.published, NAMES.link, NAMES.type, NAMES.period].every((names) => find(columns, names) !== undefined);

/** The creation time inside an Instagram shortcode. Undocumented by Meta; it agrees with real files to the minute. */
export function instagramCodeTime(code: string): Date | null {
  if (!/^[A-Za-z0-9_-]{10,60}$/.test(code)) return null;
  let id = 0n;
  // Longer codes, used for private accounts, begin with the same eleven characters.
  for (const char of code.slice(0, 11)) id = id * 64n + BigInt(ALPHABET.indexOf(char));
  return new Date(Number((id >> 23n) + 1_314_220_021_721n));
}

const PACIFIC = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
function pacificClock(at: number): number {
  const part = Object.fromEntries(PACIFIC.formatToParts(at).map((item) => [item.type, Number(item.value)]));
  return Date.UTC(part.year!, part.month! - 1, part.day!, part.hour!, part.minute!);
}

/** Every instant at which a Pacific clock showed `MM/DD/YYYY HH:MM`: none in the spring gap, two in the autumn hour. */
export function pacificInstants(raw: string): Date[] {
  const match = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{1,2}):(\d{2})$/.exec(raw.trim());
  if (!match) return [];
  const [month, day, year, hour, minute] = match.slice(1).map(Number) as [number, number, number, number, number];
  const clock = Date.UTC(year, month - 1, day, hour, minute);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || new Date(clock).getUTCDate() !== day) return [];
  return [7, 8].map((offset) => clock + offset * 60 * MINUTE).filter((at) => pacificClock(at) === clock).map((at) => new Date(at));
}

/** The Instagram post list from Meta Business Suite. One file can hold several accounts of one business. */
export function parseInstagramContent(table: string[][], columns: Columns): ParsedExport {
  const header = table[0]!;
  const at = Object.fromEntries(Object.entries(NAMES).map(([key, names]) => [key, find(columns, names)])) as Record<keyof typeof NAMES, number | undefined>;
  const counted = Object.entries(COUNTS).flatMap(([name, names]) => { const index = find(columns, names); return index === undefined ? [] : [{ name, index }]; });
  if (!counted.some((column) => column.name === "comments") && STORY_COLUMNS.some((name) => columns.has(name))) throw new ExportFileError("INSTAGRAM_STORIES");
  if (at.username === undefined) throw new ExportFileError("INSTAGRAM_NO_ACCOUNT");
  if (!counted.some((column) => column.name === "likes")) throw new ExportFileError("UNKNOWN_FORMAT", header.join(", "));
  const known = new Set<string>([...Object.values(NAMES).flat(), ...Object.values(COUNTS).flat(), ...UNUSED]);
  const skipped: SkippedRow[] = [];
  const read: ExportPost[] = [];
  for (const [index, cells] of table.slice(1).entries()) {
    const row = index + 2;
    const skip = (reason: SkippedRow["reason"], column?: string) => { skipped.push({ row, reason, ...(column ? { column } : {}) }); };
    if (cells.length !== header.length) { skip("COLUMN_COUNT"); continue; }
    const cell = (key: keyof typeof NAMES) => cells[at[key]!]!.trim();
    const type = cell("type");
    if (/\b(?:story|historia|história)\b/i.test(type)) { skip("STORY"); continue; }
    if (!/^\d{5,20}$/.test(cell("id"))) { skip("INVALID_POST_ID"); continue; }
    // A daily or dated row is not a lifetime total, so it may not be stored as one.
    if (!LIFETIME.includes(cell("period").normalize("NFC").toLowerCase())) { skip("NOT_LIFETIME"); continue; }
    const username = cell("username").toLowerCase();
    if (!/^[a-z0-9._]{1,30}$/.test(username)) { skip("INVALID_ACCOUNT"); continue; }
    const address = /^https:\/\/www\.instagram\.com\/(?:[A-Za-z0-9._]{1,30}\/)?(p|reel|tv)\/([A-Za-z0-9_-]{10,60})\/?$/.exec(cell("link"));
    const created = address ? instagramCodeTime(address[2]!) : null;
    if (!address || !created) { skip("INVALID_LINK"); continue; }
    const instants = pacificInstants(cell("published"));
    if (instants.length === 0) { skip("INVALID_DATE"); continue; }
    // A post appears at or shortly after its link was made. Anything else means another time zone or a changed file.
    const published = instants.find((time) => { const late = time.getTime() - created.getTime(); return late > -MINUTE && late < 59 * MINUTE; });
    if (!published) { skip("DATE_MISMATCH"); continue; }
    const counts: Record<string, string | null> = {};
    let wrong: string | undefined;
    for (const column of counted) {
      const value = exportCount(cells[column.index]!);
      if (value === undefined) { wrong = header[column.index]!; break; }
      counts[column.name] = value;
    }
    if (wrong !== undefined) { skip("INVALID_COUNT", wrong.trim().slice(0, 60)); continue; }
    if (Object.values(counts).every((value) => value === null)) { skip("NO_COUNTS"); continue; }
    const text = at.text === undefined ? "" : cells[at.text]!;
    read.push({ row, platformPostId: cell("id"), url: `https://www.instagram.com/${address[1]}/${address[2]}/`, handle: username, publishedAt: published.toISOString(), text: text.trim() === "" ? null : text, kind: type || null, counts });
  }
  const posts = withoutRepeats(read, skipped);
  return {
    format: "instagram-content-csv-v1", platform: "instagram", handles: [...new Set(posts.map((post) => post.handle!))].sort(), total: table.length - 1, posts,
    skipped: skipped.sort((a, b) => a.row - b.row), ignoredColumns: header.filter((name) => !known.has(name.normalize("NFC").trim().toLowerCase())), startingWithMention: 0, followers: null,
  };
}
