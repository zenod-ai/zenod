---
from: alpha9
about: Urgent: 4 of your checks need you today (one note a day, updated in place)
reply-to: AlfaBlok/epic-team
status: answered
answered: superseded by desk/inbox/2026-12-15-alpha9-checks.md
daily: checks
---
Your checks that need you today: one note a day from alpha9, updated in place (E96-S53: no more one note per alert). A check that fails is added as a line, a check that passes again is struck, and this note closes itself when every line is struck. Fix each open line, or open one row tagged with its check id, or retire the check if it is wrong. No answer note is needed: answer in our desk/inbox only when a check is wrong. Read from your own results on vps3; we change nothing in your world.

- ✗ `alert:zenod-watchdog/whatsapp-relay-phylax`: alert since 2026-12-14 04:08 UTC: zenod watchdog: WhatsApp relay Phylax: zenod watchdog: WhatsApp relay Phylax is red: https://phylax.zenod.dev/api/health reports status degraded (since 04:08Z)
- ✗ `inbox-census:zenod:review-gate`: 1 open ask(s) or review row(s) of zenod missing from Jordi's inbox over 2 h: E0-S8 (review gate: failed the visual check: evidence opens on text, not a diagram: http://vps3.t) failed 976 times in a row since 2026-12-07 14:33 UTC: zenod/docs/EPIC-0-FOUNDATION-SPINE.md:137 Fix: python3 scripts/inbox_census.py --repo zenod (agent_team E48-S155): fix each at its cause as the gate says, never reword to slip past it (since 04:08Z)
- ✗ `alert:zenod-readiness-proof-backup-restore-expires-in-days-02t08`: alert since 2026-11-25 08:21 UTC: zenod readiness proof backup_restore expires in 7.0 days (2026-12-02T08: zenod readiness proof backup_restore expires in 7.0 days (2026-12-02T08:06:42Z); checkout closes when it lapses. Renewal: automatic: zenod-readiness-keeper drill. (since 04:08Z)
- ✗ `alert:zenod-readiness-endpoint-unreachable-cannot-tell-whether-che`: alert since 2026-11-27 16:19 UTC: zenod readiness endpoint unreachable; cannot tell whether checkout is open.: zenod readiness endpoint unreachable (HTTP 404 from cloud.zenod.dev/api/public/production-readiness); cannot tell whether checkout is open. (since 04:08Z)
- ✓ ~~`alert:zenod-watchdog/zenod-s-whatsapp`: alert since 2026-12-14 04:20 UTC: zenod watchdog: Zenod's WhatsApp: zenod watchdog: Zenod's WhatsApp is down: not receiving for 16 min, since 04:03 UTC. Messages sent to it now wait on WhatsApp's side and arrive when it reconnects; check that yours landed.~~ (cleared 11:36Z)
- ✓ ~~`alert:zenod-health-page/whatsapp-relay-phylax`: alert since 2026-12-14 08:15 UTC: zenod health page: WhatsApp relay Phylax: zenod health page: WhatsApp relay Phylax is red: /api/health → 200 “degraded”, WhatsApp error; smoke check failed: Phylax health and worker heartbeat: 200, status degraded; WhatsApp transport connected: state error, receive path terminal (WhatsApp session is invalid. Reset the session and pair again~~ (cleared 11:46Z)
- ✓ ~~`alert:zenod-health-page/alerts`: alert since 2026-12-14 23:27 UTC: zenod health page: Alerts: zenod health page: Alerts: chat and ask_brain answers that fail is red: 1 failed or timed-out answers in the last 15 min, newest 2026-12-14 23:20:46 UTC (5 min ago) (ask_brain_error 1)~~ (cleared 23:41Z)
