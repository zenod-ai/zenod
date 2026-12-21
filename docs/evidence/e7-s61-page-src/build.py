"""E7-S61 round 2: build the diagram and body fragments from ledger-days.json (aggregates only)."""
import json, datetime as dt, pathlib
here = pathlib.Path(__file__).parent
days = json.load(open(here / "ledger-days.json"))
fails = {"2026-12-10":44,"2026-12-11":26,"2026-12-12":10,"2026-12-13":14,"2026-12-14":55,"2026-12-15":63,"2026-12-16":137,"2026-12-17":21,"2026-12-18":23,"2026-12-19":80,"2026-12-20":5,"2026-12-21":67}
d0 = dt.date(2026,11,12); d1 = dt.date(2026,12,21)
n = (d1-d0).days+1
W, H, top, base = 420, 260, 34, 196
bw = (W-50)/n
mx = 620
bars = []
for i in range(n):
    day = (d0+dt.timedelta(i)).isoformat()
    v = days.get(day, [0,0,0,0])
    ok = v[0]; usd = v[1]; f = fails.get(day, 0)
    x = 40 + i*bw
    hok = (ok/mx)*(base-top); hf = (f/mx)*(base-top)
    t = f"{day}: {ok} background calls answered, ${usd:.2f}" + (f"; {f} refused" if f else "")
    if ok: bars.append(f'<rect x="{x:.1f}" y="{base-hok:.1f}" width="{bw-2:.1f}" height="{hok:.1f}" fill="var(--accent)"><title>{t}</title></rect>')
    if f: bars.append(f'<rect x="{x:.1f}" y="{base-hok-hf:.1f}" width="{bw-2:.1f}" height="{hf:.1f}" fill="var(--bad)"><title>{t}</title></rect>')
ticks = []
for v in (0, 300, 600):
    y = base-(v/mx)*(base-top)
    ticks.append(f'<line x1="40" x2="{W-20}" y1="{y:.1f}" y2="{y:.1f}" stroke="var(--line)" stroke-width="0.5"/><text x="34" y="{y+4:.1f}" text-anchor="end" class="ax">{v}</text>')
labels = []
for i, lab in ((0,"12 Nov"),(19,"1 Dec"),(28,"10 Dec"),(39,"21 Dec")):
    labels.append(f'<text x="{40+i*bw+bw/2:.1f}" y="{base+18}" text-anchor="middle" class="ax">{lab}</text>')
xk = 40 + 28*bw
chart = f'''<svg viewBox="0 0 {W} {H}" role="img" aria-label="Background AI calls per day, 12 Nov to 21 Dec" style="width:100%;height:auto">
<style>.ax{{font:13px var(--sans,sans-serif);fill:var(--muted,#666)}}</style>
{''.join(ticks)}{''.join(bars)}{''.join(labels)}
<line x1="{xk:.1f}" x2="{xk:.1f}" y1="{top-10}" y2="{base}" stroke="var(--ink,#222)" stroke-dasharray="3 3"/>
<text x="{xk+4:.1f}" y="{top}" class="ax">key expired</text>
<rect x="40" y="{H-34}" width="12" height="12" fill="var(--accent)"/><text x="58" y="{H-24}" class="ax">answered by Anthropic</text>
<rect x="40" y="{H-12}" width="12" height="12" fill="var(--bad)"/><text x="58" y="{H-2}" class="ax">refused: invalid key</text>
</svg>'''
(here / "chart.svg.html").write_text(chart)
