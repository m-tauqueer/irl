# 0014 — Phase 7 before a live X connection

Date: 2026-10-09. Status: owner instruction.

## Context

The owner asked to finish phase 7 after the dashboard commit, and to leave the X connection for later.

## Decision

Implement the report contract, both adapters, the evidence gate, and the analyst page now. Do not send a live model call and do not send an X call as part of this work. AI stays off until the operator sets one provider, model, and key. Official platform facts stay out of model input until that source's processing permission is recorded.

## Consequences

Analytics pages keep working with AI disabled. A saved report explains approved manual facts and does not calculate them. Account-period reports are still open. Live provider acceptance waits for an authorized key.
