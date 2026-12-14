"""Client-facing numbers: on-screen pixel error and close-approach date error."""
import numpy as np, erfa, json
names = 'Mercury Venus Earth Mars Jupiter Saturn Uranus Neptune'.split()
jd = np.load('data/jd.npy'); ref = np.load('data/ref_erfa.npy')
year = 2000 + (jd - 2451545) / 365.25; k = (year >= 2020) & (year < 2035)
R = 400  # px: radius of the compressed view on a 1400x900 desktop
def px(model):
    out = {}
    for i, n in enumerate(names):
        def proj(v):
            r = np.hypot(v[:, 0], v[:, 1]); a = np.arctan2(v[:, 1], v[:, 0]); s = R * np.sqrt(r / 30.6)
            return np.column_stack([s * np.cos(a), s * np.sin(a)])
        d = np.linalg.norm(proj(model[k, i]) - proj(ref[k, i]), axis=1); out[n] = (float(np.percentile(d, 95)), float(d.max()))
    return out
res = {}
for tag, f in [('v1', 'v1.csv'), ('v1.1', 'v11.csv')]:
    m = np.loadtxt('data/' + f, delimiter=',', skiprows=1)[:, 2:5].reshape(len(jd), 8, 3)
    res[tag] = px(m)
print('On-screen error 2020-2035, desktop compressed view (px): p95 / max')
for n in names: print(f'  {n:8s} v1 {res["v1"][n][0]:6.2f} / {res["v1"][n][1]:6.2f}    v1.1 {res["v1.1"][n][0]:5.2f} / {res["v1.1"][n][1]:5.2f}')
# close approaches 1800-2050, daily
d = np.loadtxt('data/v11_daily.csv', delimiter=',', skiprows=1)
djd = d[::8, 0]; mod = d[:, 2:5].reshape(len(djd), 8, 3)
eps = np.radians(84381.448 / 3600); rot = np.array([[1, 0, 0], [0, np.cos(eps), np.sin(eps)], [0, -np.sin(eps), np.cos(eps)]])
appr = {}
for i, n in [(1, 'Venus'), (3, 'Mars')]:
    rp = erfa.plan94(2400000.5, djd - 2400000.5, i + 1)['p'] @ rot.T; re = erfa.plan94(2400000.5, djd - 2400000.5, 3)['p'] @ rot.T
    dr = np.linalg.norm(rp - re, axis=1); dm = np.linalg.norm(mod[:, i] - mod[:, 2], axis=1)
    mins = lambda x: np.where((x[1:-1] < x[:-2]) & (x[1:-1] < x[2:]))[0] + 1
    a, b = mins(dr), mins(dm)
    pairs = [(x, b[np.argmin(abs(b - x))]) for x in a]
    dd = np.array([abs(int(y) - int(x)) for x, y in pairs]); dk = np.array([abs(dm[y] - dr[x]) * 149.598e6 for x, y in pairs])
    appr[n] = dict(events=len(a), max_day_error=int(dd.max()), share_exact_day=float((dd == 0).mean()), max_km_error=float(dk.max()))
    print(f'{n}: {len(a)} close approaches 1800-2050, date off by max {dd.max()} day(s), same day in {100*(dd==0).mean():.0f}%, distance off by max {dk.max():,.0f} km')
    if n == 'Mars':
        x = [x for x, y in pairs if 2461400 < djd[x] < 2461600][0]; y = b[np.argmin(abs(b - x))]
        print(f'  2027 approach: reference JD {djd[x]} {dr[x]*149.598:.2f}M km | engine JD {djd[y]} {dm[y]*149.598:.2f}M km')
json.dump({'px': res, 'approach': appr}, open('data/client.json', 'w'), indent=1)
