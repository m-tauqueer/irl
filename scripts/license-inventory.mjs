// Writes THIRD_PARTY_NOTICES.md: every package installed into the image (build and test tools included, for the
// platform this runs on), its license, and the license and notice texts the packages carry.
// Usage: node scripts/license-inventory.mjs [--check]   (--check fails when the stored file is out of date)
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = join(root, "THIRD_PARTY_NOTICES.md");
const listed = JSON.parse(execFileSync("pnpm", ["licenses", "list", "--json"], { cwd: root, maxBuffer: 1 << 28 }));
const packages = Object.entries(listed).flatMap(([license, items]) => items.flatMap((item) => item.versions.map((version, index) => ({ name: item.name, version, license, homepage: item.homepage ?? "", path: item.paths[index] }))))
  .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
const texts = new Map(), without = [], notices = [];
for (const item of packages) {
  // Some packages, Next.js above all, carry other projects inside them, each with its own license file.
  const files = readdirSync(item.path, { recursive: true }).filter((name) => !name.split("/").includes("node_modules") && /^(licen[sc]es?|copying|notice)([-._](txt|md|markdown|mit|apache|bsd|isc|[\w.]*license))?$/i.test(name.split("/").at(-1)) && statSync(join(item.path, name)).isFile()).sort();
  if (!files.some((name) => !name.includes("/") && !/^notice/i.test(name))) without.push(item);
  for (const name of files) {
    const text = readFileSync(join(item.path, name), "utf8").replaceAll("\r\n", "\n").trim();
    if (/(^|\/)notice[^/]*$/i.test(name)) { notices.push([item, text]); continue; }
    if (!texts.has(text)) texts.set(text, []);
    texts.get(text).push(`${item.name} ${item.version}${name.includes("/") ? ` (${name.split("/").slice(0, -1).join("/")})` : ""}`);
  }
}
const counts = Object.entries(Object.groupBy(packages, (item) => item.license)).map(([license, items]) => [license, items.length]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
const fence = (text) => { const mark = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((match) => match[0].length + 1))); return `${mark}text\n${text}\n${mark}`; };
const document = `# Third-party notices

irl uses the packages below. This file is written by \`node scripts/license-inventory.mjs\` from the installed packages, which
are also the ones in the container image (Linux x64 with glibc; build and test tools included). It says nothing about the license of irl itself, which has not been published.

| License | Packages |
| --- | --- |
${counts.map(([license, count]) => `| ${license} | ${count} |`).join("\n")}

## Packages

| Package | Version | License |
| --- | --- | --- |
${packages.map((item) => `| ${item.name} | ${item.version} | ${item.license} |`).join("\n")}

## Packages that carry no license text

Their license is the one named in their package file.

${without.map((item) => `- ${item.name} ${item.version} (${item.license})${item.homepage ? `, ${item.homepage}` : ""}`).join("\n")}

## Notices

${notices.map(([item, text]) => `### ${item.name} ${item.version}\n\n${fence(text)}`).join("\n\n")}

## License texts

${[...texts].map(([text, names]) => `### ${names.join(", ")}\n\n${fence(text)}`).join("\n\n")}
`;
if (process.argv.includes("--check")) {
  if (readFileSync(output, "utf8") !== document) { console.error("THIRD_PARTY_NOTICES.md is out of date; run: node scripts/license-inventory.mjs"); process.exit(1); }
  console.log(`${packages.length} packages, notices up to date`);
} else { writeFileSync(output, document); console.log(`${packages.length} packages, ${texts.size} license texts, ${without.length} without a text`); }
