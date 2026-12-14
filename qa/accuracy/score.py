"""Score an engine export (CSV from examples/export.rs) against the ERFA reference.
Prints error statistics by era and planet, and blocked per-decade folds; saves a JSON summary."""
import numpy as np, sys, json
names = 'Mercury Venus Earth Mars Jupiter Saturn Uranus Neptune'.split()
jd = np.load('data/jd.npy'); ref = np.load('data/ref_erfa.npy')
m = np.loadtxt(sys.argv[1], delimiter=',', skiprows=1)
mod = m[:, 2:5].reshape(len(jd), 8, 3)
assert np.allclose(m[::8, 0], jd)
year = 2000 + (jd - 2451545.0) / 365.25
def ang(a, b): return np.degrees(np.arccos(np.clip((a * b).sum(-1) / np.linalg.norm(a, axis=-1) / np.linalg.norm(b, axis=-1), -1, 1)))
helio = ang(mod, ref)                                             # direction from the Sun, deg
dist = (np.linalg.norm(mod, axis=-1) / np.linalg.norm(ref, axis=-1) - 1) * 100   # % error in Sun distance
g_mod = mod - mod[:, 2:3, :]; g_ref = ref - ref[:, 2:3, :]
geo = ang(g_mod, g_ref); geo[:, 2] = helio[:, 2]                  # direction seen from Earth (Earth: Sun's direction)
edist = (np.linalg.norm(g_mod, axis=-1) / np.linalg.norm(g_ref, axis=-1) - 1) * 100
edist[:, 2] = dist[:, 2]
eras = {'App window 2020-2035': (2020, 2035), 'Validity 1800-2050': (1800, 2050), 'Outside 1600-1800': (1600, 1800), 'Outside 2050-2200': (2050, 2200)}
out = {'eras': {}, 'folds': {}}
for era, (a, b) in eras.items():
    k = (year >= a) & (year < b)
    print(f'\n== {era}: {k.sum()} dates')
    print(f'{"planet":8s} {"sky med":>8s} {"sky p95":>8s} {"sky max":>8s} {"helio p95":>9s} {"|dist| p95 %":>12s} {"|Earth-dist| p95 %":>18s}')
    rows = {}
    for i, n in enumerate(names):
        g = geo[k, i]; r = dict(sky_med=float(np.median(g)), sky_p95=float(np.percentile(g, 95)), sky_max=float(g.max()),
             helio_p95=float(np.percentile(helio[k, i], 95)), dist_p95=float(np.percentile(abs(dist[k, i]), 95)),
             edist_p95=float(np.percentile(abs(edist[k, i]), 95)))
        rows[n] = r
        print(f'{n:8s} {r["sky_med"]:8.3f} {r["sky_p95"]:8.3f} {r["sky_max"]:8.3f} {r["helio_p95"]:9.3f} {r["dist_p95"]:12.3f} {r["edist_p95"]:18.3f}')
    allg = geo[k]; print(f'{"ALL":8s} {np.median(allg):8.3f} {np.percentile(allg,95):8.3f} {allg.max():8.3f}')
    out['eras'][era] = rows
# blocked folds: 25 decades inside the validity window
dec = np.arange(1800, 2050, 10)
fold = np.array([[np.percentile(geo[(year >= d) & (year < d + 10), i], 95) for i in range(8)] for d in dec])
out['folds'] = {'decades': dec.tolist(), 'p95_by_planet': fold.T.tolist()}
print('\nBlocked folds (25 decades, 1800-2050): sky-direction p95 per decade, deg')
for i, n in enumerate(names): print(f'{n:8s} best {fold[:, i].min():.3f}  worst {fold[:, i].max():.3f}  mean {fold[:, i].mean():.3f}  sd {fold[:, i].std():.3f}')
json.dump(out, open(sys.argv[2], 'w'), indent=1)
