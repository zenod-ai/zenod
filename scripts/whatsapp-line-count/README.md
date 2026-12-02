# whatsapp-line-count (EPIC-20 A13)

One line a day proves Zenod's WhatsApp line holds: Jordi's WhatsApp voice notes received against filed in his Log,
and the minutes the receive path was down. Key result "The Zenod WhatsApp line is available and working" turns green
after seven final days in a row with none lost. How each number is read: the docstring of `count.py`.

- Runs on vps3 as the user timer `zenod-whatsapp-line-count.timer` (every 10 minutes, from `origin/main`).
- Writes `~/zenod-eval/a13/days.jsonl` (one JSON line per UTC day), `latest.json` (the newest final line, today so
  far and the streak, for the daily message) and the page http://vps3.taild81fbb.ts.net:9017/ (page hub).
- Install: `cp zenod-whatsapp-line-count.{service,timer} ~/.config/systemd/user/ && systemctl --user daemon-reload &&
  systemctl --user enable --now zenod-whatsapp-line-count.timer`.
- Test: `python3 -I scripts/whatsapp-line-count/test_count.py`.
