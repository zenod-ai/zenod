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
Last attempted: 2026-12-01T19:10Z S2 ticket worker (run_449b8e16): the hosted line is built (PR #1784, main e1a545e0) and live for TEST builders on a tailnet test server; a TEST builder signed up, paired a TEST line, linked their TEST phone and their agent got the reply
Result: S2 in review: sign-up, QR pairing, key, one account per builder, agent sends from the line, replies back to the agent (MCP line_replies and wait_for_reply, webhook); card payment built for Stripe test mode but off on the test server (no Zenod Stripe test key there)
Evidence: [Jordi's 7 Nov note](https://github.com/AlfaBlok/obsidian-brain/blob/main/Log/2026-11-07.md#%5Ee-5fc46c); [agent_team E73-S2 map](https://github.com/AlfaBlok/agent_team/blob/main/docs/status/e73-s2-tickets.md) item 32
Waiting on: nobody blocks: S2 sits in review for his look; the Stripe test key for the line server is a proposed ask the Delivery Manager raises (S2 run report)
Approved work: S2 (Jordi's Try it, 1 Dec)
Next action: S3 closed test: a public address, the Stripe test key and the invite list, each as its own ask
Source revision: see git log
Verified at: 2026-12-01T19:10Z (http://vps3.taild81fbb.ts.net:18965/api/health sha e1a545e0; TEST run page :9835)

## Non-Goals

No agent_team or EpicSpine machinery inside Zenod (root L-7): the gateway is a Zenod product; agent_team's own alerts already go through Phylax `notify` (agent_team E42-S3) on its side of the seam. No change to Zenod's chat behaviour (root L-6). Nothing built before Jordi readies this.

## Issue Ledger

Steps: each is independently testable and closes only with evidence.

| Issue | Role | Owner / Assignment | Title | Status | Depends On | PR/Branch | Base | Latest Evidence | Last Verified | Next Action |
|---|---|---|---|---|---|---|---|---|---|---|
| S1 | Delivery manager | Delivery manager | One-page offer for Zenod as a WhatsApp gateway (what, for whom, price, cost from Phylax metering) for Jordi's yes or no (E13-1) | done (folded into agent_team E10-S10: the one-page offer is http://vps3.taild81fbb.ts.net:9834/, 15 dollars a month a line, closed test of 10; Jordi's try-or-park card is there; his 28 Nov 01:25Z words, Log/2026-11-28.md#^e-99550a: "what about the WhatsApp gateway? Could we try that?") | none | - | main | [Jordi's 7 Nov note](https://github.com/AlfaBlok/obsidian-brain/blob/main/Log/2026-11-07.md#%5Ee-5fc46c) | 2026-11-07 | Jordi readies it (or says not now) |
| E13-S2 | Ticket worker | run_449b8e16 (vps3) | Build the hosted WhatsApp line in Phylax (agent_team E10-S20, proposal http://vps3.taild81fbb.ts.net:9834/): one sign-up page where a builder signs up, pays 15 dollars a month a line (Stripe test mode only until Jordi approves live charges), scans a QR with a spare phone and gets a key; each builder its own account so a line's sends reach their WhatsApp; more than 4 lines possible; a builder's replies reach their own agent. Prove it with a TEST builder and a TEST number only, never a real person or number | superseded (denied by Jordi 2026-12-03: duplicate or already answered — repeats: E108-S11 in agent_team, still open ["A Catalan agent was built that sets up clinics in one call. Shall we open the Catalan page"]; folded into agent_team E10-S10, the card it came from (his Try it, 1 Dec): E108-S11 matched on nothing real; the TEST sign-up stays as built, no new card) | none | PR #1784 (merged, main e1a545e0) | main | [TEST run page](http://vps3.taild81fbb.ts.net:9835/#reply) (served from /var/lib/vps3-scratch/t3agent/artifacts/e13-s2, copy in docs/evidence/e13-s2/); live sign-up page http://vps3.taild81fbb.ts.net:18965/lines (Phylax sha-e1a545e, standalone, tailnet only, docker zenod-hosted-lines-test, TEST builders only); a TEST builder signed up, paired TEST line +12025550142, linked their TEST phone +13125550100 by code, their agent's notify went out from the line and wait_for_reply got the answer 7 s later (19:00:48Z, 19:00:55Z); card docs/cards/E13-S2.md | 2026-12-01T19:10Z | followups: start S3 closed test of 10 builders — needs a public address and his invite list; start Stripe test key on the line server — the one ask, card payment is the ✗ line; park real spare phone pairing — comes with S3; confirm: yes — he asked for the page, he judges if builders should try it |
| E13-S3 | Delivery manager | unassigned | Closed test (agent_team E10-S19): 10 agent builders each pair a line on their own spare number for two weeks; record per builder whether the line is live and what they said, and whether they pay 15 dollars a month; 3 or more pay: open sign-up; fewer: park, refund, keep it for us. Choosing and inviting the builders and any live charge go through Jordi's asks | draft | E13-S4 | none | main | desk/inbox/2026-12-01-alpha9-e10-s19-whatsapp-line-closed-test.md | 2026-12-01 | waits on E13-S4's one ask (invites); Jordi's Try it on agent_team E10-S10 stands (their E10-S19), he marked E13-S2 already answered on 3 Dec; the open product waits on 3 or more paying |
| E13-S4 | Ticket worker | run_621c2fdf-929d-4996-aaa0-513b1f8853b6 — claimed 2026-12-03T11:23Z, lease until 2026-12-03T13:23Z | Prepare the closed test without contacting anyone: (1) make the TEST sign-up reachable from the internet at one invite-only address (a code per invite, no public listing, no search indexing, Stripe test mode), reversible; (2) a list of 10 candidate agent builders who already use WhatsApp with their agents (from the E7-S46 market study voices and MCP communities), each with where they are and why; (3) one ask to Jordi: send these 10 invites from his address, with the invite text | active | none | none | main | Jordi's Try it on agent_team E10-S10 (1 Dec): "On yes, Zenod builds the sign-up page and invites 10 builders" | 2026-12-03 | dispatch (his Try it, L-37 row of 1 Dec) |

## Decisions

One line per decision; detail goes to a linked page.

| Date | Outcome | Decision / Attempt | Durable Summary | Evidence | Revisit When |
|---|---|---|---|---|---|
| 2026-11-07 | accepted | Created as a goal under Foundation | one node in the epic log | EPIC-0-FOUNDATION-SPINE.md | never |
| 2026-11-07 | accepted | Jordi, his 7 Nov voice note ([Jordi's 7 Nov note](https://github.com/AlfaBlok/obsidian-brain/blob/main/Log/2026-11-07.md#%5Ee-5fc46c)): "Zenot is your memory, but it can also become a WhatsApp gateway. And we can sell it like this." New epic, draft (he wondered; no open epic fits); filed by agent_team under E73-A3 APPROVED 2026-11-07 | draft until he readies it | agent_team [agent_team E73-S2 map](https://github.com/AlfaBlok/agent_team/blob/main/docs/status/e73-s2-tickets.md), EPIC-73 E73-A3 | when Jordi answers |
| 2026-12-01 | accepted | S2 ready on Jordi's ask (L-37): on 1 Dec he closed agent_team E10-S10 choosing "Try it: Zenod tests it with 10 builders" (card: "On yes, Zenod builds the sign-up page and invites 10 builders"; his 28 Nov voice note e-99550a: "is it worth just saying this is the WhatsApp gateway for your agent? Host it?") | build the hosted line, then the closed test | desk/inbox/2026-12-01-alpha9-e10-s20-whatsapp-line-build.md | when S3 reports 3 or more paying or fewer |
| 2026-12-01 | accepted | S2 built as a standalone Phylax island (never the Zenod instance: refused in code), one tenant per builder, owner linked by a one-time code sent to the line; TEST phones simulate fictional 555 numbers; Stripe TEST key only; the test server runs TEST builders without payment because the only Stripe test key we hold (Phylax's) is money class and needs Jordi's ask | S2 review; payment switched on after the key ask | PR #1784, [TEST run](http://vps3.taild81fbb.ts.net:9835/#reply), [how it works](whatsapp-more-numbers.md#hosted-lines-for-agent-builders-epic-13-s2) | when the Stripe key is answered |
| 2026-12-03 | superseded | E13-S2 closed by Jordi: Duplicate or already answered | repeats: E108-S11 in agent_team, still open ("A Catalan agent was built that sets up clinics in one call. Shall we open the Catalan page"). The owner folds the two and keeps his words from both (E948-S139). | console inbox button | when its owner acts |

## Operating Learnings

None yet: one line each, `L-<n> | applies when | rule | why | confirmed <date>` (references/learnings.md).
