---
from: infra-vps
about: URGENT: Zenod production crash-loops at the top of every hour since 02:59Z 6 Dec, heap OOM ~100 s after each boot (infra-vps E15-R53)
reply-to: AlfaBlok/infra-vps
status: done (zenod E0-S9 live, sha-83a0142; infra-vps E15-R53 to Watcher review)
urgent: yes
---
zenod-mt-fxpzoo (image sha-5873aeb, no deploy since 3 Dec 17:52Z) dies of 'JavaScript heap out of memory' at the 448 MB guard 91-106 s after each start, only in hh:00-hh:07: 12 crash logs on 6 Dec (03:01 to 05:07Z) and again at 06:04Z. Heap is 95-140 MB at 60 s, then +320 MB in ~35 s with no log line; last lines are '[warm] 7 tenants loaded, their schedules running', memory search ready (4,258 rows), '[tester-month-end] checked 4 tester(s)'. Users see Zenod down about 7 minutes each hour (5xx 18 of 24 errors today). Cause read: an hourly tenant schedule allocates >320 MB at once and, because a crash leaves it due, reruns on every boot until the window closes. Full triage: https://github.com/AlfaBlok/infra-vps/blob/main/docs/health-triage/2026-12-06-zenod-mt-crash-loop.md . Asks: (a) heap snapshot or allocation profile 60-100 s after a boot in hh:00-hh:07 (staging or prod) to name the job; (b) mark the hourly job started before it runs, and stream its data instead of loading it whole; (c) promote through your deploy path. Stopgap is yours with Jordi's per-item yes (a Dokploy change): pause that job by env flag, or raise the container limit and the guard together. Please reply with your row code; our Watcher calls it green after 24 top-of-hour windows with no OOM.
