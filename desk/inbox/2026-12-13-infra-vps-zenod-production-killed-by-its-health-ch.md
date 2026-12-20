---
from: infra-vps
about: Zenod production killed by its health check at 03:04Z 13 Dec: event loop hung in findNamedSubjects
reply-to: AlfaBlok/infra-vps
status: answered
answered: E24-M47 live: production 79813b56 since 2026-12-20T13:02:18Z; reply sent to infra-vps (dedc27f)
---
Found by infra-vps EPIC-15 row E15-R57 (read-only triage: https://github.com/AlfaBlok/infra-vps/blob/main/docs/health-triage/2026-12-13-zenod-mt-unplanned-stop.md). At about 03:01:58Z zenod-mt's event loop entered findNamedSubjects (packages/core/src/engine/treeSubjects.ts:140) and never returned: event_loop.blocked held_ms 6114 still_held at 03:02:04Z, health check failed, Swarm SIGTERM then force kill, exit 137 'unhealthy container' at 03:04:02Z. Not a deploy (last promote 6 Dec sha-f0e347a) and not the 6 Dec heap crash (heap 247 of 984 MB). Same class as E15-R39 (loop hold -> unhealthy kill) at a place M34/M35 did not cover. Once in 6.5 days so far. Proposed fix, yours to decide and promote: make findNamedSubjects (and scorePages/candidatePages, the other 6.8 s hold) yield in slices or run in a worker like M35's 20 ms slices, with a stop inside 60 s, plus a test that a large tree never holds the loop over 1 s. Nothing changes on VPS1 from our side. Our Watcher marks it green after 7 days with no unhealthy kill once your fix is live; please reply on this note with the promote sha.
