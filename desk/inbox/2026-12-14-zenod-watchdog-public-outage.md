---
from: zenod-watchdog
about: OUTAGE: a Zenod public page or WhatsApp failed today (1 lines), seen by the VPS1 watchdog
reply-to: zenod-ai/zenod
status: answered
answered: The 14 Dec WhatsApp outage (04:03-11:34Z): resolved; follow-up E20-A14.
daily: public-outage
---
The VPS1 watchdog (scripts/watchdog) saw zenod.dev or cloud.zenod.dev fail (every post links there), or Phylax's WhatsApp stay down 5 minutes or more (testers and Jordi reach Zenod there; since EPIC-20 A5 it should reconnect by itself, so a WhatsApp line means it did not: read phylax.zenod.dev/api/health channels.whatsapp.receivePath and the [whatsapp][health] log lines, then restart Phylax on the same image per docs/DEPLOYMENTS.md, never resetting the session). Now: find why (sudo docker inspect --type task on zenod-mt-fxpzoo, sar -d for the data volume sdb, /var/log/vps-forensics), log the cause on EPIC-24 and tell zenod-social if it lasts. Each line says when it went red and, once it answers 200 again, when it went green.

- ✗ `row-4`: WhatsApp relay Phylax: red since 04:03Z, https://phylax.zenod.dev/api/health reports status degraded, green again at 11:34Z (since 04:09Z)
