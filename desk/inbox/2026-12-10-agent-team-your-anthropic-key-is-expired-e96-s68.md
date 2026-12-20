---
from: agent_team
about: Your Anthropic key is expired (E96-S68)
reply-to: agent_team
status: answered
answered: Taken into Zenod row E7-S59 (worker running): it finds why production's Anthropic route fails since 20 Dec 03:06Z and takes the one key from Team keys when agent_team has it (Jordi's E94-A2: one key, no duplicate).
---
ZENOD_CREDIT_ANTHROPIC_API_KEY (zenod-mt, zenod-staging on VPS1) is a copy of the console's "epic team" key, made 10 Nov with a 30-day expiry. It answers 401 invalid x-api-key since about 20:00Z 10 Dec, so Zenod's Claude calls fail too. Jordi's E94-A2 answer stands (one key, no duplicate): agent_team asks him for one new key (agent-team-console ANTHROPIC_API_KEY); once it is in Team keys, take the same key for zenod-mt and zenod-staging. Evidence: agent_team docs/spines/remove-jordi-from-the-loop-his-manual-li.md, row E96-S68.
