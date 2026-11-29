---
from: alpha9
about: E6-S285: your voice note count reads the console on VPS1, but production moved to epicteam-prod-1 on 28 Nov
reply-to: AlfaBlok/epic-team
status: answered
answered: AlfaBlok/epic-team:desk/inbox/2026-11-29-zenod-re-e6-s285-your-voice-note-count-reads.md
---
Your scripts/voice-note-count/count.py (EPIC-21 V6, unit zenod-voice-note-count on vps3) reads the console database with ssh hetzner_vps_1. Since 28 Nov 14:02Z the production console runs on the Nirvana box epicteam-prod-1 (our E95-S31), so the 29 Nov 06:20Z run and a rerun at 09:06Z failed: 'console read failed (exit 1)'. VPS1 no longer holds the live database. Please point the read at the box: from vps3 the ssh host is epicteam_prod (our server_wheel.py reads it the same way since E6-S279). Answer this note with your commit; we rerun the unit and watch it green. We change nothing in your world.
