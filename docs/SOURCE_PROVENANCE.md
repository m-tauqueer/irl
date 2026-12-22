# Source Provenance and Reuse Ledger

Status: P00.S01.T01 accepted 2026-10-07. No upstream runtime code has been imported into irl.

## Reference checkout

- Project: gitroomhq/postiz-app.
- Upstream: https://github.com/gitroomhq/postiz-app.git.
- Local checkout: /home/tauqueer/Desktop/Work/postiz-app.
- Inspected commit: 22c034188092be11576190a05a82563a53efed9a.
- Checkout state: clean, shallow, detached at the inspected commit.
- Source license: upstream AGPL-3.0 materials, retained in the reference checkout.
- Product decision: selected integration/authentication adaptation; no full scheduling fork.
- Audit: [POSTIZ_AUDIT](POSTIZ_AUDIT.md).

The checkout is a separate reference repository. Its existence does not mean code was copied into the product, its upstream notices were replaced, its API access was tested, or its assets are approved for redistribution.

P00.S01.T01 re-opened the checkout on 2026-10-07. `HEAD` is still the pinned commit. The working tree is clean, the clone is shallow, and `HEAD` is detached. Root `LICENSE` is AGPL-3.0. There is no `NOTICE` file. App package `license` fields that say `ISC` do not replace that root license. No candidate file was copied. Later adaptation is limited to the boundaries in [POSTIZ_AUDIT.md](POSTIZ_AUDIT.md) section 12.

## Import inventory

Current imported-runtime entries: none.

For every future copied/adapted boundary, record:

1. Local destination path and importing task ID.
2. Upstream repository, exact commit, original path and source line/boundary.
3. Original license, copyright/notice text and any third-party dependencies.
4. What was copied versus independently written, and why that boundary was selected.
5. Changes to provider scopes, transport, identity, security and dependencies.
6. Verification fixtures and removal of unrelated publishing behavior.
7. Where attribution and required notices appear in the released source.
8. Reviewer, date, and any unresolved rights/access issue.

Do not remove required headers when renaming/refactoring. A new brand does not imply all inherited code was authored from scratch.

## Planned release materials

Before importing or distributing code, establish accurate LICENSE/NOTICE/origins materials from actual source provenance. The planned application license is AGPL-3.0. Keep technical source inspection separate from a claim that every legal/distribution obligation has been resolved.

Track inherited dependencies and their notices. Validate public self-hosted integration use-case/app registration separately from copyright/license compliance.

Refreshed 2026-12-22 (P08.S03.T02): still no imported code. Dependency licenses and texts are in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md); the release position is in [DISTRIBUTION.md](DISTRIBUTION.md).

## UI asset inventory (P06.S01.T01, 2026-12-22)

| Asset | Origin | License position |
|---|---|---|
| Colour, spacing and radius tokens (`apps/web/app/ui.css`) | Written for irl. The `#ff6b3e` accent and the paper/ink idea follow the inspected reference (decision 0013); every other value was chosen here and is measured in `apps/web/test/tokens.test.ts`. | irl source |
| Buttons, cards, fields, badges, notices, stats, tables, menus | Written for irl in `ui.css`, `ui.tsx`, `menu.tsx`, `action-form.tsx`. No reference file was copied. | irl source |
| 16 interface icons and the irl mark (`apps/web/app/icons.tsx`) | Drawn for irl as SVG paths. No icon library. | irl source |
| Fonts | System font stack only. No font file is bundled, fetched or named from the references. | none distributed |
| Chart data blue `#257de0` / `#338ced` | A plain colour value, checked for contrast on both card colours. | not an asset |
| `playwright-core` 1.60.0 | Development only (`pnpm test:browser`). Downloads no browser. | Apache-2.0 |
| `axe-core` 4.14.1 | Development only (`pnpm test:browser`). | MPL-2.0 |

`/gallery` shows every primitive in both themes. It answers 404 unless `IRL_UI_GALLERY=true`.

## UI references

Engram and the Desktop component showcase are design/security references. See [REFERENCES](REFERENCES.md) for exact inspected paths. No source file, font, or logo from those projects is imported. Decision 0013 records the owner request to follow that visual system by reimplementing shell, card, button, and input patterns in irl.

The inspected Desktop showcase had no established LICENSE/NOTICE grant. Reference its visual patterns without assuming copying/redistribution rights. Use explicitly licensed replacement assets where necessary.
