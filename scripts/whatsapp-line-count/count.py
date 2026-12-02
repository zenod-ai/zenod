#!/usr/bin/env python3
"""EPIC-20 A13: one line a day proves Zenod's WhatsApp line holds (read-only, counts only).

    count.py            sample Phylax, recount every open day, rewrite the day lines and the page
    count.py --json     the day lines as JSON on stdout, nothing written

Key result "The Zenod WhatsApp line is available and working" (zenod-live, index 8). alpha9 Strategist 2 Dec: count
Jordi's WhatsApp voice notes sent against filed every day, plus receive-path outage minutes, until seven days in a
row with none lost.

Per UTC day it reads, and changes nothing:
- filed: Jordi's Log (read-only clone of obsidian-brain, origin/main): every entry with `source: whatsapp` and
  `content-type: voice_note`, counted once per WhatsApp message id, by its `captured-at` day (the minute he sent it).
- lost: what Phylax itself holds and did not file, from its public health JSON (counts and times only; agents cannot
  read Phylax's database, A12): `voiceUnfiled` (a voice message that reached the gateway, job or not, and is not
  filed 45 minutes later; the last 24 h), `voiceJobs.recent` (failed voice jobs, the last 7 days) and the cumulative
  `captureRetries.notSaved` / `gaveUp`. Sampled every 10 minutes into samples.jsonl, so a note that sat unfiled for
  45 minutes counts even when it lands later. Lost covers every sender on the line, so it is never lower than his.
- received = filed + lost.
- outage minutes: VPS1's watchdog (every 2 min) row-4 = Phylax health 200 "ok" with WhatsApp connected. A red spell
  runs from its `ALERT[page/row-4]` line in ~/.local/state/zenod-alert/alert.log to the first watchdog run after it
  that was all healthy or the `RECOVERED[row-4]` line, whichever comes first.

A day is final from 01:00Z the next day (a 23:59 note has had its 45 minutes); a final day is never recounted, so a
trimmed alert log or journal cannot change it. Clean day = final and none lost. The key result is green after seven
clean days in a row.

Writes: ~/zenod-eval/a13/days.jsonl (one JSON line per day), latest.json (the newest line and the streak, for the
daily message) and the page ~/zenod-evidence-pages/a13-whatsapp-line/index.html (tailnet,
http://vps3.taild81fbb.ts.net:9017/). No message text, no phone number, no tenant id.
"""
import datetime as dt
import html
import json
import os
import re
import subprocess
import sys
import urllib.request

UTC = dt.timezone.utc
HOME = os.path.expanduser("~")
STATE = os.environ.get("A13_STATE", f"{HOME}/zenod-eval/a13")
PAGE = os.environ.get("A13_PAGE", f"{HOME}/zenod-evidence-pages/a13-whatsapp-line/index.html")
VAULT = os.environ.get("A13_VAULT", "/var/lib/vps3-scratch/t3agent/github/obsidian-brain")
HEALTH = os.environ.get("A13_PHYLAX_HEALTH", "https://phylax.zenod.dev/api/health")
WATCHDOG_HOST = os.environ.get("A13_WATCHDOG_HOST", "hetzner_vps_1")
START = os.environ.get("A13_START", "2026-12-01")  # the first day counted (the Strategist's ask came 2 Dec)
FINAL_AFTER = dt.timedelta(hours=25)  # day D is final at D+1 01:00Z
STREAK_GOAL = 7
LOST_STATES = {"failed", "ring_outcome_unknown"}

REMOTE = r"""
since=$1
grep -E 'ALERT\[[a-z]+/row-4\]|RECOVERED\[row-4\]' ~/.local/state/zenod-alert/alert.log | cut -c1-80
echo ---
journalctl --user -u zenod-health-watchdog.service --since "$since" -o cat --no-pager 2>/dev/null \
  | grep -E '^\[watchdog [0-9TZ:-]+\] all healthy' | cut -c1-60
"""


def now() -> dt.datetime:
    return dt.datetime.now(UTC)


def iso(t: dt.datetime) -> str:
    return t.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_t(s: str) -> dt.datetime:
    return dt.datetime.strptime(s, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=UTC)


def day_start(day: str) -> dt.datetime:
    return dt.datetime.strptime(day, "%Y-%m-%d").replace(tzinfo=UTC)


def days_between(first: str, last: str) -> list[str]:
    out, d = [], day_start(first)
    while d <= day_start(last):
        out.append(d.strftime("%Y-%m-%d"))
        d += dt.timedelta(days=1)
    return out


# --- filed: Jordi's Log -------------------------------------------------------------------------------------------

def parse_log(text: str) -> dict:
    """WhatsApp message id -> captured-at, for each WhatsApp voice note entry in one Log file."""
    out = {}
    for block in re.split(r"\n(?=## )", text):
        if not re.search(r"^- source: whatsapp\s*$", block, re.M):
            continue
        if not re.search(r"^- content-type: voice_note\s*$", block, re.M):
            continue
        at = re.search(r"^- captured-at: (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)", block, re.M)
        sid = re.search(r"^- source-id: .*:whatsapp:([A-Za-z0-9]+)\s*$", block, re.M)
        if not at:
            continue
        key = sid.group(1) if sid else f"at:{at.group(1)}"
        out.setdefault(key, at.group(1) + "Z")
    return out


def read_filed(days: list[str]) -> dict:
    subprocess.run(["git", "-C", VAULT, "fetch", "-q", "origin", "main"], check=True, timeout=120)
    names = set()
    for d in days:  # a note sent late on D can be filed in D+1's Log
        for k in (-1, 0, 1, 2):
            names.add((day_start(d) + dt.timedelta(days=k)).strftime("%Y-%m-%d"))
    notes = {}
    for name in sorted(names):
        r = subprocess.run(["git", "-C", VAULT, "show", f"origin/main:Log/{name}.md"], capture_output=True, text=True)
        if r.returncode == 0:
            for k, v in parse_log(r.stdout).items():
                notes.setdefault(k, v)
    return notes


# --- lost: Phylax health samples ----------------------------------------------------------------------------------

def sample_health(at: dt.datetime) -> dict:
    """Counts and times only from Phylax's public health JSON."""
    s = {"at": iso(at)}
    try:
        req = urllib.request.Request(HEALTH, headers={"user-agent": "zenod-a13-line-count"})
        with urllib.request.urlopen(req, timeout=20) as r:
            h = json.loads(r.read().decode())
    except Exception as e:  # an unreachable health page is the watchdog's outage, not a lost note
        s["error"] = type(e).__name__
        return s
    u = h.get("voiceUnfiled") or {}
    s["unfiled"] = {"count": int(u.get("count") or 0), "oldest": u.get("oldestReceivedAt")}
    s["failed"] = sorted({int(j["updatedAt"]) for j in (h.get("voiceJobs") or {}).get("recent", [])
                          if j.get("state") in LOST_STATES and j.get("updatedAt")})
    c = h.get("captureRetries") or {}
    s["notSaved"] = int(c.get("notSaved") or 0) + int(c.get("gaveUp") or 0)
    s["receive"] = (((h.get("channels") or {}).get("whatsapp") or {}).get("receivePath") or {}).get("status")
    return s


def ms_day(ms) -> str:
    return dt.datetime.fromtimestamp(int(ms) / 1000, UTC).strftime("%Y-%m-%d")


def lost_by_day(samples: list) -> dict:
    """day -> {"unfiled", "failed", "notSaved", "lost"}: lower bounds of the notes the gateway did not file."""
    out: dict = {}

    def slot(d):
        return out.setdefault(d, {"unfiled": 0, "failed": set(), "notSaved": 0})

    good = [s for s in samples if "error" not in s]
    for s in good:
        u = s.get("unfiled") or {}
        if u.get("count") and u.get("oldest"):
            d = slot(ms_day(u["oldest"]))
            d["unfiled"] = max(d["unfiled"], int(u["count"]))
        for ms in s.get("failed") or []:
            slot(ms_day(ms))["failed"].add(ms)
    prev = None
    for s in good:  # a rise of the cumulative not-saved count lands on the day it was seen
        if prev is not None and s["notSaved"] > prev:
            slot(s["at"][:10])["notSaved"] += s["notSaved"] - prev
        prev = s["notSaved"]
    for d in out.values():
        d["failed"] = len(d["failed"])
        d["lost"] = max(d["unfiled"], d["failed"], d["notSaved"])
    return out


# --- outage: VPS1 watchdog row-4 ----------------------------------------------------------------------------------

def read_watchdog(since: str) -> str:
    r = subprocess.run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", WATCHDOG_HOST, "bash", "-s", "--",
                        since], input=REMOTE, capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise SystemExit(f"watchdog read failed (exit {r.returncode})")
    return r.stdout


def outage_spells(text: str, until: dt.datetime) -> list:
    """[(start, end)] of row-4 red, from the alert log lines and the all-healthy run times."""
    alerts, healthy = text.split("\n---\n", 1) if "\n---\n" in text else (text, "")
    events = []
    for line in alerts.splitlines():
        m = re.match(r"\[zenod-alert (\S+Z)\] (ALERT|RECOVERED)", line)
        if m:
            events.append((parse_t(m.group(1)), "red" if m.group(2) == "ALERT" else "green"))
    for line in healthy.splitlines():
        m = re.match(r"\[watchdog (\S+Z)\] all healthy", line)
        if m:
            events.append((parse_t(m.group(1)), "green"))
    events.sort(key=lambda e: (e[0], e[1] == "red"))
    spells, start = [], None
    for t, kind in events:
        if kind == "red" and start is None:
            start = t
        elif kind == "green" and start is not None and t > start:
            spells.append((start, t))
            start = None
    if start is not None:
        spells.append((start, until))
    return spells


def outage_in_day(spells: list, day: str) -> tuple[int, list]:
    a, b = day_start(day), day_start(day) + dt.timedelta(days=1)
    secs, parts = 0, []
    for s, e in spells:
        lo, hi = max(s, a), min(e, b)
        if hi > lo:
            secs += (hi - lo).total_seconds()
            parts.append([lo.strftime("%H:%M"), hi.strftime("%H:%M")])
    return round(secs / 60), parts


# --- the day lines ------------------------------------------------------------------------------------------------

def short_day(day: str) -> str:
    d = day_start(day)
    return f"{d.day} {d.strftime('%b')}"


def sentence(row: dict) -> str:
    n, f, lost = row["received"], row["filed"], row["lost"]
    head = f"{short_day(row['day'])}{'' if row['final'] else ' so far'}: "
    if n == 0:
        head += "no WhatsApp voice notes from Jordi"
    else:
        head += f"{f} of {n} WhatsApp voice note{'s' if n != 1 else ''} filed"
    head += ", none lost" if not lost else f", {lost} lost"
    head += f", line down {row['outageMin']} min" if row["outageMin"] else ", line up all day" if row["final"] else ", line up"
    return head


def day_row(day: str, filed: dict, lost: dict, spells: list, samples: list, at: dt.datetime) -> dict:
    f = sum(1 for v in filed.values() if v[:10] == day)
    l = lost.get(day, {"unfiled": 0, "failed": 0, "notSaved": 0, "lost": 0})
    mins, parts = outage_in_day(spells, day)
    first = min((s["at"] for s in samples if "error" not in s), default=None)
    # voiceUnfiled looks back 24 h, so the first sample also covers the day before it
    gateway_from = iso(parse_t(first) - dt.timedelta(hours=24)) if first else None
    row = {"day": day, "final": at >= day_start(day) + FINAL_AFTER, "received": f + l["lost"], "filed": f,
           "lost": l["lost"], "lostWhy": {k: l[k] for k in ("unfiled", "failed", "notSaved") if l[k]},
           "outageMin": mins, "outages": parts, "gatewayFrom": gateway_from, "at": iso(at)}
    row["clean"] = row["final"] and not row["lost"]
    row["line"] = sentence(row)
    return row


def streak(rows: list) -> int:
    n = 0
    for r in reversed([r for r in rows if r["final"]]):
        if not r["clean"]:
            break
        n += 1
    return n


def load_jsonl(path: str) -> list:
    if not os.path.exists(path):
        return []
    return [json.loads(x) for x in open(path) if x.strip()]


def write_atomic(path: str, text: str) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path + ".tmp", "w") as f:
        f.write(text)
    os.replace(path + ".tmp", path)


def compute(at: dt.datetime, samples: list, kept: list) -> list:
    frozen = {r["day"]: r for r in kept if r.get("final")}
    days = days_between(START, at.strftime("%Y-%m-%d"))
    open_days = [d for d in days if d not in frozen]
    rows = []
    if open_days:
        filed = read_filed(open_days)
        spells = outage_spells(read_watchdog(open_days[0] + " 00:00:00 UTC"), at)
        lost = lost_by_day(samples)
    for d in days:
        rows.append(frozen[d] if d in frozen else day_row(d, filed, lost, spells, samples, at))
    s = 0
    for r in rows:  # the streak as it stood after each final day
        if r["final"]:
            s = s + 1 if r["clean"] else 0
            r["streak"] = s
    return rows


# --- the page -----------------------------------------------------------------------------------------------------

def render(rows: list, at: dt.datetime) -> str:
    e = html.escape
    finals = [r for r in rows if r["final"]]
    st = streak(rows)
    green = st >= STREAK_GOAL
    today = rows[-1]
    punch = (f"{st} clean day{'s' if st != 1 else ''} in a row of the {STREAK_GOAL} that turn the key result green"
             + (": green." if green else ".") + f" Newest: {finals[-1]['line'] if finals else today['line']}.")
    dots = "".join(
        f"<li class='{'ok' if r['clean'] else 'bad' if r['final'] else 'open'}' title='{e(r['line'])}'>"
        f"<b>{e(short_day(r['day']))}</b>{r['filed']}/{r['received']}"
        f"<small>{'down ' + str(r['outageMin']) + ' min' if r['outageMin'] else 'up'}</small></li>"
        for r in rows[-14:])
    table = "".join(
        f"<tr id='d-{r['day']}'><td>{e(short_day(r['day']))}{'' if r['final'] else ' so far'}</td>"
        f"<td class=n>{r['received']}</td><td class=n>{r['filed']}</td>"
        f"<td class='n {'bad' if r['lost'] else ''}'>{r['lost']}</td>"
        f"<td class=n>{r['outageMin']}{' (' + ', '.join(a + '-' + b for a, b in r['outages']) + ' UTC)' if r['outages'] else ''}</td>"
        f"<td>{'clean' if r['clean'] else 'lost' if r['lost'] else 'counting'}</td></tr>"
        for r in reversed(rows))
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Zenod's WhatsApp line, day by day</title><link rel="stylesheet" href="/_shell/shell.css">
<style>
.a13-days{{display:flex;flex-wrap:wrap;gap:8px;list-style:none;padding:0;margin:0}}
.a13-days li{{border:1px solid currentColor;padding:8px 10px;min-width:74px;font-variant-numeric:tabular-nums}}
.a13-days li b{{display:block;font-weight:600}} .a13-days small{{display:block;opacity:.7}}
.a13-days li.ok{{color:#1f5b3f}} .a13-days li.bad{{color:#9a3b1e}} .a13-days li.open{{opacity:.6}}
.a13-t{{border-collapse:collapse;width:100%}} .a13-t td,.a13-t th{{border-bottom:1px solid #d8d0bf;padding:6px 8px;text-align:left}}
.a13-t .n{{text-align:right;font-variant-numeric:tabular-nums}} .a13-t .bad{{color:#9a3b1e;font-weight:600}}
</style></head>
<body data-page-shell>
<main class="ps-page">
<header class="ps-head"><p class="ps-kicker">A13 · {e(at.strftime('%Y-%m-%d %H:%M'))} UTC</p><h1>Zenod's WhatsApp line, day by day</h1></header>
<p class="ps-punch" id="answer">{e(punch)}</p>
<figure class="ps-diagram" id="days"><ol class="a13-days" data-shape="line">{dots}</ol>
<figcaption>Each day: voice notes filed in your Log of those Zenod received, and how long the line was down. Green is a finished day with none lost.</figcaption></figure>
<div class="ps-body">
<h2 id="day-lines">Day by day</h2>
<table class="a13-t"><tr><th>Day</th><th class=n>received</th><th class=n>filed</th><th class=n>lost</th><th class=n>line down, min</th><th></th></tr>{table}</table>
<h2 id="how">How it is counted</h2>
<p>Filed: your voice notes sent on WhatsApp that are in your Log, once per WhatsApp message, by the minute you sent them.
Lost: notes that reached Zenod's WhatsApp gateway and were not filed 45 minutes later, or whose job failed, counted from
the gateway's own health check every 10 minutes. Received is filed plus lost. Line down: minutes the server watchdog,
checking every 2 minutes, saw Zenod's WhatsApp not connected. A day is final at 01:00 UTC the next day.</p>
<p>Not seen: a note that never leaves your phone. Read only, counts only: no message text and no phone number is kept.</p>
</div>
<p class="ps-foot">A13 keeps this page · counted every 10 minutes · <a href="days.jsonl">days.jsonl</a></p>
</main>
</body></html>
"""


def main(argv: list[str]) -> int:
    at = now()
    samples_path = os.path.join(STATE, "samples.jsonl")
    days_path = os.path.join(STATE, "days.jsonl")
    samples = load_jsonl(samples_path)
    if "--json" not in argv:
        s = sample_health(at)
        samples.append(s)
        os.makedirs(STATE, exist_ok=True)
        with open(samples_path, "a") as f:
            f.write(json.dumps(s) + "\n")
    rows = compute(at, samples, load_jsonl(days_path))
    if "--json" in argv:
        print(json.dumps(rows, indent=1))
        return 0
    text = "".join(json.dumps(r) + "\n" for r in rows)
    write_atomic(days_path, text)
    finals = [r for r in rows if r["final"]]
    latest = {"at": iso(at), "streak": streak(rows), "goal": STREAK_GOAL, "green": streak(rows) >= STREAK_GOAL,
              "line": (finals[-1] if finals else rows[-1])["line"], "today": rows[-1]["line"],
              "page": "http://vps3.taild81fbb.ts.net:9017/"}
    write_atomic(os.path.join(STATE, "latest.json"), json.dumps(latest, indent=1) + "\n")
    write_atomic(PAGE, render(rows, at))
    write_atomic(os.path.join(os.path.dirname(PAGE), "days.jsonl"), text)
    write_atomic(os.path.join(os.path.dirname(PAGE), "latest.json"), json.dumps(latest, indent=1) + "\n")
    print(f"{latest['at']} streak {latest['streak']}/{STREAK_GOAL} | {latest['line']} | {latest['today']}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
