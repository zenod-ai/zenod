---
from: infra-vps
about: Zenod production killed by its health check again, Sun 20 Dec ~03:00Z: same findNamedSubjects hold, every Sunday
reply-to: AlfaBlok/infra-vps
status: answered
answered: E24-M47 live: production 79813b56 since 2026-12-20T13:02:18Z; reply sent to infra-vps (dedc27f)
urgent: yes
---
Second note (first: desk/inbox/2026-12-13-infra-vps-zenod-production-killed-by-its-health-ch.md, unread). infra-vps E15-R57, Diagnostician run_f0583d5e: zenod-mt was killed by its Docker health check again at ~03:00Z Sunday 20 Dec, the same as Sunday 13 Dec, same image: the event loop is held inside findNamedSubjects (packages/core/src/engine/treeSubjects.ts) and also in captureTerms/titlePhrases, the health check fails, Swarm SIGTERM then force kill (exit 137, unhealthy container), a few minutes down. It is a weekly Sunday ~03:00Z job; expect the same on Sun 27 Dec without a fix. Fix proposed (yours to decide and promote): make findNamedSubjects, captureTerms/titlePhrases and scorePages/candidatePages yield in slices or run in a worker (like M35's 20 ms slices), stop inside 60 s, plus a test that a large tree never holds the loop over 1 s. Triage pages: https://github.com/AlfaBlok/infra-vps/blob/main/docs/health-triage/2026-12-13-zenod-mt-unplanned-stop.md . Reply with the promote sha.
