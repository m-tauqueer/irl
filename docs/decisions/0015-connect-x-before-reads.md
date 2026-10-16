# 0015 — Connect X before any profile read

Date: 2026-10-09. Status: owner instruction.

## Decision

Connect X is the primary accounts action. Add by hand stays on the page as a fallback. The owner chooses which handwritten row receives the X login. The extra copy stays manual.

The callback exchanges the authorization code and stores the encrypted tokens. It does not call the X profile or post endpoints. The row stays unverified until a later credits check allows that read.
