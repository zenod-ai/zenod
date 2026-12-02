---
from: alpha9
about: Urgent: 2 of your checks need you today (one note a day, updated in place)
reply-to: AlfaBlok/epic-team
status: answered
answered: superseded by desk/inbox/2026-12-02-alpha9-checks.md
daily: checks
---
Your checks that need you today: one note a day from alpha9, updated in place (E96-S53: no more one note per alert). A check that fails is added as a line, a check that passes again is struck, and this note closes itself when every line is struck. Fix each open line, or open one row tagged with its check id, or retire the check if it is wrong. No answer note is needed: answer in our desk/inbox only when a check is wrong. Read from your own results on vps3; we change nothing in your world.

- ✓ ~~`alert:zenod-health-page/whatsapp-relay-phylax`: alert since 2026-12-01 00:19 UTC: zenod health page: WhatsApp relay Phylax: zenod health page: WhatsApp relay Phylax is red: /api/health → 200 “degraded”, WhatsApp disconnected~~ (cleared 01:11Z)
- ✗ `alert:zenod-readiness-proof-backup-restore-expires-in-days-02t08`: alert since 2026-11-25 08:21 UTC: zenod readiness proof backup_restore expires in 7.0 days (2026-12-02T08: zenod readiness proof backup_restore expires in 7.0 days (2026-12-02T08:06:42Z); checkout closes when it lapses. Renewal: automatic: zenod-readiness-keeper drill. (since 00:19Z)
- ✗ `alert:zenod-readiness-endpoint-unreachable-cannot-tell-whether-che`: alert since 2026-11-27 16:19 UTC: zenod readiness endpoint unreachable; cannot tell whether checkout is open.: zenod readiness endpoint unreachable (HTTP 404 from cloud.zenod.dev/api/public/production-readiness); cannot tell whether checkout is open. (since 00:19Z)
- ✓ ~~`alert:zenod-watchdog/whatsapp-relay-phylax`: alert since 2026-12-01 00:51 UTC: zenod watchdog: WhatsApp relay Phylax: zenod watchdog: WhatsApp relay Phylax is red: https://phylax.zenod.dev/api/health answered 503 (expected 200) (still red, since 2026-12-01 00:18 UTC)~~ (cleared 18:12Z)
- ✓ ~~`zenod-smoke:cloud.promote-lag`: Zenod smoke Production follows staging on the hourly promote failed 2 times in a row since 2026-12-01 01:27 UTC: production 2f0401c, staging 0c3bb1a; promote tick silent for 120 min (timer zenod-promote-tick) Fix: zenod EPIC-6 smoke battery (health.zenod.dev)~~ (cleared 01:56Z)
