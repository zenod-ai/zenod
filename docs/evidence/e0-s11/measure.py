#!/usr/bin/env python3
"""E0-S11: measure where Jordi's memory lives and how big it is now; write data.json beside the page.

Runs on vps3 every 15 min (systemd user timer e0-s11-memory-storage.timer). Reads only:
- GitHub: the vault repo's size and last push (gh api),
- the vps3 copy of the vault (git pull, then file sizes by kind),
- VPS1: the zenod-mt data volume size, its live RAM use and restarts (sudo docker ps/stats/system df, read-only).
"""
import json, os, subprocess, sys, time
from pathlib import Path

VAULT = Path.home() / "github/obsidian-brain"
REPO = "AlfaBlok/obsidian-brain"
OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "data.json")


def sh(cmd, timeout=60):
    try:
        return subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=timeout).stdout.strip()
    except Exception:
        return ""


def mb(n):
    return round(n / 1e6, 1)


def units(s):
    s = s.strip()
    for u, f in (("GiB", 1024**3), ("MiB", 1024**2), ("KiB", 1024), ("GB", 1e9), ("MB", 1e6), ("kB", 1e3), ("B", 1)):
        if s.endswith(u):
            try:
                return float(s[: -len(u)]) * f
            except ValueError:
                return None
    return None


d = {"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}

# GitHub, the home of his memory
gh = sh(f"gh api repos/{REPO} --jq '[.size,.pushed_at,.private]|@tsv'")
if gh:
    size_kb, pushed, private = gh.split("\t")
    d["github"] = {"repo": REPO, "packedMB": round(int(size_kb) / 1000, 1), "lastPush": pushed, "private": private == "true"}

# The vault's files, by kind (vps3 copy, pulled now)
sh(f"git -C {VAULT} pull -q --ff-only", 120)
receipts = notes = 0
n_receipts = n_notes = 0
for p in VAULT.rglob("*"):
    if ".git" in p.parts or not p.is_file():
        continue
    s = p.stat().st_size
    if p.parent.name == "Inbox" and p.name.startswith("filing-"):
        receipts += s; n_receipts += 1
    else:
        notes += s; n_notes += 1
head = sh(f"git -C {VAULT} log -1 --format=%cI")
d["vault"] = {"totalMB": mb(receipts + notes), "receiptsMB": mb(receipts), "receipts": n_receipts,
              "notesMB": mb(notes), "notes": n_notes, "lastCommit": head}

# The server's copy and its working memory (VPS1, read-only docker views)
v1 = "ssh -o ConnectTimeout=10 hetzner_vps_1"
df = sh(f"{v1} 'sudo -n docker system df -v' 2>/dev/null", 120)
for line in df.splitlines():
    parts = line.split()
    if parts and parts[0] == "zenod-mt-data":
        d.setdefault("server", {})["volumeGB"] = round((units(parts[-1]) or 0) / 1e9, 2)
ps = sh(f"{v1} 'sudo -n docker ps -a --filter name=zenod-mt- --format \"{{{{.Status}}}}|{{{{.CreatedAt}}}}\"'")
rows = [r.split("|") for r in ps.splitlines() if "|" in r]
srv = d.setdefault("server", {})
if rows:
    srv["status"] = rows[0][0]
    srv["crashesShown"] = sum(1 for r in rows if "Exited (134)" in r[0] or "Exited (137)" in r[0])
    srv["tasksShown"] = len(rows)
for attempt in range(3):
    st = sh(f"{v1} 'sudo -n docker stats --no-stream --format \"{{{{.Name}}}}|{{{{.MemUsage}}}}\"'")
    if "zenod-mt-" in st:
        break
    time.sleep(10)
for line in st.splitlines():
    if line.startswith("zenod-mt-"):
        used, limit = [x.strip() for x in line.split("|")[1].split("/")]
        srv["ramUsedMB"] = round((units(used) or 0) / 1024**2)
        srv["ramLimitMB"] = round((units(limit) or 0) / 1024**2)
free = sh(f"{v1} 'df -B1 --output=avail /mnt/HC_Volume_106231047 | tail -1'")
if free.isdigit():
    srv["diskFreeGB"] = round(int(free) / 1e9)

tmp = OUT.with_suffix(".tmp")
tmp.write_text(json.dumps(d, indent=1))
os.replace(tmp, OUT)
print(json.dumps(d))
