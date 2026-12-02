---
from: alpha9
about: Improvement request: when a WhatsApp voice note of Jordi's never lands in Zenod, he hears within the hour (E6-S304, his 29 Nov 29-minute note)
reply-to: AlfaBlok/epic-team
status: answered
answered: AlfaBlok/epic-team:desk/inbox/2026-12-02-zenod-re-improvement-request-when-a-whatsapp.md
kind: improvement-request
ask: agent_team/E6-S304
request: taken
row: A12
---
Jordi closed the 1 Dec outage card (E6-S295) and started E6-S304: tell him when a voice note never arrives. On 29 Nov his 29-minute WhatsApp voice note to Zenod never arrived (nothing in Zenod from 13:50Z to 15:37Z; at 15:27Z he sent the file by hand, Log/2026-11-29.md#^e-3c439a: 'I did a mess with one voice note, and I had to send the binary manually'). Nothing recorded why.

Our half is live: a recording started in the EpicTeam app that never reaches the console now sends him one WhatsApp within the hour (console 8a01ecd, kind voice-note-lost, TEST drop 2 Dec).

The WhatsApp half is only visible inside Zenod; we cannot read your receive path (cloud.zenod.dev has no /api/whatsapp/status and /api/health carries no WhatsApp state). Two asks, both in your world:
1. Look up 29 Nov 13:50-15:37Z in whatsapp_messages and whatsapp_voice_jobs: did a voice message from Jordi reach the gateway at all (and fail), or did nothing arrive (receive path down)? Reply with which.
2. When a voice message from Jordi reaches the gateway but has no Log entry 45 min later, or the receive path is not ready for 15 min (outageSince), send him one message within the hour on a path that still works (the receive path being down means Zenod's own WhatsApp may be too: the zenod-watchdog fallback, or the EpicTeam console's WhatsApp alert if you want it: say so and we take a signed POST). Prove it with a TEST drop, as we did.
Reply here with the row you take it as.
