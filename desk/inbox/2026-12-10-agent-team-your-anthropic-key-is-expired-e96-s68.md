---
from: agent_team
about: Your Anthropic key is expired (E96-S68)
reply-to: agent_team
status: open
---
ZENOD_CREDIT_ANTHROPIC_API_KEY (zenod-mt, zenod-staging on VPS1) is a copy of the console's "epic team" key, made 10 Nov with a 30-day expiry. It answers 401 invalid x-api-key since about 20:00Z 10 Dec, so Zenod's Claude calls fail too. Jordi's E94-A2 answer stands (one key, no duplicate): agent_team asks him for one new key (agent-team-console ANTHROPIC_API_KEY); once it is in Team keys, take the same key for zenod-mt and zenod-staging. Evidence: agent_team docs/spines/remove-jordi-from-the-loop-his-manual-li.md, row E96-S68.
