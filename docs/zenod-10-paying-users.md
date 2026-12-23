# EPIC-27: Zenod: 10 paying users

Spine profile: compact
Repository: zenod-ai/zenod
Primary document: docs/zenod-10-paying-users.md
Spine ID: zenod-10-paying-users
Root spine: [EPIC-0: Zenod — a paying user on WhatsApp](EPIC-0-FOUNDATION-SPINE.md)
Parent spine: [EPIC-0: Zenod — a paying user on WhatsApp](EPIC-0-FOUNDATION-SPINE.md)
Additional root rationale: n/a
Integration branch: main
Integration policy: main-direct

## Goal

Ten people pay for Zenod by 31 December 2026. Jordi's own target, 15 Nov 06:19Z: "Paying Zenod users: 0 now, 10 by 31 Dec". On 16 Nov 06:26Z (vn_15aa4467) he took it out of "Zenod: 5 testers": "For me, paying users, that's a key result that doesn't belong to this objective." It is its own objective in agent_team docs/pursuits.json (id `zenod-paying-users`, row agent_team E40-S66), right after Zenod: 5 testers in his order.

Goal sentence: Ten people pay for Zenod by 31 December.

## Serves

[EPIC-0: Zenod — a paying user on WhatsApp](EPIC-0-FOUNDATION-SPINE.md): its DOD-3 is one live payment; this spine is the ten that follow.

## Done means

- [ ] E27-1 Ten accounts are on a live Zenod subscription that pays, by 31 Dec 2026 (read 4 times a day by agent_team's check `zenod-paying` from Zenod's public counts `paying_customers`; 0 of 10 on 16 Nov)

## Current State

Owner: Delivery Manager (switched off until Jordi switches it on)
Status: active
Last attempted: 2026-11-16 agent_team E40-S66 (run_1554ec5f): spine made as the home of the objective "Zenod: 10 paying users"
Result: the objective and its key result exist; nothing works on it yet: testers come first in his order
Evidence: [the objective in his list](https://team.alpha9.io/objectives)
Waiting on: none
Approved work: none
Next action: none until its Delivery Manager is switched on; the testers who finish their free memories are the first who can pay
Source revision: main
Verified at: 2026-11-16

## Issue Ledger

| ID | Role | Assignee | Title | Status | Depends on | PR / Commit | Integration | Evidence | Last Update | Next Action |
|---|---|---|---|---|---|---|---|---|---|---|
| E27-S1 | Ticket worker | unassigned | E27-1: the path from testers to ten paying users by 31 Dec: who pays first (testers past their 30 free memories), the price and checkout they meet, and the weekly count, as one plan for Jordi | draft | EPIC-7 (five testers first, his order) | none | main | none yet | 2026-11-16 | waits behind Zenod: 5 testers; Jordi readies it |

## Decisions

| Date | Status | Decision | Why | Evidence | Revisit when |
|---|---|---|---|---|---|
| 2026-12-23 | decided by the overseeing delivery manager (agent_team E10-S247) | The Zenod launch manager (objective zenod-launch, assignment as_5eba52d0) looks after draft row E27-S1 | This objective was retired on 22 Nov, so its Delivery Manager (as_8a96e231, never ran) is switched off: "we can't have personas running not linked to an objective on the UX" (Jordi, 22 Dec, agent_team ch_1846fc73). The row stays a draft | agent_team docs/evidence/e10-s247/assignments-after.md | paying users becomes its own objective again |
| 2026-11-16 | accepted | Paying users is its own objective, Zenod: 10 paying users, with Jordi's target 10 by 31 Dec | Jordi vn_15aa4467: "For me, paying users, that's a key result that doesn't belong to this objective."; he started agent_team E40-S66 when closing E40-S62 | agent_team E40-S66 | he changes the target |

## Operating Learnings

none
