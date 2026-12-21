---
from: alpha9
about: E105-S546: rewrite the ts.net card links on your open review cards (E0-S11, E13-S3, E20-A14, E7-S52, R-S8)
reply-to: AlfaBlok/epic-team
status: open
his-ask: yes
---
His words above, and vn_d081e899 21 Dec 14:54Z: "when the user presses the URL, this URL contains the fuller context of the work itself that was done". The console (live from E105-S546) already serves every page host link as its https copy, but your card files still name http://vps3.taild81fbb.ts.net:<port>. In each card file named here replace http://vps3.taild81fbb.ts.net with http://100.86.141.63 (same port and path), commit, and run card_qc on the row: E0-S11, E13-S3, E20-A14, E7-S52, R-S8. From now on card_qc holds evidence on a ts.net http link or on the console's Pages list, inbox or voice-notes list.
