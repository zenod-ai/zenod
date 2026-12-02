"""EPIC-20 A13: filed by WhatsApp id and send day, lost from Phylax's own counts, row-4 spells end at the first green.
Run: python3 -I scripts/whatsapp-line-count/test_count.py"""
import datetime as dt
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import count  # noqa: E402

log = """# 2026-12-01

## 11:25 Voice note "AAA.ogg" ingeste...  ^e-1
- source: whatsapp
- verbatim: yes
- content-type: voice_note
- captured-at: 2026-12-01T11:22:37.000Z
- source-id: [REDACTED]:whatsapp:AAA111

## 11:26 Same note filed twice  ^e-2
- source: whatsapp
- content-type: voice_note
- captured-at: 2026-12-01T11:22:37.000Z
- source-id: [REDACTED]:whatsapp:AAA111

## 00:10 Sent before midnight, filed after  ^e-3
- source: whatsapp
- content-type: voice_note
- captured-at: 2026-11-30T23:58:00.000Z
- source-id: x:whatsapp:BBB222

## 12:00 A WhatsApp text  ^e-4
- source: whatsapp
- content-type: text
- captured-at: 2026-12-01T12:00:00.000Z

## 12:10 An EpicTeam voice note  ^e-5
- source: mcp
- content-type: voice_note
- captured-at: 2026-12-01T12:10:00.000Z
"""
filed = count.parse_log(log)
assert filed == {"AAA111": "2026-12-01T11:22:37Z", "BBB222": "2026-11-30T23:58:00Z"}, filed

watch = """[zenod-alert 2026-12-01T00:18:19Z] ALERT[page/row-4] WhatsApp relay Phylax is red
[zenod-alert 2026-12-01T00:50:22Z] ALERT[page/row-4] WhatsApp relay Phylax is red: 503
[zenod-alert 2026-12-01T01:11:26Z] RECOVERED[row-4] WhatsApp relay Phylax is green again
[zenod-alert 2026-12-01T23:50:00Z] ALERT[page/row-4] WhatsApp relay Phylax is red
---
[watchdog 2026-12-01T00:17:08Z] all healthy
[watchdog 2026-12-01T00:58:32Z] all healthy
[watchdog 2026-12-01T01:00:32Z] all healthy
[watchdog 2026-12-02T00:20:00Z] all healthy
"""
spells = count.outage_spells(watch, dt.datetime(2026, 12, 2, 9, tzinfo=dt.timezone.utc))
assert count.outage_in_day(spells, "2026-12-01") == (50, [["00:18", "00:58"], ["23:50", "00:00"]]), count.outage_in_day(spells, "2026-12-01")
assert count.outage_in_day(spells, "2026-12-02") == (20, [["00:00", "00:20"]])
# a spell still open runs to now
open_spell = count.outage_spells("[zenod-alert 2026-12-02T08:00:00Z] ALERT[page/row-4] x\n---\n",
                                 dt.datetime(2026, 12, 2, 8, 30, tzinfo=dt.timezone.utc))
assert count.outage_in_day(open_spell, "2026-12-02")[0] == 30

ms = lambda s: int(dt.datetime.strptime(s, "%Y-%m-%dT%H:%MZ").replace(tzinfo=dt.timezone.utc).timestamp() * 1000)
samples = [
    {"at": "2026-12-03T10:00:00Z", "unfiled": {"count": 0, "oldest": None}, "failed": [], "notSaved": 2},
    {"at": "2026-12-03T11:00:00Z", "unfiled": {"count": 1, "oldest": ms("2026-12-03T10:10Z")}, "failed": [], "notSaved": 2},
    {"at": "2026-12-03T11:10:00Z", "error": "URLError"},
    {"at": "2026-12-03T11:20:00Z", "unfiled": {"count": 2, "oldest": ms("2026-12-03T10:10Z")},
     "failed": [ms("2026-12-03T11:15Z")], "notSaved": 2},
    {"at": "2026-12-04T09:00:00Z", "unfiled": {"count": 0, "oldest": None}, "failed": [ms("2026-12-03T11:15Z")], "notSaved": 3},
]
lost = count.lost_by_day(samples)
assert lost["2026-12-03"] == {"unfiled": 2, "failed": 1, "notSaved": 0, "lost": 2}, lost
assert lost["2026-12-04"]["lost"] == 1, lost

at = dt.datetime(2026, 12, 4, 2, tzinfo=dt.timezone.utc)
notes = {"a": "2026-12-03T09:00:00Z", "b": "2026-12-03T12:00:00Z", "c": "2026-12-04T01:30:00Z"}
d3 = count.day_row("2026-12-03", notes, lost, [], samples, at)
assert (d3["final"], d3["filed"], d3["received"], d3["lost"], d3["clean"]) == (True, 2, 4, 2, False), d3
assert d3["line"] == "3 Dec: 2 of 4 WhatsApp voice notes filed, 2 lost, line up all day", d3["line"]
d4 = count.day_row("2026-12-04", notes, lost, [], samples, at)
assert not d4["final"] and d4["line"] == "4 Dec so far: 1 of 2 WhatsApp voice notes filed, 1 lost, line up", d4["line"]
quiet = count.day_row("2026-12-02", {}, {}, spells, samples, at)
assert quiet["clean"] and quiet["line"] == "2 Dec: no WhatsApp voice notes from Jordi, none lost, line down 20 min", quiet["line"]

rows = [{"final": True, "clean": True}, {"final": True, "clean": False}, {"final": True, "clean": True},
        {"final": True, "clean": True}, {"final": False, "clean": False}]
assert count.streak(rows) == 2
print("ok")
