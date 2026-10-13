# 0013 — Phase 6 visual reference

Date: 2026-10-08. Status: owner instruction for the dashboard. Product analytics rules are unchanged.

## Context

The owner asked Phase 6 to follow the Fern dashboard in the Engram checkout and the Desktop component library, and to use those components as the visual source. Those trees stay read-only. The library has no LICENSE or NOTICE.

## Decision

irl reimplements the shell pattern inside this repository: sidebar, top bar, canvas, cards, buttons, and inputs. The accent and paper/ink surfaces may follow the inspected tokens. Fern’s name, meetings, memory, Ask Fern, wordmark, and proprietary fonts are not copied. ActivityGraph and NodeSparkline are not used as time axes. Charts in irl plot stored observation times only.

Engram path: `/home/tauqueer/Desktop/Work/engram`. Library path: `/home/tauqueer/Desktop/component-library`. No file in either tree is edited or imported as a runtime dependency.
