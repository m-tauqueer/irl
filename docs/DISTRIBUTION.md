# Public distribution review

Reviewed 2026-12-22 for P08.S03.T02. **Result: no-go.** Nothing was published. This is an engineering review, not legal advice.

## What blocks it

1. **No license.** Decision 0001 names AGPL-3.0 as *planned*. No record shows that the owner confirmed it for release, so no `LICENSE` file was added. Without one, nobody else has permission to use, change or pass on the code, although the GitHub remote is public. **The owner decides.**
2. **Real X collection has never run** (P08.S01.T01). Release check 2 cannot pass on fixtures.
3. **Platform data and AI:** no platform permission is recorded, so such data stays out of reports. No live AI report has been checked by a person (P07.S03).
4. **The owner has not approved a release.**

## Source and assets

| Item | Position |
| --- | --- |
| Application source | Written for irl. No Postiz code was imported ([provenance](SOURCE_PROVENANCE.md)). |
| Icons, colours, fonts | Icons were drawn for irl; system fonts only; no image or font file is in the repository. |
| Name and logo | "irl" is a project name. Nobody has checked whether it is free to use as a public name. |
| Provider names | X, Claude, OpenAI and Google appear as plain text to name the service. No logo is used. |

## Dependencies

[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) lists 283 installed packages with their license and notice texts. It is made by `node scripts/license-inventory.mjs`; `--check` tells whether it is current. The container image carries a copy.

Mostly MIT, ISC, Apache-2.0 and BSD. These need a look before a release:

| Package | License | Why |
| --- | --- | --- |
| `@img/sharp-libvips-linux-x64`, through Next.js | LGPL-3.0-or-later | A separate shared library in the image. Its package carries no LGPL text; that text and an offer of the source must be added before an image is passed on. irl shows no images through it; it could be left out. |
| `@prisma/studio-core`, through the Prisma command | Apache-2.0 with a notice about Prisma branding | Only the migration command needs Prisma. irl never shows Prisma Studio. |
| `elkjs`, through Prisma Studio | EPL-2.0 | Not used by irl. |
| `axe-core` | MPL-2.0 | Test tool, unchanged. |
| `caniuse-lite` | CC-BY-4.0 | Data; needs attribution, which the notices give. |
| 12 packages | various | They name a license but carry no text. Listed in the notices. |

Passing on only the source repository includes none of these packages. Projects bundled inside a package, such as those in Next.js, are covered as far as they carry a license file of their own. Passing on a built image includes all of them, and the packages of the `node:22-bookworm-slim` and Debian base, which this list does not cover.

## Setup, security, privacy and cost

- [Installation guide](SELF_HOST.md) followed in a clean copy with invented secrets. A real Google sign-in and TLS were not part of it.
- Defaults spend nothing: AI off, paid collection off, automatic recharge refused, and two more steps before any model call.
- The containers run as root inside Docker. The image also holds build and test tools. Both are fine for one's own server, and worth changing before publishing an image.
- Data removal, its limits and backups: [decision 0020](decisions/0020-erasure-and-restore.md).
- The operator can read all data. The guide says so.

## Supported claims

| Claim | Allowed today |
| --- | --- |
| Hand-entered and imported counts, analytics, private scopes, self-hosting | yes |
| X login can be saved | yes, "saved only"; never tried against X |
| Automatic X collection | built, off by default, never tried against X |
| LinkedIn, Instagram, Reddit | no |
| AI explains your numbers | only "optional, for hand-entered counts; live use not yet checked" |

## The five release checks

| Check | State |
| --- | --- |
| 1. Identity and roles | Passes on fixtures (browser and API). Two real company accounts have not signed in. |
| 2. Real collection durability | **Does not pass.** Restart, throttle and refusal pass with a fixture provider only. |
| 3. Mathematics through presentation | Passes on the reference dataset, including charts and report evidence. |
| 4. Isolation across surfaces | Passes on fixtures, over every scoped route, two tabs, exports and queued reports. |
| 5. Self-host and recovery | Passes with invented secrets: install, hand entry, import, backup, restore into a fresh installation, disconnect, erasure, held calls. Google sign-in was replaced by a test session. |

## Before the next review

The owner chooses the license and approves the name. Then add `LICENSE`, refresh the notices, and repeat checks 1, 2 and 5 with real accounts.
