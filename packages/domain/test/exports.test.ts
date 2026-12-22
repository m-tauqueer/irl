import assert from "node:assert/strict";
import test from "node:test";
import { EXPORT_FILE_LIMITS, ExportFileError, cleanText, parseExportFile, readExportFile, type ExportRefusal } from "../src/index.js";
import { IG_HEADER, X_HEADER, X_OLD_HEADER, igCode, linkedInId, xDay, xId, xRow, xlsx, xlsxParts, zip } from "./export-fixture.js";

const parse = (text: string) => parseExportFile(Buffer.from(text));
const refused = (reason: ExportRefusal, found?: RegExp) => (error: unknown) => {
  assert.ok(error instanceof ExportFileError, String(error));
  assert.equal(error.reason, reason);
  if (found) assert.match(error.found ?? "", found);
  return true;
};
const reasons = (parsed: ReturnType<typeof parse>) => parsed.skipped.map((item) => [item.row, item.reason]);

test("an X post list gives exact publish times from the post numbers and keeps every count apart", () => {
  const at = "2026-10-20T21:14:07.123Z";
  const file = parse([X_HEADER, xRow(at, { impressions: "1200", likes: "0", replies: "" }, { text: "Line one\nline \"two\", with commas" }), xRow("2026-10-21T08:00:00.000Z", {}, { text: "@someone thanks" })].join("\n"));
  assert.equal(file.format, "x-content-csv-v1");
  assert.deepEqual(file.handles, ["demo_writer"]);
  assert.equal(file.total, 2);
  const [post] = file.posts;
  assert.equal(post!.publishedAt, at);
  assert.equal(post!.url, `https://x.com/Demo_Writer/status/${xId(at)}`);
  assert.equal(post!.text, "Line one\nline \"two\", with commas");
  assert.deepEqual([post!.counts.impressions, post!.counts.likes, post!.counts.replies, post!.counts.reposts, post!.counts.bookmarks], ["1200", "0", null, "3", "1"]);
  // The file does not mark replies: the leading mention is counted for the reader, never stored as a kind.
  assert.equal(file.startingWithMention, 1);
  assert.deepEqual(file.posts.map((item) => item.kind), [null, null]);
});

test("the older X layout may write the day in another zone; the current one may not", () => {
  const at = "2025-02-11T03:30:00.000Z";
  const old = (date: string) => parse([X_OLD_HEADER, xRow(at, {}, { date })].join("\n"));
  assert.equal(old("Mon Feb 10 2025").posts[0]!.publishedAt, at);
  assert.equal(old("Tue Feb 11 2025").posts.length, 1);
  assert.deepEqual(reasons(old("Sun Feb 9 2025")), [[2, "DATE_MISMATCH"]]);
  assert.deepEqual(reasons(parse([X_HEADER, xRow(at, {}, { date: "Mon, Feb 10, 2025" })].join("\n"))), [[2, "DATE_MISMATCH"]]);
});

test("X rows that are not usable posts are left out one by one, each with its reason", () => {
  const at = "2026-10-20T10:00:00.000Z", other = "2026-10-21T10:00:00.000Z", twice = "2026-10-22T10:00:00.000Z", clash = "2026-10-23T10:00:00.000Z";
  const file = parse([X_HEADER,
    xRow(at, {}, { id: "", date: "", link: "https://x.com/Demo_Writer/status/undefined" }),
    xRow(at, {}, { id: "12345" }),
    xRow(at, {}, { link: "https://example.com/Demo_Writer/status/1" }),
    xRow(at, {}, { link: `https://x.com/Demo_Writer/status/${xId(other)}` }),
    xRow(at, {}, { date: "someday" }),
    xRow(at, {}, { date: "Tue, Feb 30, 2026" }),
    xRow(at, { likes: "1.2K" }),
    xRow(at, { likes: "=1+1" }),
    xRow(at, { likes: "-4" }),
    xRow(at, { impressions: "", likes: "", replies: "", reposts: "" }),
    `${xRow(at)},extra`,
    xRow(twice), xRow(twice), xRow(clash, { likes: "1" }), xRow(clash, { likes: "2" }), xRow(other),
  ].join("\r\n"));
  assert.deepEqual(reasons(file), [
    [2, "NOT_A_POST"], [3, "INVALID_POST_ID"], [4, "INVALID_LINK"], [5, "LINK_MISMATCH"], [6, "INVALID_DATE"], [7, "INVALID_DATE"], [8, "INVALID_COUNT"], [9, "INVALID_COUNT"], [10, "INVALID_COUNT"],
    [11, "NO_COUNTS"], [12, "COLUMN_COUNT"], [14, "REPEATED_IN_FILE"], [15, "CONFLICT_IN_FILE"], [16, "CONFLICT_IN_FILE"],
  ]);
  assert.deepEqual(file.posts.map((post) => post.row), [13, 17]);
  assert.equal(file.skipped.find((item) => item.row === 8)!.column, "Likes");
});

test("a file changed by a spreadsheet is refused as a whole, but a real number ending in zeros is not", () => {
  const at = "2026-10-20T10:00:00.000Z";
  assert.throws(() => parse([X_HEADER, xRow(at, {}, { id: "1.98E+18", link: `https://x.com/a/status/${xId(at)}` })].join("\n")), refused("X_IDS_ROUNDED", /1\.98E\+18/));
  assert.throws(() => parse([X_HEADER, xRow(at, {}, { id: `${xId(at).slice(0, 15)}0000`, link: `https://x.com/a/status/${xId(at)}` })].join("\n")), refused("X_IDS_ROUNDED"));
  const genuine = `${xId(at).slice(0, 15)}0000`;
  assert.equal(parse([X_HEADER, xRow(at, {}, { id: genuine })].join("\n")).posts.length, 1);
  assert.throws(() => parse([X_HEADER, xRow(at), xRow("2026-10-05T10:00:00.000Z", {}, { date: "05/10/2026" })].join("\n")), refused("DATES_CHANGED", /05\/10\/2026/));
});

test("files that are not a supported post list are named, not guessed", () => {
  const cases: Array<[string, ExportRefusal]> = [
    ["", "EMPTY"], ["\n\n", "EMPTY"], [X_HEADER, "NO_ROWS"], ["hello", "UNKNOWN_FORMAT"], [`${X_HEADER.replaceAll(",", ";")}\n1;2`, "UNKNOWN_FORMAT"],
    [X_HEADER.replace("Likes", "Me gusta") + "\n1", "UNKNOWN_FORMAT"],
    [`${X_HEADER},Likes\n1`, "DUPLICATE_COLUMNS"],
    ["post_id,observed_at,observation_key,likes,replies,reposts,impressions\n", "OWN_CSV"],
    ["Date,Impressions,Likes,Engagements,Bookmarks,Shares,New follows,Unfollows,Replies,Reposts\n", "X_DAILY_TOTALS"],
    ["Post title,Post link,Post type,Campaign name,Impressions\n", "LINKEDIN_PAGE_FILE"],
    [`${X_HEADER}\n"unclosed`, "BROKEN_CSV"], [`${X_HEADER}\n"a"b,c`, "BROKEN_CSV"],
    [`${X_HEADER}\n${"x".repeat(EXPORT_FILE_LIMITS.maxFieldChars + 1)}`, "FIELD_TOO_LONG"], [`${X_HEADER}\n"${"\"\"".repeat(EXPORT_FILE_LIMITS.maxFieldChars + 1)}"`, "FIELD_TOO_LONG"],
    [",".repeat(1000), "BROKEN_CSV"], [`${X_HEADER}\n${"1\n".repeat(EXPORT_FILE_LIMITS.maxRows + 1)}`, "TOO_MANY_ROWS"], [`a\u0000b`, "NOT_UTF8"],
  ];
  for (const [text, reason] of cases) assert.throws(() => parse(text), refused(reason), `${reason}: ${text.slice(0, 40)}`);
  assert.throws(() => parseExportFile(Buffer.from(`\uFEFF${X_HEADER}`, "utf16le")), refused("NOT_UTF8"));
  assert.throws(() => parseExportFile(Buffer.from([0x50, 0x6f, 0x73, 0x74, 0xe9, 0x2c])), refused("NOT_UTF8"));
  assert.throws(() => parseExportFile(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1])), refused("OLD_EXCEL"));
  assert.throws(() => parseExportFile(Buffer.alloc(EXPORT_FILE_LIMITS.maxBytes + 1, 65)), refused("TOO_LARGE"));
  // Text quoted back from a file is short and cannot hide or reorder other text.
  assert.throws(() => parse(`\u202Eevil\u200B,${"y".repeat(5000)}\n1`), (error: ExportFileError) => (error.found ?? "").length <= 300 && !/[\u202E\u200B]/.test(error.found ?? ""));
  assert.equal(cleanText("  a\n\tb\u202E 👩‍🚀 ", 50).startsWith("a b"), true);
});

test("a full year of heavy posting is read within the limits", () => {
  const start = Date.parse("2026-01-01T00:00:00.000Z");
  const rows = Array.from({ length: 9_000 }, (_, index) => xRow(new Date(start + index * 3_000_000).toISOString(), {}, { text: "文".repeat(80) }));
  const bytes = Buffer.from([X_HEADER, ...rows].join("\n"));
  assert.ok(bytes.length < EXPORT_FILE_LIMITS.maxBytes);
  assert.equal(parseExportFile(bytes).posts.length, 9_000);
});

const igRow = (published: string, created: string, values: Partial<Record<"period" | "type" | "user" | "link" | "views" | "id", string>> = {}, id = "17900000000000001") =>
  [values.id ?? id, "1", values.user ?? "demo.studio", "Demo", "\"A caption, quoted\"", "0", published, values.link ?? `https://www.instagram.com/p/${igCode(created)}/`, values.type ?? "IG image", "", values.period ?? "Lifetime", values.views ?? "500", "400", "30", "2", "1", "5", ""].join(",");

test("Instagram times are Pacific with daylight saving, and must agree with the link", () => {
  const read = (published: string, created: string) => parse(`\uFEFF${IG_HEADER}\n${igRow(published, created)}`);
  assert.equal(read("07/01/2026 09:30", "2026-07-01T16:30:20.000Z").posts[0]!.publishedAt, "2026-07-01T16:30:00.000Z");
  assert.equal(read("12/01/2026 09:30", "2026-12-01T17:30:20.000Z").posts[0]!.publishedAt, "2026-12-01T17:30:00.000Z");
  // 01:30 happens twice on 1 November 2026; the link says which one.
  assert.equal(read("11/01/2026 01:30", "2026-11-01T08:30:05.000Z").posts[0]!.publishedAt, "2026-11-01T08:30:00.000Z");
  assert.equal(read("11/01/2026 01:30", "2026-11-01T09:30:05.000Z").posts[0]!.publishedAt, "2026-11-01T09:30:00.000Z");
  // 02:30 never happens on 8 March 2026.
  assert.deepEqual(reasons(read("03/08/2026 02:30", "2026-03-08T10:30:00.000Z")), [[2, "INVALID_DATE"]]);
  // A clock in another zone, and day before month.
  assert.deepEqual(reasons(read("07/01/2026 16:30", "2026-07-01T16:30:20.000Z")), [[2, "DATE_MISMATCH"]]);
  assert.deepEqual(reasons(read("01/07/2026 09:30", "2026-07-01T16:30:20.000Z")), [[2, "DATE_MISMATCH"]]);
  assert.deepEqual(reasons(read("25/07/2026 09:30", "2026-07-25T16:30:20.000Z")), [[2, "INVALID_DATE"]]);
});

test("Instagram columns are matched by name in three languages; only lifetime rows count and impressions never become views", () => {
  const at = "2026-07-01T16:30:20.000Z", when = "07/01/2026 09:30";
  const file = parse([IG_HEADER, igRow(when, at), igRow(when, at, { period: "07/01/2026" }, "17900000000000002"), igRow(when, at, { type: "IG story" }, "17900000000000003"), igRow(when, at, { user: "second.account", views: "" }, "17900000000000004"), igRow(when, at, { link: "https://example.com/p/abc" }, "17900000000000005")].join("\n"));
  assert.deepEqual(reasons(file), [[3, "NOT_LIFETIME"], [4, "STORY"], [6, "INVALID_LINK"]]);
  assert.deepEqual(file.handles, ["demo.studio", "second.account"]);
  assert.deepEqual(file.posts[0]!.counts, { views: "500", reach: "400", likes: "30", shares: "2", follows: "1", comments: "5", saves: null });
  assert.equal(file.posts[1]!.counts.views, null);
  const portuguese = parse(["Identificação da publicação,Nome de usuário da conta,Descrição,Horário de publicação,Link permanente,Tipo de publicação,Data,Visualizações,Curtidas,Salvamentos", `17900000000000001,demo.studio,texto,${when},https://www.instagram.com/reel/${igCode(at)}/,Reel do Instagram,Vitalício,9,8,7`].join("\n"));
  assert.deepEqual(portuguese.posts[0]!.counts, { views: "9", likes: "8", saves: "7" });
  const spanish = parse(["Identificador de la publicación,Nombre de usuario de la cuenta,Hora de publicación,Enlace permanente,Tipo de publicación,Fecha,Me gusta,Comentarios", `17900000000000001,demo.studio,${when},https://www.instagram.com/p/${igCode(at)}/,Imagen de Instagram,Total,8,7`].join("\n"));
  assert.deepEqual(spanish.posts[0]!.counts, { likes: "8", comments: "7" });
  const older = parse([IG_HEADER.replace("Views", "Impressions").replace("Follows", "Plays"), igRow(when, at)].join("\n"));
  assert.ok(!("views" in older.posts[0]!.counts));
  assert.deepEqual(older.ignoredColumns, ["Impressions", "Plays"]);
  assert.throws(() => parse(`${IG_HEADER.replace("Follows,Comments,Saves", "Replies,Navigation,Profile visits")}\n${igRow(when, at)}`), refused("INSTAGRAM_STORIES"));
  assert.throws(() => parse("Post ID,Description,Publish time,Permalink,Post type,Date,Likes\n1,,,,,,"), refused("INSTAGRAM_NO_ACCOUNT"));
});

const CREATED = "2026-08-09T05:31:22.744Z";
const postSheet = (changes: Record<string, string> = {}) => {
  const rows: Record<string, string> = { "Post URL": `https://www.linkedin.com/posts/demo-writer_share-${linkedInId(CREATED)}-AbCd`, "Post Date": "8/9/2026", "Post Publish Time": "11:01 AM", Discovery: "", Impressions: "1200", "Members reached": "900", Engagement: "", Reactions: "40", Comments: "0", Reposts: "2", Saves: "", ...changes };
  return xlsx({ "Post analytics": [...Object.entries(rows).map(([label, value]) => value === "" && /Discovery|Engagement/.test(label) ? [label] : [label, value]), ["Post viewer demographics"], ["Impressions", "50%"]] });
};

test("a LinkedIn single-post file takes its instant from the post number and settles the written date with it", () => {
  const file = parseExportFile(postSheet());
  const [post] = file.posts;
  assert.equal(post!.publishedAt, CREATED);
  assert.equal(post!.platformPostId, `urn:li:share:${linkedInId(CREATED)}`);
  assert.deepEqual(file.handles, ["demo-writer"]);
  assert.deepEqual(post!.counts, { impressions: "1200", membersReached: "900", reactions: "40", comments: "0", reposts: "2", saves: null });
  // The same day written day first, and a clock that fits no zone.
  assert.equal(parseExportFile(postSheet({ "Post Date": "9/8/2026" })).posts[0]!.publishedAt, CREATED);
  assert.throws(() => parseExportFile(postSheet({ "Post Date": "8/19/2026" })), refused("AMBIGUOUS_DATE"));
  assert.throws(() => parseExportFile(postSheet({ "Post Publish Time": "11:09 AM" })), refused("AMBIGUOUS_DATE"));
  assert.throws(() => parseExportFile(postSheet({ "Post URL": "https://www.linkedin.com/in/demo" })), refused("LINKEDIN_POST_ID"));
  assert.throws(() => parseExportFile(postSheet({ Reactions: "< 5" })), refused("INVALID_COUNT", /Reactions: < 5/));
  assert.throws(() => parseExportFile(postSheet({ "Post Date": "" })), refused("LINKEDIN_LAYOUT"));
});

const aggregate = (heading: string, days: string[], followers = "4321") => xlsx({
  DISCOVERY: [["Impressions", "99999"]], ENGAGEMENT: [["Date"]], "TOP POSTS": [["https://www.linkedin.com/feed/update/urn:li:activity:1", "777"]], "MOST RECENT POSTS": [["x", "888"]],
  FOLLOWERS: [[heading, followers], [], ["Date", "New followers"], ...days.map((day) => [day, "1"])],
});

test("a LinkedIn aggregate file gives only the follower total, with a date that can be read one way", () => {
  const file = parseExportFile(aggregate("Total followers on 9/6/2026:", ["9/4/2026", "9/5/2026", "9/6/2026"]));
  assert.deepEqual(file.followers, { date: "2026-09-06", value: "4321" });
  assert.deepEqual(file.posts, []);
  assert.doesNotMatch(JSON.stringify(file), /777|888|99999/);
  assert.deepEqual(parseExportFile(aggregate("Total followers on 6/9/2026", ["4/9/2026", "5/9/2026", "6/9/2026"])).followers!.date, "2026-09-06");
  assert.throws(() => parseExportFile(aggregate("Total followers on 9/6/2026", ["9/6/2026"])), refused("AMBIGUOUS_DATE"));
  assert.equal(parseExportFile(aggregate("Total followers on 6/6/2026", ["6/6/2026"])).followers!.date, "2026-06-06");
  assert.throws(() => parseExportFile(aggregate("Total followers on 9/6/2026", [])), refused("AMBIGUOUS_DATE"));
  assert.throws(() => parseExportFile(aggregate("Total followers on 9/6/2026", ["9/5/2026", "9/6/2026"], "4.3K")), refused("INVALID_COUNT"));
  assert.throws(() => parseExportFile(xlsx({ DÉCOUVERTE: [], ENGAGEMENT: [], ABONNÉS: [["Nombre total d’abonnés le 25/04/2026", "5"]] })), refused("LINKEDIN_LANGUAGE", /ABONNÉS/));
  assert.throws(() => parseExportFile(xlsx({ Budget: [["1"]] })), refused("UNKNOWN_FORMAT", /Budget/));
});

test("hostile Excel files are refused before they can cost memory, reach outside or be evaluated", () => {
  const good = () => xlsxParts({ FOLLOWERS: [["Total followers on 9/6/2026", "5"], ["9/5/2026", "1"], ["9/6/2026", "1"]], ENGAGEMENT: [] });
  assert.equal(parseExportFile(zip(good())).followers!.value, "5");
  const changed = (name: string, change: (part: { data: string | Buffer; claimedSize?: number; flags?: number; method?: number }) => object) => zip(good().map((part) => part.name === name ? { ...part, ...change(part) } : part));
  const strings = "xl/sharedStrings.xml", sheet = "xl/worksheets/sheet1.xml", book = "xl/workbook.xml", links = "xl/_rels/workbook.xml.rels";
  const bomb = Buffer.alloc(40 * 1024 * 1024, 32);
  assert.throws(() => parseExportFile(changed(strings, () => ({ data: bomb }))), refused("UNSAFE_XLSX"));
  // A bomb that lies about its size is stopped while it unpacks.
  assert.throws(() => parseExportFile(changed(strings, () => ({ data: bomb, claimedSize: 100 }))), refused("UNSAFE_XLSX"));
  assert.throws(() => parseExportFile(changed(strings, (part) => ({ claimedSize: String(part.data).length + 5 }))), refused("BROKEN_XLSX"));
  assert.throws(() => parseExportFile(zip([...good(), ...Array.from({ length: 300 }, (_, index) => ({ name: `x${index}`, data: "" }))])), refused("UNSAFE_XLSX"));
  assert.throws(() => parseExportFile(zip([...good(), good()[0]!])), refused("UNSAFE_XLSX"));
  assert.throws(() => parseExportFile(changed(strings, () => ({ flags: 1 }))), refused("UNSAFE_XLSX"));
  assert.throws(() => parseExportFile(changed(strings, () => ({ method: 12 }))), refused("UNSAFE_XLSX"));
  const entity = (data: string | Buffer) => ({ data: `<!DOCTYPE x [<!ENTITY a SYSTEM "file:///etc/passwd">]>${data}` });
  for (const name of [strings, sheet, book, links]) assert.throws(() => parseExportFile(changed(name, (part) => entity(part.data))), refused("UNSAFE_XLSX"), name);
  assert.throws(() => parseExportFile(changed(strings, () => ({ data: "<sst><si><t>&a;</t></si></sst>" }))), refused("UNSAFE_XLSX"));
  assert.throws(() => parseExportFile(changed(sheet, (part) => ({ data: String(part.data).replace("<v>1</v>", "<f>1+1</f><v>1</v>") }))), refused("XLSX_FORMULAS"));
  assert.throws(() => parseExportFile(changed(sheet, () => ({ data: `<worksheet>${"<a>".repeat(100)}` }))), refused("UNSAFE_XLSX"));
  assert.throws(() => parseExportFile(changed(sheet, () => ({ data: "<worksheet><row r=\"1\"><c r=\"ZZZ1\"><v>1</v></c></row></worksheet>" }))), refused("UNSAFE_XLSX"));
  assert.throws(() => parseExportFile(changed(sheet, () => ({ data: "<worksheet><row r=\"99999999\"/></worksheet>" }))), refused("UNSAFE_XLSX"));
  for (const target of ["../../../etc/passwd", "https://example.com/a.xml", "worksheets/../../x.xml"]) assert.throws(() => parseExportFile(changed(links, (part) => ({ data: String(part.data).replace("worksheets/sheet1.xml", target) }))), refused("BROKEN_XLSX"), target);
  const whole = zip(good());
  for (let length = 2; length < whole.length; length += 97) assert.throws(() => parseExportFile(whole.subarray(0, length)), ExportFileError);
});

/**
 * Files built to make a reader slow. Each stays inside the upload limit, and each must end quickly whatever the answer.
 * Quadratic work took these to tens of seconds, so the generous limit still tells the two apart on a busy machine.
 */
test("no file inside the limits keeps the reader busy", () => {
  const good = () => xlsxParts({ FOLLOWERS: [["Total followers on 9/6/2026", "5"], ["9/6/2026", "1"]], ENGAGEMENT: [] });
  const part = (name: string, data: string) => zip(good().map((item) => item.name === name ? { ...item, data } : item));
  const links = "xl/_rels/workbook.xml.rels", sheet = "xl/worksheets/sheet1.xml", strings = "xl/sharedStrings.xml", long = 200_000, max = EXPORT_FILE_LIMITS.maxBytes;
  const fill = (unit: string, size = max - 2000) => unit.repeat(Math.floor(size / unit.length));
  const same = xRow("2026-10-20T10:00:00.000Z"), at = "2026-07-01T16:30:20.000Z";
  const files: Record<string, Buffer> = {
    "a tag of one long name": part(links, `<R ${"a".repeat(long)}>`),
    "many unfinished attributes": part(links, `<R ${"a ".repeat(long)}>`),
    "many spaces": part(links, `<R${" ".repeat(long)}=>`),
    "many equals signs": part(links, `<R ${"a=".repeat(long)}>`),
    "an unclosed quote": part(links, `<R a="${"a".repeat(long)}`),
    "a long closing tag": part(links, `<R></R${" ".repeat(long)}x>`),
    "many ampersands": part(strings, `<sst><si><t>${"&".repeat(long)}</t></si></sst>`),
    "many tiny elements": part(sheet, `<worksheet>${"<a/>".repeat(400_000)}</worksheet>`),
    "many attributes": part(sheet, `<worksheet>${"<a b='c' d='e'/>".repeat(100_000)}</worksheet>`),
    "many comments": part(sheet, `<worksheet>${"<!---->".repeat(250_000)}</worksheet>`),
    "many strings": part(strings, `<sst>${"<si><t>a</t></si>".repeat(110_000)}</sst>`),
    "one row ten thousand times": Buffer.from([X_HEADER, ...Array.from({ length: 10_000 }, () => same)].join("\n")),
    "one post with changing counts": Buffer.from([X_HEADER, ...Array.from({ length: 10_000 }, (_, index) => xRow("2026-10-20T10:00:00.000Z", { likes: String(index) }))].join("\n")),
    "blank lines": Buffer.from(fill("\n")), "blank quoted lines": Buffer.from(fill("\"\"\n")), "commas": Buffer.from(`${X_HEADER}\n${fill(`${",".repeat(99)}\n`)}`), "quotes": Buffer.from(fill("\"")),
    "a huge header": Buffer.from(Array.from({ length: 50 }, (_, index) => `${index}${"y".repeat(99_000)}`).join(",")), "spaces": Buffer.from(fill(" ")), "wide spaces": Buffer.from(fill("\u3000", 1_500_000)),
    "long links": Buffer.from([X_HEADER, ...Array.from({ length: 48 }, () => xRow("2026-10-20T10:00:00.000Z", {}, { link: `https://x.com/${"a/status/".repeat(11_000)}` }))].join("\n")),
    "many Instagram times": Buffer.from([IG_HEADER, ...Array.from({ length: 10_000 }, (_, index) => igRow("07/01/2026 09:30", at, {}, String(17_900_000_000_000_000 + index)))].join("\n")),
  };
  const slow: string[] = [];
  for (const [name, bytes] of Object.entries(files)) {
    assert.ok(bytes.length <= max, name);
    const started = performance.now();
    try { parseExportFile(bytes); } catch (error) { assert.ok(error instanceof ExportFileError, `${name}: ${String(error)}`); }
    const took = performance.now() - started;
    if (process.env.EXPORT_TIMES) console.log(`# ${name}: ${took.toFixed(0)} ms`);
    if (took > 5_000) slow.push(`${name}: ${took.toFixed(0)} ms`);
  }
  assert.deepEqual(slow, []);
});

test("uploads are read on another thread, a few at a time, and cannot outstay their limit", async () => {
  const start = Date.parse("2026-01-01T00:00:00.000Z");
  const bytes = Buffer.from([X_HEADER, ...Array.from({ length: 9_000 }, (_, index) => xRow(new Date(start + index * 3_000_000).toISOString()))].join("\n"));
  assert.deepEqual(await readExportFile(bytes), parseExportFile(bytes));
  await assert.rejects(() => readExportFile(Buffer.from("a,b\n1,2")), refused("UNKNOWN_FORMAT", /a, b/));
  await assert.rejects(() => readExportFile(bytes, { timeLimitMs: 1 }), refused("TOO_SLOW"));
  const many = await Promise.allSettled(Array.from({ length: 30 }, () => readExportFile(Buffer.from([X_HEADER, xRow("2026-10-20T10:00:00.000Z")].join("\n")))));
  assert.equal(many.filter((result) => result.status === "fulfilled").length, 22);
  assert.ok(many.every((result) => result.status === "fulfilled" || refused("READER_BUSY")(result.reason)));
  // Every place was given back.
  assert.equal((await readExportFile(bytes)).posts.length, 9_000);
});

test("fixture days are written the way X writes them", () => { assert.equal(xDay("2026-10-05T00:00:00.000Z"), "Mon, Oct 5, 2026"); });
