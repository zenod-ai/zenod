#!/usr/bin/env python3
"""E13-S4 invite gate for the hosted WhatsApp line TEST server.

Sits between the public address (Cloudflare tunnel -> 127.0.0.1:PORT) and the
TEST line server. Only someone holding an invite code reaches the sign-up page;
agents reach /mcp/<their key> (the key is their pass). Nothing else is served.
Every answer says noindex; robots.txt disallows all. Codes are kept hashed.

Reverse it: stop the unit (systemctl --user stop zenod-lines-gate) or revoke a
code (codes.json "revoked": true). Stdlib only.
"""
import hashlib, html, http.client, json, os, sys, time, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit, parse_qs

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("GATE_PORT", "18966"))
UP_HOST = os.environ.get("GATE_UPSTREAM_HOST", "100.86.141.63")
UP_PORT = int(os.environ.get("GATE_UPSTREAM_PORT", "18965"))
CODES = os.environ.get("GATE_CODES", os.path.join(HERE, "codes.json"))
LOG = os.environ.get("GATE_LOG", os.path.join(HERE, "uses.jsonl"))
COOKIE = "zl_invite"
HOP = {"connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te",
       "trailers", "transfer-encoding", "upgrade", "host", "content-length"}
_fails: dict = {}
_lock = threading.Lock()


def h(code: str) -> str:
    return hashlib.sha256(code.strip().lower().encode()).hexdigest()


def load_codes() -> dict:
    try:
        with open(CODES) as f:
            return json.load(f)["codes"]
    except Exception:
        return {}


def code_id(code: str):
    if not code:
        return None
    digest = h(code)
    for cid, rec in load_codes().items():
        if rec.get("sha256") == digest and not rec.get("revoked"):
            return cid
    return None


def log(event: str, **kw):
    kw.update(at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), event=event)
    with _lock, open(LOG, "a") as f:
        f.write(json.dumps(kw) + "\n")


PAGE = """<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>Zenod lines: invite only</title><style>
:root{--bg:#f6f3ec;--ink:#1f1d1a;--mute:#6b665c;--line:#d9d3c5;--go:#1f5c46}
@media (prefers-color-scheme:dark){:root{--bg:#171614;--ink:#ece8df;--mute:#a19b8f;--line:#3a3733;--go:#5fae8c}}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,sans-serif}
main{max-width:420px;margin:12vh auto;padding:0 16px}h1{font:600 1.6rem Georgia,serif;margin:0 0 .4rem}
p{color:var(--mute)}form{display:flex;gap:8px;margin-top:1.2rem}
input{flex:1;min-width:0;padding:.6rem .7rem;border:1px solid var(--line);border-radius:6px;background:transparent;color:var(--ink);font:inherit}
button{padding:.6rem 1rem;border:0;border-radius:6px;background:var(--go);color:#fff;font:inherit}.err{color:#b3412e}
</style></head><body><main><h1>A WhatsApp line for your agent</h1>
<p>This test is invite only. Enter the code from your invite.</p>%s
<form action="/i" method="get"><input name="code" placeholder="Invite code" autocomplete="off" required><button>Enter</button></form>
</main></body></html>"""


class Gate(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "zenod-lines-gate"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.client_ip(), fmt % args))

    def client_ip(self):
        return self.headers.get("cf-connecting-ip") or self.client_address[0]

    def cookie_code(self):
        for part in (self.headers.get("cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == COOKIE:
                return v
        return ""

    def send_small(self, status, body, ctype="text/html; charset=utf-8", extra=None):
        data = body.encode()
        self.send_response(status)
        self.send_header("content-type", ctype)
        self.send_header("content-length", str(len(data)))
        self.send_header("x-robots-tag", "noindex, nofollow, noarchive")
        self.send_header("cache-control", "no-store")
        self.send_header("referrer-policy", "no-referrer")
        for k, v in (extra or []):
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def too_many(self):
        ip, now = self.client_ip(), time.time()
        with _lock:
            hits = [t for t in _fails.get(ip, []) if now - t < 3600]
            _fails[ip] = hits
            return len(hits) >= 20

    def fail(self):
        with _lock:
            _fails.setdefault(self.client_ip(), []).append(time.time())

    def enter(self, code):
        if self.too_many():
            return self.send_small(429, PAGE % '<p class="err">Too many tries. Try again in an hour.</p>')
        cid = code_id(code)
        if not cid:
            self.fail()
            log("bad_code", ip=self.client_ip())
            return self.send_small(403, PAGE % '<p class="err">That code does not work.</p>')
        log("enter", invite=cid, ip=self.client_ip())
        self.send_small(302, "", extra=[("location", "/lines"), ("set-cookie",
            f"{COOKIE}={code.strip().lower()}; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax")])

    def route(self):
        url = urlsplit(self.path)
        p = url.path
        if p == "/robots.txt":
            return self.send_small(200, "User-agent: *\nDisallow: /\n", "text/plain")
        if p == "/i" and self.command in ("GET", "HEAD"):
            return self.enter((parse_qs(url.query).get("code") or [""])[0])
        if p.startswith("/i/") and self.command in ("GET", "HEAD"):
            return self.enter(p[3:])
        if p == "/mcp" or p.startswith("/mcp/") or (p == "/lines/api/webhook" and self.command == "POST"):
            return self.proxy()
        invited = code_id(self.cookie_code())
        if p in ("/", "/lines", "/lines/") or p.startswith("/lines/"):
            if invited:
                if p == "/":
                    return self.send_small(302, "", extra=[("location", "/lines")])
                return self.proxy()
            if p.startswith("/lines/api/"):
                return self.send_small(403, '{"error":"Invite only."}', "application/json")
            return self.send_small(200, PAGE % "")
        return self.send_small(404, "Not found", "text/plain")

    def proxy(self):
        length = int(self.headers.get("content-length") or 0)
        body = self.rfile.read(length) if length else None
        headers = {k: v for k, v in self.headers.items() if k.lower() not in HOP}
        headers["x-forwarded-proto"] = "https"
        headers["x-forwarded-for"] = self.client_ip()
        conn = http.client.HTTPConnection(UP_HOST, UP_PORT, timeout=330)
        try:
            conn.request(self.command, self.path, body=body, headers=headers)
            r = conn.getresponse()
        except Exception as e:
            return self.send_small(502, "The line server is not answering.", "text/plain")
        self.send_response(r.status, r.reason)
        for k, v in r.getheaders():
            if k.lower() not in HOP and k.lower() != "x-robots-tag":
                self.send_header(k, v)
        self.send_header("x-robots-tag", "noindex, nofollow, noarchive")
        self.send_header("transfer-encoding", "chunked")
        self.end_headers()
        try:
            while True:
                chunk = r.read1(65536) if hasattr(r, "read1") else r.read(65536)
                if not chunk:
                    break
                self.wfile.write(b"%x\r\n%s\r\n" % (len(chunk), chunk))
                self.wfile.flush()
            self.wfile.write(b"0\r\n\r\n")
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            conn.close()

    do_GET = do_POST = do_DELETE = do_PUT = do_PATCH = do_HEAD = do_OPTIONS = route


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "make-codes":
        import secrets
        n = int(sys.argv[2]) if len(sys.argv) > 2 else 10
        data = {"codes": load_codes()}
        out = []
        for i in range(n):
            cid = f"inv{len(data['codes']) + 1:02d}"
            code = "-".join(secrets.token_hex(2) for _ in range(3))
            data["codes"][cid] = {"sha256": h(code), "made": time.strftime("%Y-%m-%d"), "revoked": False}
            out.append((cid, code))
        with open(CODES, "w") as f:
            json.dump(data, f, indent=1)
        for cid, code in out:
            print(cid, code)
        sys.exit(0)
    ThreadingHTTPServer(("127.0.0.1", PORT), Gate).serve_forever()
