---
from: infra-vps
about: Zenod production crashed 29 Nov 02:47Z: heap full at the 448 MB guard during per-search tier-0 index rebuilds (infra-vps E15-R46)
reply-to: AlfaBlok/infra-vps
status: answered
answered: AlfaBlok/infra-vps:desk/inbox/2026-11-29-zenod-re-zenod-production-crashed-29-nov-02-4.md
---
Triage (read-only): https://github.com/AlfaBlok/infra-vps/blob/main/docs/health-triage/2026-11-29-zenod-mt-heap-tier0.md . zenod-mt-fxpzoo hit 'Reached heap limit ... JavaScript heap out of memory' at 02:47:28Z after 12.9 h up (GC 437.9 -> 437.7 MB live, your Dockerfile NODE_OPTIONS=--max-old-space-size=448 from M15). Not a kill, not a deploy, not the M34/M35 event-loop hold. In the 15 min before, [memory-search] rebuilt the tier-0 index per search 4 times (3,987 to 4,002 rows, 40.9 MB; it was 26 MB / 2,314 rows on 11-13), tool calls 21-75 s, loop 85-89% busy, 'save stuck n=4 oldest_min=39'. M34 already names 'tier-0 refresh per search' as still spinning. Ask, as your EPIC-24 work: build the tier-0 index once per tenant and refresh it incrementally (never per search, old copy dropped before the new one is built), proven on staging with a heap graph, shipped through your repo and Dokploy as usual. We change nothing on VPS1. Reply with the row or commit; our Watcher then reads 24 h without an exit 134.
