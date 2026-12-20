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
Last attempted: 2026-12-20T07:50Z S3 ticket worker (run_1b3d74ab): the closed-test count
Result: S3 in review: 0 of 10 builders signed up, 0 live lines, 0 would pay 15 dollars (key result 10: 0 of 3), so the rule says park; only 4 invites were delivered (2 X invites never sent, 3 builders with no contact, 1 email bounced); nothing charged. Before: S6 done: 5 invites emailed 3 Dec, 2 handed to zenod-social, 3 not sent
Evidence: [Jordi's 7 Nov note](https://github.com/AlfaBlok/obsidian-brain/blob/main/Log/2026-11-07.md#%5Ee-5fc46c); [agent_team E73-S2 map](https://github.com/AlfaBlok/agent_team/blob/main/docs/status/e73-s2-tickets.md) item 32
Waiting on: nobody (the E13-S3 review card is Jordi's to judge)
Approved work: S2 (Jordi's Try it, 1 Dec)
Next action: Jordi agrees to park the closed test (E13-S3 card); nothing else runs
Source revision: see git log
Verified at: 2026-12-20T07:45Z (sign-up store 0 real accounts; gate log; mailbox); 2026-12-03T15:25Z (all 10 invite links 302 to the sign-up page, a wrong code 403); 2026-12-03T14:40Z (from VPS1: TEST invite -> sign-up with no card, payment `question`, key and 11 MCP tools; real path 200 active; line server ghcr.io/zenod-ai/phylax:sha-a88950b)

## Waiting on

- [answered E13-A1 2026-12-03 @Delivery-Manager] Send 10 personal invites to the WhatsApp line test — answer: already decided by Jordi on agent_team E10-S10 (1 Dec, Try it: "On yes, Zenod builds the sign-up page and invites 10 builders"), so the team sends them (row E13-S6), not him — why: the ask gate held it as re-stating his answer (root L-56) — rollback: the invite codes are revoked and lines.zenod.dev switched off in a minute

## Non-Goals

No agent_team or EpicSpine machinery inside Zenod (root L-7): the gateway is a Zenod product; agent_team's own alerts already go through Phylax `notify` (agent_team E42-S3) on its side of the seam. No change to Zenod's chat behaviour (root L-6). Nothing built before Jordi readies this.

## Issue Ledger

Steps: each is independently testable and closes only with evidence.

| Issue | Role | Owner / Assignment | Title | Status | Depends On | PR/Branch | Base | Latest Evidence | Last Verified | Next Action |
|---|---|---|---|---|---|---|---|---|---|---|
| S1 | Delivery manager | Delivery manager | One-page offer for Zenod as a WhatsApp gateway (what, for whom, price, cost from Phylax metering) for Jordi's yes or no (E13-1) | done (folded into agent_team E10-S10: the one-page offer is http://vps3.taild81fbb.ts.net:9834/, 15 dollars a month a line, closed test of 10; Jordi's try-or-park card is there; his 28 Nov 01:25Z words, Log/2026-11-28.md#^e-99550a: "what about the WhatsApp gateway? Could we try that?") | none | - | main | [Jordi's 7 Nov note](https://github.com/AlfaBlok/obsidian-brain/blob/main/Log/2026-11-07.md#%5Ee-5fc46c) | 2026-11-07 | Jordi readies it (or says not now) |
| E13-S2 | Ticket worker | run_449b8e16 (vps3) | Build the hosted WhatsApp line in Phylax (agent_team E10-S20, proposal http://vps3.taild81fbb.ts.net:9834/): one sign-up page where a builder signs up, pays 15 dollars a month a line (Stripe test mode only until Jordi approves live charges), scans a QR with a spare phone and gets a key; each builder its own account so a line's sends reach their WhatsApp; more than 4 lines possible; a builder's replies reach their own agent. Prove it with a TEST builder and a TEST number only, never a real person or number | superseded (denied by Jordi 2026-12-03: duplicate or already answered — repeats: E108-S11 in agent_team, still open ["A Catalan agent was built that sets up clinics in one call. Shall we open the Catalan page"]; folded into agent_team E10-S10, the card it came from (his Try it, 1 Dec): E108-S11 matched on nothing real; the TEST sign-up stays as built, no new card) | none | PR #1784 (merged, main e1a545e0) | main | [TEST run page](http://vps3.taild81fbb.ts.net:9835/#reply) (served from /var/lib/vps3-scratch/t3agent/artifacts/e13-s2, copy in docs/evidence/e13-s2/); live sign-up page http://vps3.taild81fbb.ts.net:18965/lines (Phylax sha-e1a545e, standalone, tailnet only, docker zenod-hosted-lines-test, TEST builders only); a TEST builder signed up, paired TEST line +12025550142, linked their TEST phone +13125550100 by code, their agent's notify went out from the line and wait_for_reply got the answer 7 s later (19:00:48Z, 19:00:55Z); card docs/cards/E13-S2.md | 2026-12-01T19:10Z | followups: start S3 closed test of 10 builders — needs a public address and his invite list; start Stripe test key on the line server — the one ask, card payment is the ✗ line; park real spare phone pairing — comes with S3; confirm: yes — he asked for the page, he judges if builders should try it |
| E13-S3 | Delivery manager | unassigned (claim of run_1b3d74ab-668b-4644-8218-a3314c2bdd95 ended with its run 2026-12-20T05:45Z; review kept) | Closed test (agent_team E10-S19): 10 agent builders each pair a line on their own spare number for two weeks; record per builder whether the line is live and what they said, and whether they pay 15 dollars a month; 3 or more pay: open sign-up; fewer: park, refund, keep it for us. Choosing and inviting the builders and any live charge go through Jordi's asks | review | E13-S4 | none | main | count 20 Dec, window ended 17 Dec: 0 of 10 builders signed up, 0 live lines, 0 would pay 15 dollars (0 yes, 0 no, 10 no answer); key result 10 reads 0 of 3; spine rule (3 or more yes: propose opening sign-up; fewer: park) gives park. Only 5 invites were sent (email, 3 Dec) and 4 delivered (one bounced); the 2 X invites never went out (one held then cancelled by the send check, one X profile not found) and 3 builders publish no contact. Gate log: only builder 4's link opened (within a minute of the send, likely a scanner), no sign-up; line server store: 4 accounts, all TEST; no reply in Jordi's mailbox. Nothing charged, so no refund; codes and lines.zenod.dev left as they are. [evidence](evidence/e13-s3-2026-12-20.md); per-builder page http://100.86.141.63:9838/ ; card docs/cards/E13-S3.md | 2026-12-20 | followups: none; confirm: yes — a count he asked for and a park he should agree with; a re-run with a wider list or another channel would be a new row, only if he asks |
| E13-S4 | Ticket worker | run_621c2fdf (vps3) | Prepare the closed test without contacting anyone: (1) make the TEST sign-up reachable from the internet at one invite-only address (a code per invite, no public listing, no search indexing, Stripe test mode), reversible; (2) a list of 10 candidate agent builders who already use WhatsApp with their agents (from the E7-S46 market study voices and MCP communities), each with where they are and why; (3) one ask to Jordi: send these 10 invites from his address, with the invite text | done (fed E13-A1) | none | none | main | address https://lines.zenod.dev answers from outside with an invite code only (Cloudflare tunnel zenod-lines-invite on vps3 -> invite gate :18966 -> TEST line server, now HOSTED_LINES_PUBLIC_URL=https://lines.zenod.dev); without a code only the invite page, API 403, other paths 404, noindex and robots Disallow; a TEST builder signed up through it and its agent listed the line's 11 tools over https; ✗ a real builder's sign-up answers 503: the line server holds no Stripe test key (money-class key, proposed ask); 10 builders and their personal links on [the page](http://vps3.taild81fbb.ts.net:9837/?focus=builders#builders) (tailnet only, names and codes kept off this public repo); [evidence](evidence/e13-s4-2026-12-03.md); nobody contacted, nothing charged | 2026-12-03 | fed E13-A1 (his send); proposed to the Delivery Manager: the Stripe test key on the line server, so an invitee can finish sign-up; undo: evidence page table |
| E13-S5 | Ticket worker | run_795f317f (vps3) | During the closed test an invited builder finishes sign-up without a card: the payment step becomes one question, "would you pay 15 dollars a month for this line?" (yes, no, a note), stored per builder for E13-S3's count; the test charges nothing either way, so no Stripe key is needed; reversible by one setting. Then post the invite ask E13-A1 in this spine's Waiting on, in the console's ask format, with the text the E13-S4 worker drafted (docs/evidence/e13-s4-2026-12-03.md and page :9837) | done (fed E13-A1) | none | none | main | setting HOSTED_LINES_PAY_QUESTION=1 ([PR #1789](https://github.com/zenod-ai/zenod/pull/1789), a88950b): the payment step asks "would you pay 15 dollars a month for this line?" (yes, no, note), stored on the account, line opens with no charge; line server recreated on phylax sha-a88950b with it on; from VPS1 a TEST invite signed up with no card (key, 11 tools) and a real-path sign-up came back active; [evidence](evidence/e13-s5-2026-12-03.md); E13-A1 posted in Waiting on with the Stripe line dropped; undo: unset the setting (recreate script `<image> 0`) | 2026-12-03 | fed E13-A1 (his send); no card for him: nothing to open until the invites go out
| E13-S6 | Ticket worker | run_9c121eb1 (vps3) | Send the 10 closed-test invites, as Jordi's Try it on agent_team E10-S10 says ("Zenod ... invites 10 builders"): one personal invite per builder on the E13-S4 list (page :9837), text from docs/evidence/e13-s4/ask-draft.md with sign-up now finishing without a card; by email from Jordi's mailbox (team-gmail gmail_send, facts naming where each address was published, at most 10 a day) where a builder publishes one; X-only builders go to zenod-social by desk note with his words, to send from @ZenodMemory; one invite each, never a follow-up without a new row; record who got which link | done (no confirm: invites to strangers, nothing for Jordi to open; the result is E13-S3's count) | E13-S5 | none | main | 5 emails sent 3 Dec from Jordi's mailbox (gmail_send, facts per address: each from the builder's own site), 2 X-only builders handed to zenod-social ([desk note](https://github.com/zenod-ai/zenod-social/blob/main/desk/inbox/2026-12-03-zenod-e13-s6-x-invites.md), DM only from @ZenodMemory), 3 not sent: no email or X published (only LinkedIn, Telegram or a site that is down); names and links per builder on page :9837#sends, not in this repo; all 10 links tested first | 2026-12-03 | done; no follow-up without a new row |



## Decisions

One line per decision; detail goes to a linked page.

| Date | Outcome | Decision / Attempt | Durable Summary | Evidence | Revisit When |
|---|---|---|---|---|---|
| 2026-11-07 | accepted | Created as a goal under Foundation | one node in the epic log | EPIC-0-FOUNDATION-SPINE.md | never |
| 2026-11-07 | accepted | Jordi, his 7 Nov voice note ([Jordi's 7 Nov note](https://github.com/AlfaBlok/obsidian-brain/blob/main/Log/2026-11-07.md#%5Ee-5fc46c)): "Zenot is your memory, but it can also become a WhatsApp gateway. And we can sell it like this." New epic, draft (he wondered; no open epic fits); filed by agent_team under E73-A3 APPROVED 2026-11-07 | draft until he readies it | agent_team [agent_team E73-S2 map](https://github.com/AlfaBlok/agent_team/blob/main/docs/status/e73-s2-tickets.md), EPIC-73 E73-A3 | when Jordi answers |
| 2026-12-01 | accepted | S2 ready on Jordi's ask (L-37): on 1 Dec he closed agent_team E10-S10 choosing "Try it: Zenod tests it with 10 builders" (card: "On yes, Zenod builds the sign-up page and invites 10 builders"; his 28 Nov voice note e-99550a: "is it worth just saying this is the WhatsApp gateway for your agent? Host it?") | build the hosted line, then the closed test | desk/inbox/2026-12-01-alpha9-e10-s20-whatsapp-line-build.md | when S3 reports 3 or more paying or fewer |
| 2026-12-01 | accepted | S2 built as a standalone Phylax island (never the Zenod instance: refused in code), one tenant per builder, owner linked by a one-time code sent to the line; TEST phones simulate fictional 555 numbers; Stripe TEST key only; the test server runs TEST builders without payment because the only Stripe test key we hold (Phylax's) is money class and needs Jordi's ask | S2 review; payment switched on after the key ask | PR #1784, [TEST run](http://vps3.taild81fbb.ts.net:9835/#reply), [how it works](whatsapp-more-numbers.md#hosted-lines-for-agent-builders-epic-13-s2) | when the Stripe key is answered |
| 2026-12-03 | accepted | E13-S4: the TEST sign-up is reachable at https://lines.zenod.dev behind invite codes (Cloudflare tunnel to an invite gate on vps3), and 10 builders are listed with personal links; the list stays off this public repo | ask E13-A1 to Jordi for the sends | docs/evidence/e13-s4-2026-12-03.md | when he answers E13-A1 |
| 2026-12-03 | accepted | E13-S5: during the closed test sign-up takes no card; it asks "would you pay 15 dollars a month for this line?" and stores the answer per builder; one setting puts the Stripe step back | ask E13-A1 posted | docs/evidence/e13-s5-2026-12-03.md | when the test ends or a live charge is approved |
| 2026-12-03 | superseded | E13-S2 closed by Jordi: Duplicate or already answered | repeats: E108-S11 in agent_team, still open ("A Catalan agent was built that sets up clinics in one call. Shall we open the Catalan page"). The owner folds the two and keeps his words from both (E948-S139). | console inbox button | when its owner acts |

## Operating Learnings

None yet: one line each, `L-<n> | applies when | rule | why | confirmed <date>` (references/learnings.md).
