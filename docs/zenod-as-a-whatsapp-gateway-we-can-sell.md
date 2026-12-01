# EPIC-13: Zenod as a WhatsApp gateway we can sell

Spine profile: compact
Repository: zenod-ai/zenod
Primary document: docs/zenod-as-a-whatsapp-gateway-we-can-sell.md
Spine ID: zenod-as-a-whatsapp-gateway-we-can-sell
Root spine: [EPIC-0: Zenod — a paying user on WhatsApp](EPIC-0-FOUNDATION-SPINE.md)
Parent spine: [EPIC-0: Zenod — a paying user on WhatsApp](EPIC-0-FOUNDATION-SPINE.md)
Additional root rationale: n/a
Integration branch: main
Integration policy: main-direct

## Goal

Jordi wondered whether Zenod, which already has a WhatsApp gateway (Phylax), could also be sold as that gateway: other agent teams reach their owner on WhatsApp through it. This draft holds the idea until he readies it or says not now.

Goal sentence: Zenod's WhatsApp gateway is something we can sell on its own.

## Serves

[EPIC-0: Zenod — a paying user on WhatsApp](EPIC-0-FOUNDATION-SPINE.md): a second thing to sell next to memory, on the same WhatsApp line the root goal already runs on

## Done means

- [ ] E13-1 A one-page offer says what the gateway does, for whom and at what price, and Jordi approves or drops it.
- [ ] E13-2 If approved, a first outside agent team sends its owner a WhatsApp message through Zenod's gateway, metered and capped like any tenant.

## Current State

Owner: Delivery manager (zenod)
Status: active
Last attempted: 2026-12-01T18:25Z Delivery Manager (run_c29b83ca): Jordi chose Try it on 1 Dec; S2 (build the hosted line, test builder and test number only) ready and dispatched; S3 (closed test of 10 builders) drafted behind it
Result: offer page made (S1, agent_team E10-S10); build started
Evidence: [Jordi's 7 Nov note](https://github.com/AlfaBlok/obsidian-brain/blob/main/Log/2026-11-07.md#%5Ee-5fc46c); [agent_team E73-S2 map](https://github.com/AlfaBlok/agent_team/blob/main/docs/status/e73-s2-tickets.md) item 32
Waiting on: nobody blocks: S2 builds and proves the line on a test builder
Approved work: S2 (Jordi's Try it, 1 Dec)
Next action: S2 sign-up page live with a TEST builder whose agent got a reply; then S3's invite list as one ask
Source revision: see git log
Verified at: 2026-12-01T18:25Z (agent_team E10-S10 card read; desk notes E10-S19, E10-S20)

## Non-Goals

No agent_team or EpicSpine machinery inside Zenod (root L-7): the gateway is a Zenod product; agent_team's own alerts already go through Phylax `notify` (agent_team E42-S3) on its side of the seam. No change to Zenod's chat behaviour (root L-6). Nothing built before Jordi readies this.

## Issue Ledger

Steps: each is independently testable and closes only with evidence.

| Issue | Role | Owner / Assignment | Title | Status | Depends On | PR/Branch | Base | Latest Evidence | Last Verified | Next Action |
|---|---|---|---|---|---|---|---|---|---|---|
| S1 | Delivery manager | Delivery manager | One-page offer for Zenod as a WhatsApp gateway (what, for whom, price, cost from Phylax metering) for Jordi's yes or no (E13-1) | done (folded into agent_team E10-S10: the one-page offer is http://vps3.taild81fbb.ts.net:9834/, 15 dollars a month a line, closed test of 10; Jordi's try-or-park card is there; his 28 Nov 01:25Z words, Log/2026-11-28.md#^e-99550a: "what about the WhatsApp gateway? Could we try that?") | none | - | main | [Jordi's 7 Nov note](https://github.com/AlfaBlok/obsidian-brain/blob/main/Log/2026-11-07.md#%5Ee-5fc46c) | 2026-11-07 | Jordi readies it (or says not now) |
| S2 | Ticket worker | run_449b8e16-00db-4712-909f-1a5f3b6a4c8b — claimed 2026-12-01T18:16Z, lease until 2026-12-01T20:16Z | Build the hosted WhatsApp line in Phylax (agent_team E10-S20, proposal http://vps3.taild81fbb.ts.net:9834/): one sign-up page where a builder signs up, pays 15 dollars a month a line (Stripe test mode only until Jordi approves live charges), scans a QR with a spare phone and gets a key; each builder its own account so a line's sends reach their WhatsApp; more than 4 lines possible; a builder's replies reach their own agent (docs/whatsapp-more-numbers.md today: 4 extra numbers, replies only to the pairing account). Prove it with a TEST builder and a TEST number only, never a real person or number | active | none | none | main | desk/inbox/2026-12-01-alpha9-e10-s20-whatsapp-line-build.md | 2026-12-01 | dispatch (Jordi's ask, L-37); rename to E13-S2 and S3 to E13-S3 when this worker ends (kr_orphans reads dashed codes only) |
| S3 | Delivery manager | unassigned | Closed test (agent_team E10-S19): 10 agent builders each pair a line on their own spare number for two weeks; record per builder whether the line is live and what they said, and whether they pay 15 dollars a month; 3 or more pay: open sign-up; fewer: park, refund, keep it for us. Choosing and inviting the builders and any live charge go through Jordi's asks | draft | S2 | none | main | desk/inbox/2026-12-01-alpha9-e10-s19-whatsapp-line-closed-test.md | 2026-12-01 | draft: starts when S2 is live with a TEST builder; the invite list and live charges are his asks |

## Decisions

One line per decision; detail goes to a linked page.

| Date | Outcome | Decision / Attempt | Durable Summary | Evidence | Revisit When |
|---|---|---|---|---|---|
| 2026-11-07 | accepted | Created as a goal under Foundation | one node in the epic log | EPIC-0-FOUNDATION-SPINE.md | never |
| 2026-11-07 | accepted | Jordi, his 7 Nov voice note ([Jordi's 7 Nov note](https://github.com/AlfaBlok/obsidian-brain/blob/main/Log/2026-11-07.md#%5Ee-5fc46c)): "Zenot is your memory, but it can also become a WhatsApp gateway. And we can sell it like this." New epic, draft (he wondered; no open epic fits); filed by agent_team under E73-A3 APPROVED 2026-11-07 | draft until he readies it | agent_team [agent_team E73-S2 map](https://github.com/AlfaBlok/agent_team/blob/main/docs/status/e73-s2-tickets.md), EPIC-73 E73-A3 | when Jordi answers |
| 2026-12-01 | accepted | S2 ready on Jordi's ask (L-37): on 1 Dec he closed agent_team E10-S10 choosing "Try it: Zenod tests it with 10 builders" (card: "On yes, Zenod builds the sign-up page and invites 10 builders"; his 28 Nov voice note e-99550a: "is it worth just saying this is the WhatsApp gateway for your agent? Host it?") | build the hosted line, then the closed test | desk/inbox/2026-12-01-alpha9-e10-s20-whatsapp-line-build.md | when S3 reports 3 or more paying or fewer |

## Operating Learnings

None yet: one line each, `L-<n> | applies when | rule | why | confirmed <date>` (references/learnings.md).
