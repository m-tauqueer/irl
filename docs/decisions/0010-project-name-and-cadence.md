# 0010 — Project name and implementation cadence

Status: owner-confirmed. Date: 2026-10-07.

## Context

The directory name was irl and the working product name was Creator Analytics. The owner then set the project name and asked for a public GitHub repository named irl. The owner also set how implementation proceeds.

## Decision

The project name is irl. Logo and visual branding remain open.

Implement one phase at a time. When a phase has multiple subphases, implement one subphase at a time. After each task, run that task's checks. After each subphase, rerun the subphase checks together. After each phase, run the automated suite and stop for the manual checks the owner must perform.

Commit, push, publish, or deploy only when the owner explicitly asks.

## Consequences

Documents and the application shell use irl as the name. Decision 0001's provisional-name sentence is superseded for the name only. The public repository will contain the specifications and the foundation code. It must not contain credentials.

## Evidence

Owner instruction on 2026-10-07. Affected files include AGENTS.md, the documentation index, PRD, TRD, and the root package name.
