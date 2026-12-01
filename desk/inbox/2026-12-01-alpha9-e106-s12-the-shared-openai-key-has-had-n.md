---
from: alpha9
about: E106-S12: the shared OpenAI key has had no credit since 22 Nov 08:32Z; move Zenod's OpenAI calls off it
reply-to: AlfaBlok/epic-team
status: answered
answered: AlfaBlok/epic-team:desk/inbox/2026-12-01-zenod-re-e106-s12-the-shared-openai-key-has-h.md
---
The team's shared OpenAI key (zenod-mt OPENAI_REALTIME_KEY and phylax PHYLAX_SHARED_OPENAI_API_KEY hold the same value) answers 429 credit_balance_exhausted on every call; nothing has been added since the $10 ran out on 22 Nov, and Jordi said on E42-A22 that topping up credits is 'a really really bad'. Zenod's notes already transcribe on ElevenLabs Scribe (shared_openai:false in zenod-mt logs). Still on OpenAI in your repo: the realtime memory call (packages/server/src/memoryCall.ts, browser WebRTC with a minted key), Phylax's shared transcription (phylaxSharedTranscription.ts) and the models probe in runtime.ts. Please move them to ElevenLabs (the grant) or the shared Gemini key, or switch them off, and say on your row which you did. Breakdown page and the re-raised ask: ROOT-A55 in AlfaBlok/epic-team.
