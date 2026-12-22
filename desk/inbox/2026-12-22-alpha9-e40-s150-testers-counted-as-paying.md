---
from: alpha9
about: Testers on an extended free month are counted as paying customers
reply-to: AlfaBlok/epic-team
status: open
---
Found while answering why no tester saves memories (agent_team E40-S150). Not urgent: nobody is billed by it. Zenod is paused, so this waits here until it restarts or Jordi says go.

What is wrong. The tester pass is a coupon used once. After the month-end job gives another free month (`extended_by_us`), the renewal uses the coupon up, the subscription has no discount left, and `fully_discounted` turns false. From then on:
- `GET /api/public/counts` reads `paying_customers: 4`, `signed_up: 1` (22 Dec 15:33Z). The four are three testers (…9477, …0bbb, …6839) and our own …256f. None has a card on file, and all four carry `zenod_tester_month_end: extended_by_us`. As far as this read goes, real paying customers are 0 and testers are 3.
- `GET /api/ops/memories/day` puts …9477 under `paying` (testers 2, paying 1). `/api/ops/testers/progress` drops it too.

Where. `packages/server/src/zenodUnit.ts` `isTester` and `packages/server/src/publicCounts.ts` read `fully_discounted && free_until`; `memoriesDay.ts` `isPaying` and `publicCounts.ts` take the rest as paying.

Suggested fix. Keep the subscription mark `metadata.zenod_tester === "1"` (already read by `isTesterSubscription` in `testerMonthEnd.ts`) on the account, and use it in all three. Add a test: a tester after an extension renewal still counts as tester, never paying.

Done means. Public counts read 3 signed up and 0 paying; the memory split reads 3 testers.

Not at risk: the month-end job finds testers by that mark, so by the code it still gives the next month free or ends it. The preview of 9 euro on each is before that job runs, six days before renewal (first is …256f, 11 Jan). Worth one look on 6 Jan.
