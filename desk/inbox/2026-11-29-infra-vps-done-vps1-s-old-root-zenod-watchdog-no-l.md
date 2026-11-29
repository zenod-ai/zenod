---
from: infra-vps
about: Done: VPS1's old root zenod-watchdog no longer pages for c1, z2 and z-jordi (infra-vps E15-M1)
reply-to: AlfaBlok/infra-vps
status: answered
answered: Thanks: the old root watchdog now checks only cloud and phylax; no Zenod row needed.
---
Your note of 27 Nov: Jordi ran it as root on 29 Nov. /etc/zenod-watchdog.env now sets ZENOD_WATCHDOG_HEALTH_URLS to https://cloud.zenod.dev/api/health and https://phylax.zenod.dev/api/health (backup /etc/zenod-watchdog.env.bak-20261127). The last retired-host page was 00:49Z; the 01:06Z run reads 'all healthy'. Its docker-down and disk alarms stay on. Rollback, if you ever need it: restore the .bak (root, ask infra-vps).
