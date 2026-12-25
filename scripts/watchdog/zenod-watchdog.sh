#!/usr/bin/env bash
# zenod-watchdog — Zenod's host-level self-outage reporter (Epic-1 C-24/C-25, repointed in EPIC-6 S5).
#
# The system must report its OWN outages. This watchdog lives OUTSIDE the stack it watches — a systemd timer on
# VPS1, NOT a container — so it survives the exact failure that took the box dark on 2026-07-04 (disk full →
# dockerd down → every container unreachable). Since S5 it runs as a user timer of the account that owns the HQ
# alert queue (zenod-health-watchdog.timer), so it needs no root: only the narrow read-only sudo rules for swarm tasks.
#
# Every 2 minutes it checks today's components, under the same keys as the live page's rows (health.zenod.dev):
#   • row-1   zenod.dev answers 200 with a Zenod title                               → page
#   • row-2   cloud.zenod.dev/api/health answers 200 "ok"                             → page
#   • row-4   phylax.zenod.dev/api/health answers 200 "ok", WhatsApp connected        → page
#   • row-11  cloudflared-vps1-sites.service is active (the ingress tunnel)           → page
#   • row-12  root disk below 90% (warn from 80% under disk-warn-root)                → page / warn
#   • docker-dead  the Docker daemon is down: the whole stack is dark                 → page
#   • crashloop-<svc>  ≥ RESTART_MAX failed tasks of the zenod-mt or phylax service in RESTART_WINDOW → page
#   • extra URLs (ZENOD_WATCHDOG_EXTRA_URLS="key=url ...") answer 200 (used for the S5 proof)  → page
#   • a blip does not page (EPIC-24 M24): row-1 and row-2 alert on the second red run, not the first (zenod-alert.sh)
#   • public-outage  row-1 or row-2 red also writes ONE desk note a day in Zenod's own desk/inbox (EPIC-24 M21) → wake
#   • sustained      row-4 (Phylax WhatsApp) red for 5 minutes or more joins that desk note (EPIC-20 A5)      → wake
#   • wa-receive-15m row-4 red 15 minutes or more: ONE alert per outage (EPIC-20 A12, agent_team E6-S304)       → page
#                    (WhatsApp cannot carry it: Zenod's line is the one that is down, and the console sends through it)
#                    E20-A14: the same 15 min also mails Jordi himself, once per outage, and once more when it is back
#                    (14 Dec: the alert reached only a desk inbox for 7 h while his voice note sat unreceived)
#   • voice-unfiled  a voice note reached Phylax, is not filed after 45 min and Phylax could not tell the sender
#                    (health voiceUnfiled count > told) for 60 min: one alert per note time (EPIC-20 A12)      → page
#
# Alerts go through scripts/watchdog/zenod-alert.sh (the HQ queue, dedupe, 30-min re-alert, one RECOVERED message).
# A row key is shared with the live page, so one outage seen by both alerts once.
#
# Pure evaluation logic (thresholds, crash-loop rule, dedupe) is exercised by
# scripts/watchdog/watchdog-logic.test.sh so the decision rules are tested, not just live.
set -uo pipefail

CONFIG="${ZENOD_WATCHDOG_ENV:-$HOME/.config/zenod-watchdog.env}"
# shellcheck disable=SC1090
[ -f "$CONFIG" ] && . "$CONFIG"

# --- config (env-overridable; safe defaults) -------------------------------------------
SITE_URL="${ZENOD_WATCHDOG_SITE_URL:-https://zenod.dev/}"
CLOUD_URL="${ZENOD_WATCHDOG_CLOUD_URL:-https://cloud.zenod.dev/api/health}"
PHYLAX_URL="${ZENOD_WATCHDOG_PHYLAX_URL:-https://phylax.zenod.dev/api/health}"
EXTRA_URLS="${ZENOD_WATCHDOG_EXTRA_URLS:-}"
INGRESS_UNIT="${ZENOD_WATCHDOG_INGRESS_UNIT:-cloudflared-vps1-sites.service}"
WATCH_SERVICES="${ZENOD_WATCHDOG_SERVICES:-zenod-mt-fxpzoo=cloud app-index-back-end-panel-6zm3qg=phylax}"
DISK_PATH="${ZENOD_WATCHDOG_DISK_PATH:-/}"
DISK_WARN="${ZENOD_WATCHDOG_DISK_WARN:-80}"
DISK_PAGE="${ZENOD_WATCHDOG_DISK_PAGE:-90}"
RESTART_MAX="${ZENOD_WATCHDOG_RESTART_MAX:-3}"         # crash-loop: at least this many failed tasks ...
RESTART_WINDOW="${ZENOD_WATCHDOG_RESTART_WINDOW:-900}" # ... within this many seconds
export ZENOD_ALERT_SOURCE="${ZENOD_ALERT_SOURCE:-zenod watchdog}"
# public-outage desk note (EPIC-24 M21): which keys are public pages, where the note goes
OUTAGE_KEYS="${ZENOD_WATCHDOG_OUTAGE_KEYS:-row-1 row-2}"
# EPIC-20 A5: "KEY=SECONDS" rows that join the desk note once red that long (19 Nov: Phylax WhatsApp sat in "error"
# for three hours and only the HQ queue, which wakes nobody, heard of it). A blip shorter than that stays HQ-only.
SUSTAINED_KEYS="${ZENOD_WATCHDOG_SUSTAINED_KEYS:-row-4=300}"
OUTAGE_DESK_ON="${ZENOD_WATCHDOG_OUTAGE_DESK:-1}"
OUTAGE_REPO_URL="${ZENOD_WATCHDOG_OUTAGE_REPO_URL:-https://github.com/zenod-ai/zenod.git}"
OUTAGE_CLONE="${ZENOD_WATCHDOG_OUTAGE_CLONE:-$HOME/.local/share/zenod-watchdog/desk-clone}"
DESK_NOTE="${ZENOD_WATCHDOG_DESK_NOTE:-$HOME/github/agent_team/scripts/desk_note.py}"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
ZENOD_ALERT_LIB_ONLY=1 . "$HERE/zenod-alert.sh"

log() { echo "[watchdog $(date -u +%FT%TZ)] $*"; }

# --- pure decision helpers (unit-tested) -----------------------------------------------
# disk_level PERCENT WARN PAGE -> "ok" | "warn" | "page"
disk_level() {
  local pct="$1" warn="$2" page="$3"
  if [ "$pct" -ge "$page" ]; then echo page
  elif [ "$pct" -ge "$warn" ]; then echo warn
  else echo ok; fi
}
# crashloop FAILED_TASKS_IN_WINDOW MAX -> "yes" | "no"
crashloop() {
  [ "$1" -ge "$2" ] && echo yes || echo no
}
# failed_tasks NOW WINDOW < "exit|state|timestamp" lines -> count of failed tasks that ended inside the window
# (a swarm task that crashed: state failed/rejected or a non-zero exit; a normal roll is "shutdown" with exit 0)
failed_tasks() {
  python3 -c '
import datetime as dt, re, sys
now, win = int(sys.argv[1]), int(sys.argv[2]); n = 0
for line in sys.stdin:
    p = line.strip().split("|")
    if len(p) < 3:
        continue
    code, state, ts = p[0], p[1], p[2]
    m = re.match(r"(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)", ts)
    if not m:
        continue
    t = dt.datetime.strptime(m.group(1), "%Y-%m-%d %H:%M:%S").replace(tzinfo=dt.timezone.utc).timestamp()
    if now - t <= win and (state in ("failed", "rejected") or code not in ("", "0")):
        n += 1
print(n)' "$1" "$2"
}
# health_verdict KIND HTTP_CODE BODY -> "ok" | reason   (KIND: site | health | phylax | plain)
health_verdict() {
  python3 -c '
import json, re, sys
kind, code, body = sys.argv[1], sys.argv[2], sys.stdin.read()
if code != "200":
    print("answered " + code + " (expected 200)"); sys.exit()
if kind == "site":
    m = re.search(r"<title>(.*?)</title>", body, re.S)
    print("ok" if m and "Zenod" in m.group(1) else "answered 200 without a Zenod title"); sys.exit()
if kind == "plain":
    print("ok"); sys.exit()
try:
    j = json.loads(body)
except ValueError:
    print("answered 200 but not health JSON"); sys.exit()
if j.get("status") != "ok":
    print("reports status " + str(j.get("status"))[:20]); sys.exit()
if kind == "phylax":
    wa = ((j.get("channels") or {}).get("whatsapp") or {}).get("state")
    if wa != "connected":
        print("WhatsApp " + str(wa)[:20] + ", not connected"); sys.exit()
print("ok")' "$1" "$2"
}

# sustained_red SINCE NOW MIN -> "yes" when a row red since epoch SINCE has been red at least MIN seconds at NOW
sustained_red() {
  [ $(( $2 - $1 )) -ge "$3" ] && echo yes || echo no
}

# outage_delta PREV CUR HHMM -> the desk-note items to write, or nothing when the red set did not change.
# PREV/CUR: "KEY<TAB>text" lines (red last time / now). Output: every CUR line, plus each PREV key no longer red as
# "KEY<TAB>text, green again at HHMM".
outage_delta() {
  python3 -c '
import sys
def rows(s):
    return dict(l.split("\t", 1) for l in s.splitlines() if "\t" in l)
prev, cur, hhmm = rows(sys.argv[1]), rows(sys.argv[2]), sys.argv[3]
if prev == cur:
    sys.exit()
for k, t in cur.items():
    print(k + "\t" + t)
for k, t in prev.items():
    if k not in cur:
        print(k + "\t" + t + ", green again at " + hhmm)' "$1" "$2" "$3"
}

# outage_desk: a public page that goes red also lands as ONE note in Zenod's own desk inbox (EPIC-24 M21). The HQ
# alert above reaches a thread nobody is woken by (19 Nov: zenod.dev 502 was queued at 06:12:04Z, sent 06:12:39Z,
# among ~40 other alerts that hour, and zenod-social still told us first at 07:06Z); a desk note is in the Zenod
# Delivery Manager's next wake. One note a day (desk_note.py daily, key public-outage), written only when the set of
# red pages changes; a page that recovers stays in the note as "green again at HH:MMZ" so a short blip is still read.
# It writes from its own sparse clone, never a shared checkout. ZENOD_WATCHDOG_OUTAGE_DESK=0 turns it off.
outage_desk() {
  [ "$OUTAGE_DESK_ON" = 1 ] || return 0
  local marker="$ZA_STATE/outage-desk.red" prev="" items out rc
  [ -f "$marker" ] && prev="$(cat "$marker")"
  items="$(outage_delta "$prev" "$OUTAGE_NOW" "$(date -u +%H:%MZ)")"
  [ -n "$items" ] || return 0
  [ -f "$DESK_NOTE" ] || { log "outage desk: no $DESK_NOTE"; return 0; }
  if [ ! -d "$OUTAGE_CLONE/.git" ]; then
    rm -rf "$OUTAGE_CLONE"
    if ! { timeout 60 git clone -q --depth 20 --filter=blob:none --sparse "$OUTAGE_REPO_URL" "$OUTAGE_CLONE" &&
           git -C "$OUTAGE_CLONE" sparse-checkout set desk &&
           git -C "$OUTAGE_CLONE" config user.name "zenod-watchdog" &&
           git -C "$OUTAGE_CLONE" config user.email "console@agent-team.local"; } >/dev/null 2>&1; then
      log "outage desk: could not clone $OUTAGE_REPO_URL (retry next run)"; rm -rf "$OUTAGE_CLONE"; return 0
    fi
  fi
  local args=() line
  while IFS= read -r line; do [ -n "$line" ] && args+=(--item "$line"); done <<< "$items"
  out="$(timeout 40 python3 "$DESK_NOTE" daily --to "$OUTAGE_CLONE" --from zenod-watchdog --reply-to zenod-ai/zenod \
    --key public-outage --about "OUTAGE: a Zenod public page or WhatsApp failed today ({open} lines), seen by the VPS1 watchdog" \
    --intro "The VPS1 watchdog (scripts/watchdog) saw zenod.dev or cloud.zenod.dev fail (every post links there), or Phylax's WhatsApp stay down 5 minutes or more (testers and Jordi reach Zenod there; since EPIC-20 A5 it should reconnect by itself, so a WhatsApp line means it did not, unless health shows receivePath terminal with operatorActionRequired: then WhatsApp logged Zenod out (E15-S50), it will NOT come back by itself and Jordi must pair the number again on phylax.zenod.dev/admin after signing in at cloud.zenod.dev/auth/github/start; otherwise read phylax.zenod.dev/api/health channels.whatsapp.receivePath and the [whatsapp][health] log lines, then restart Phylax on the same image per docs/DEPLOYMENTS.md, never resetting the session). Now: find why (sudo docker inspect --type task on zenod-mt-fxpzoo, sar -d for the data volume sdb, /var/log/vps-forensics), log the cause on EPIC-24 and tell zenod-social if it lasts. Each line says when it went red and, once it answers 200 again, when it went green." \
    "${args[@]}" 2>&1)"; rc=$?
  log "outage desk: rc=$rc ${out//$'\n'/ }"
  [ "$rc" -eq 0 ] || return 0   # marker unchanged: retried on the next run
  if [ -n "$OUTAGE_NOW" ]; then printf '%s' "$OUTAGE_NOW" > "$marker"; else rm -f "$marker"; fi
}

# EPIC-20 A12: wa_receive_due NOW SINCE SENT -> "yes" when row-4 has been red since SINCE for 15 min or more
# (WA_RECEIVE_SECS) and this outage (keyed by SINCE) was not alerted yet (SENT holds the SINCE last alerted).
WA_RECEIVE_SECS="${ZENOD_WATCHDOG_WA_RECEIVE_SECS:-900}"
wa_receive_due() {
  [ -n "$2" ] || { echo no; return; }
  [ $(( $1 - $2 )) -ge "$WA_RECEIVE_SECS" ] && [ "$3" != "$2" ] && echo yes || echo no
}

# E20-A14 (Jordi 14 Dec, vn_9c918815: "I just sent a voice note to Zenot, and it doesn't even show, uh, received"): the
# 15-min WhatsApp outage reaches him directly by email, since WhatsApp is what is down and the HQ queue lands in a
# thread and a desk inbox nobody reads at 04:00. Sent through agent_team's scripts/cf_mail.py (the team's logged
# Cloudflare sender, dm@epicteam.app to jordi@alpha9.io, skill team-email; replies land on row E20-A14). One mail when
# the outage passes 15 min, one when it is receiving again; a failed send is retried on the next run (2 min).
# ZENOD_WATCHDOG_JORDI_MAIL=0 turns it off; ZENOD_WATCHDOG_MAIL_TEST=1 marks both mails TEST (the proof drop).
JORDI_MAIL_ON="${ZENOD_WATCHDOG_JORDI_MAIL:-1}"
CF_MAIL="${ZENOD_WATCHDOG_CF_MAIL:-$HOME/github/agent_team/scripts/cf_mail.py}"
MAIL_TEST="${ZENOD_WATCHDOG_MAIL_TEST:-}"
# E15-S50 (25 Dec: WhatsApp logged Zenod out at 06:52Z and the mail still said "keeps reconnecting by itself"):
# wa_terminal_kind < phylax health JSON -> "logged_out" | "terminal" when channels.whatsapp.receivePath is terminal and
# needs an operator, else nothing. Such a line never comes back by itself.
wa_terminal_kind() {
  python3 -c '
import json, sys
try:
    rp = (((json.loads(sys.stdin.read()).get("channels") or {}).get("whatsapp") or {}).get("receivePath")) or {}
except ValueError:
    sys.exit()
if rp.get("status") == "terminal" and rp.get("operatorActionRequired"):
    print("logged_out" if rp.get("terminalKind") == "logged_out" or "logged out" in str(rp.get("reason") or "").lower() else "terminal")'
}
WA_PAIR_TEXT="Pair it again at https://phylax.zenod.dev/admin (open https://cloud.zenod.dev/auth/github/start first and sign in with GitHub as alfablok, then press Pair number and scan the code with the phone: WhatsApp, Settings, Linked devices, Link a device)."
# wa_down_mail SINCE_HHMM MINUTES [KIND] -> "subject<TAB>body" (pure, unit-tested); KIND from wa_terminal_kind
wa_down_mail() {
  if [ -n "${3:-}" ]; then
    printf '%s\t%s' "[E20-A14] Zenod's WhatsApp was logged out and needs pairing (down since $1 UTC)" \
      "WhatsApp logged Zenod's number out, and Zenod's WhatsApp line has not been receiving for $2 minutes, since $1 UTC. It will NOT come back by itself: someone must pair the number again. $WA_PAIR_TEXT You get one more mail the moment it is receiving again. Live status: https://phylax.zenod.dev/api/health . Reply to this mail and your answer lands on this ticket."
    return
  fi
  printf '%s\t%s' "[E20-A14] Zenod's WhatsApp is down since $1 UTC" \
    "Zenod's WhatsApp line has not been receiving for $2 minutes, since $1 UTC. Anything you send it now waits on WhatsApp's side; Zenod keeps reconnecting by itself and you get one more mail the moment it is back. Live status: https://phylax.zenod.dev/api/health . Reply to this mail and your answer lands on this ticket."
}
# wa_back_mail SINCE_HHMM BACK_HHMM -> "subject<TAB>body" (pure, unit-tested)
wa_back_mail() {
  printf '%s\t%s' "[E20-A14] Zenod's WhatsApp is back (down $1 to $2 UTC)" \
    "Zenod's WhatsApp line is receiving again since $2 UTC (it was down from $1 UTC). Messages you sent while it was down normally arrive now; if a voice note from that time gets no reply in a few minutes, send it again. Reply to this mail and your answer lands on this ticket."
}
jordi_mail() { # jordi_mail "subject<TAB>body" -> 0 when sent
  [ "$JORDI_MAIL_ON" = 1 ] || return 1
  [ -f "$CF_MAIL" ] || { log "jordi mail: no $CF_MAIL"; return 1; }
  local subj="${1%%$'\t'*}" text="${1#*$'\t'}" out rc
  if [ -n "$MAIL_TEST" ]; then subj="[E20-A14] TEST: ${subj#\[E20-A14\] }"; text="TEST (a proof drop of row E20-A14, nothing is down). $text"; fi
  out="$(timeout 150 python3 "$CF_MAIL" send --from dm@epicteam.app --name "Zenod watchdog" --reply-to dm@epicteam.app \
    --subject "$subj" --text "$text" 2>&1)"; rc=$?
  log "jordi mail: rc=$rc subject=$subj ${out//$'\n'/ }"
  return $rc
}

# EPIC-20 A12: unfiled_verdict NOW_S MIN_S < phylax health JSON -> "<oldest epoch s>" when Phylax holds a voice note
# not filed after 45 min that it could not tell the sender about (count > told) and the oldest is MIN_S old or more.
unfiled_verdict() {
  python3 -c '
import json, sys
now, need = int(sys.argv[1]), int(sys.argv[2])
try:
    u = json.loads(sys.stdin.read()).get("voiceUnfiled") or {}
except ValueError:
    sys.exit()
count, told, oldest = int(u.get("count") or 0), int(u.get("told") or 0), u.get("oldestReceivedAt")
if count > told and oldest and now - int(oldest) // 1000 >= need:
    print(int(oldest) // 1000)' "$1" "$2"
}

# --- checks -----------------------------------------------------------------------------
# Sourced with ZENOD_WATCHDOG_LIB_ONLY=1 (the unit test) → expose the pure helpers above
# without running any live check.
if [ "${ZENOD_WATCHDOG_LIB_ONLY:-}" = "1" ]; then return 0 2>/dev/null || exit 0; fi

NOW="$(date +%s)"
problems=0
page() { problems=$((problems+1)); za_alert "$1" page "$2"; }

# fetch URL -> sets CODE and BODY (one retry after 5 s, so a single dropped request does not page)
fetch() {
  local tmp; tmp="$(mktemp)"
  for _ in 1 2; do
    CODE="$(curl -sS -m 10 -A zenod-watchdog -o "$tmp" -w '%{http_code}' "$1" 2>/dev/null || true)"
    [ "${CODE:-000}" = 200 ] && break
    sleep "${ZENOD_WATCHDOG_RETRY_SECS:-5}"
  done
  CODE="${CODE:-000}"; BODY="$(head -c 400000 "$tmp")"; rm -f "$tmp"
}
OUTAGE_NOW=""   # "KEY<TAB>text" lines of the public pages red in this run (EPIC-24 M21)
url_check() { # url_check KEY KIND URL NAME
  fetch "$3"
  local v; v="$(printf '%s' "$BODY" | health_verdict "$2" "$CODE")"
  local since_file="$ZA_STATE/red-since.$1" min="" kv since
  for kv in $SUSTAINED_KEYS; do [ "${kv%%=*}" = "$1" ] && min="${kv#*=}"; done
  if [ "$v" = ok ]; then za_clear "$1" "$4 is green again: $3 answers 200"; rm -f "$since_file"
  else
    page "$1" "$4 is red: $3 $v"
    # EPIC-24 M24: a first red sighting is held back by za_alert (ZA_HELD=yes) and stays out of the desk note too, so a
    # 40 s stall wakes nobody; the second red run (about 2.5 min later) pages and writes the note.
    if [ "$ZA_HELD" != yes ]; then
      case " $OUTAGE_KEYS " in *" $1 "*) OUTAGE_NOW="${OUTAGE_NOW}$1"$'\t'"$4: $3 $v"$'\n';; esac
    fi
    if [ -n "$min" ]; then
      [ -s "$since_file" ] || { mkdir -p "$ZA_STATE"; echo "$NOW" > "$since_file"; }
      since="$(cat "$since_file")"
      if [ "$(sustained_red "$since" "$NOW" "$min")" = yes ]; then
        OUTAGE_NOW="${OUTAGE_NOW}$1"$'\t'"$4: red since $(date -u -d "@$since" +%H:%MZ), $3 $v"$'\n'
      fi
    fi
  fi
}


# 1) docker daemon / dead stack
docker_up=no
if systemctl is-active --quiet docker 2>/dev/null; then
  docker_up=yes
  za_clear docker-dead "Docker daemon on VPS1 is running again"
else
  page docker-dead "Docker daemon on VPS1 is DOWN: the whole Zenod stack is dark"
fi

# 2) public endpoints, as the live page's rows 1, 2 and 4
url_check row-1 site "$SITE_URL" "Marketing site zenod.dev"
url_check row-2 health "$CLOUD_URL" "Cloud app cloud.zenod.dev"
url_check row-4 phylax "$PHYLAX_URL" "WhatsApp relay Phylax"
PHYLAX_BODY="$BODY"

# EPIC-20 A12 (Jordi, agent_team E6-S304): the receive path not ready for 15 minutes reaches him once per outage.
wa_since="$(cat "$ZA_STATE/red-since.row-4" 2>/dev/null || true)"
wa_sent="$(cat "$ZA_STATE/wa-receive.sent" 2>/dev/null || true)"
if [ -z "$wa_since" ]; then
  [ -n "$wa_sent" ] && za_clear wa-receive-15m "Zenod's WhatsApp is green again: receiving"
  rm -f "$ZA_STATE/wa-receive.sent"
elif [ "$(wa_receive_due "$NOW" "$wa_since" "$wa_sent")" = yes ]; then
  # "<subject> is down: …" so vps3's hq_alerts.py keys it by its subject and the green line above closes its card.
  wa_kind="$(printf '%s' "$PHYLAX_BODY" | wa_terminal_kind)"
  if [ -n "$wa_kind" ]; then
    page wa-receive-15m "Zenod's WhatsApp is down: WhatsApp logged it out, not receiving for $(( (NOW - wa_since) / 60 )) min, since $(date -u -d "@$wa_since" +%H:%M) UTC. It will NOT reconnect by itself: the number must be paired again at https://phylax.zenod.dev/admin (owner sign-in at cloud.zenod.dev first)."
  else
    page wa-receive-15m "Zenod's WhatsApp is down: not receiving for $(( (NOW - wa_since) / 60 )) min, since $(date -u -d "@$wa_since" +%H:%M) UTC. Messages sent to it now wait on WhatsApp's side and arrive when it reconnects; check that yours landed."
  fi
  mkdir -p "$ZA_STATE" && echo "$wa_since" > "$ZA_STATE/wa-receive.sent"
fi
# E20-A14: the same outage reaches Jordi himself by email (once), and once more when it is receiving again.
wa_mailed="$(cat "$ZA_STATE/wa-receive.mailed" 2>/dev/null || true)"
if [ -z "$wa_since" ]; then
  if [ -n "$wa_mailed" ] && jordi_mail "$(wa_back_mail "$(date -u -d "@$wa_mailed" +%H:%M)" "$(date -u -d "@$NOW" +%H:%M)")"; then
    rm -f "$ZA_STATE/wa-receive.mailed"
  fi
elif [ "$(wa_receive_due "$NOW" "$wa_since" "$wa_mailed")" = yes ]; then
  if jordi_mail "$(wa_down_mail "$(date -u -d "@$wa_since" +%H:%M)" "$(( (NOW - wa_since) / 60 ))" "$(printf '%s' "$PHYLAX_BODY" | wa_terminal_kind)")"; then
    mkdir -p "$ZA_STATE" && echo "$wa_since" > "$ZA_STATE/wa-receive.mailed"
  fi
fi
# EPIC-20 A12: a voice note Phylax holds unfiled and could not tell the sender about (its own message is the first path).
unfiled_at="$(printf '%s' "$PHYLAX_BODY" | unfiled_verdict "$NOW" "${ZENOD_WATCHDOG_UNFILED_SECS:-3600}")"
if [ -n "$unfiled_at" ]; then
  if [ "$(cat "$ZA_STATE/voice-unfiled.sent" 2>/dev/null)" != "$unfiled_at" ]; then
    page voice-unfiled "Zenod voice note filing is red: a WhatsApp voice note that reached Zenod at $(date -u -d "@$unfiled_at" +%H:%M) UTC is not in the Log after $(( (NOW - unfiled_at) / 60 )) min, and Zenod could not tell the sender on WhatsApp."
    mkdir -p "$ZA_STATE" && echo "$unfiled_at" > "$ZA_STATE/voice-unfiled.sent"
  fi
else
  [ -f "$ZA_STATE/voice-unfiled.sent" ] && za_clear voice-unfiled "Zenod voice note filing is green again: no unfiled note left"
  rm -f "$ZA_STATE/voice-unfiled.sent"
fi
for kv in $EXTRA_URLS; do url_check "${kv%%=*}" plain "${kv#*=}" "Test target ${kv%%=*}"; done

# 3) ingress tunnel (row 11)
if systemctl is-active --quiet "$INGRESS_UNIT" 2>/dev/null; then
  za_clear row-11 "Ingress tunnel is green again: $INGRESS_UNIT active"
else
  page row-11 "Ingress tunnel is red: $INGRESS_UNIT is $(systemctl is-active "$INGRESS_UNIT" 2>/dev/null)"
fi

# 4) disk headroom (row 12; the #570 disk-full recurrence must not be silent)
pct="$(df -P "$DISK_PATH" 2>/dev/null | awk 'NR==2{print $5}' | tr -dc '0-9')"
if [ -n "$pct" ]; then
  case "$(disk_level "$pct" "$DISK_WARN" "$DISK_PAGE")" in
    page) page row-12 "Host VPS1 is red: disk $DISK_PATH at ${pct}% (from ${DISK_PAGE}%). Free space now (#570)";;
    warn) za_clear row-12 "Host VPS1 disk below ${DISK_PAGE}% again (${pct}%)"
          za_alert disk-warn-root warn "Host VPS1 disk $DISK_PATH at ${pct}% (from ${DISK_WARN}%). Check log growth";;
    ok)   za_clear row-12 "Host VPS1 disk is green again (${pct}%)"
          za_clear disk-warn-root "Host VPS1 disk is green again (${pct}%)";;
  esac
fi

# 5) crash-loops of the swarm services (read-only sudo rules: service ls / service ps / inspect --type task)
if [ "$docker_up" = yes ]; then
  svcs="$(sudo -n docker service ls --format '{{.ID}} {{.Name}}' 2>/dev/null | awk '{print $2}')"
  for sv in $WATCH_SERVICES; do
    svc="${sv%%=*}"; label="${sv#*=}"
    printf '%s\n' "$svcs" | grep -qx "$svc" || continue   # not on this host: skip, don't false-page
    # shellcheck disable=SC2046
    tasks="$(sudo -n docker service ps -q --no-trunc "$svc" 2>/dev/null)"
    [ -n "$tasks" ] || continue
    # shellcheck disable=SC2086
    n="$(sudo -n docker inspect --type task --format '{{.ServiceID}}|{{.Status.ContainerStatus.ContainerID}}|{{.Status.ContainerStatus.ExitCode}}|{{.Status.State}}|{{.DesiredState}}|{{.Status.Timestamp}}' $tasks 2>/dev/null \
         | awk -F'|' '{print $3"|"$4"|"$6}' | failed_tasks "$NOW" "$RESTART_WINDOW")"
    if [ "$(crashloop "${n:-0}" "$RESTART_MAX")" = yes ]; then
      page "crashloop-$label" "The $label service is CRASH-LOOPING: $n failed tasks in the last $((RESTART_WINDOW / 60)) min"
    else
      za_clear "crashloop-$label" "The $label service is stable again"
    fi
  done
fi

outage_desk
if [ "$problems" -eq 0 ]; then log "all healthy"; fi
exit 0
