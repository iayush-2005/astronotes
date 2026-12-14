"""Learned correction for Jupiter and Saturn longitude residuals.
Target: reference longitude minus engine longitude (ERFA plan94).
Features: sin/cos of j*L_J + k*L_S (mean longitudes) plus a time trend. Ridge regression.
Splits by TIME, never shuffled (shuffling leaks neighbouring days into training):
  train 1800-1950, validation 1950-2000 (pick K and alpha), test 2000-2050 (touched once).
Blocked 5-fold CV over 1800-2000 checks that the choice is stable.
The test is scored against ERFA and, independently, Astronomy Engine."""
import numpy as np, json
jd = np.load('data/jd.npy'); ref = np.load('data/ref_erfa.npy')
ae = np.load('data/ref_ae.npy'); sub = np.load('data/sub.npy')
m = np.loadtxt('data/v11.csv', delimiter=',', skiprows=1)[:, 2:5].reshape(len(jd), 8, 3)
year = 2000 + (jd - 2451545) / 365.25; T = (jd - 2451545) / 36525
LJ = np.radians(34.39644051 + 3034.74612775 * T); LS = np.radians(49.95424423 + 1222.49362201 * T)
lon = lambda v: np.degrees(np.arctan2(v[..., 1], v[..., 0]))
wrap = lambda d: (d + 180) % 360 - 180
def feats(K, idx):
    cols = [T[idx], T[idx] ** 2]
    for j in range(0, K + 1):
        for k in range(-K, K + 1):
            if (j, k) <= (0, 0): continue
            a = j * LJ[idx] + k * LS[idx]; cols += [np.sin(a), np.cos(a)]
    return np.column_stack([np.ones(idx.sum() if idx.dtype == bool else len(idx))] + cols)
def ridge(X, y, alpha):
    A = X.T @ X + alpha * np.eye(X.shape[1]); A[0, 0] -= alpha
    return np.linalg.solve(A, X.T @ y)
def sky_err(i, corr_deg, idx, refset):
    """Direction-from-Earth error (deg) after rotating planet i by corr_deg in longitude."""
    v = m[idx].copy(); c = np.radians(corr_deg)
    x, y = v[:, i, 0].copy(), v[:, i, 1].copy(); v[:, i, 0] = x * np.cos(c) - y * np.sin(c); v[:, i, 1] = x * np.sin(c) + y * np.cos(c)
    g1 = v[:, i] - v[:, 2]; g2 = refset[:, i] - refset[:, 2]
    return np.degrees(np.arccos(np.clip((g1 * g2).sum(-1) / np.linalg.norm(g1, axis=-1) / np.linalg.norm(g2, axis=-1), -1, 1)))
tr, va, te = (year >= 1800) & (year < 1950), (year >= 1950) & (year < 2000), (year >= 2000) & (year < 2050)
dev = (year >= 1800) & (year < 2000); far = (year >= 2050) & (year < 2200)
out = {}
for i, name in [(4, 'Jupiter'), (5, 'Saturn')]:
    r = wrap(lon(ref[:, i]) - lon(m[:, i]))
    grid = [(K, a) for K in (1, 2, 3, 4, 5) for a in (1e-4, 1e-2, 1, 10, 100)]
    best = None; table = []
    for K, a in grid:
        w = ridge(feats(K, tr), r[tr], a)
        val = np.sqrt(np.mean((feats(K, va) @ w - r[va]) ** 2))
        # blocked 5-fold CV inside 1800-2000: 40-year blocks
        cv = []
        for b in range(5):
            hold = (year >= 1800 + 40 * b) & (year < 1840 + 40 * b); fit = dev & ~hold
            wb = ridge(feats(K, fit), r[fit], a); cv.append(np.sqrt(np.mean((feats(K, hold) @ wb - r[hold]) ** 2)))
        table.append((K, a, val, np.mean(cv), np.std(cv)))
        if best is None or val < best[2]: best = (K, a, val, np.mean(cv), np.std(cv))
    K, a = best[0], best[1]
    w = ridge(feats(K, dev), r[dev], a)                     # refit on train+validation, then test once
    base_rmse = np.sqrt(np.mean(r[te] ** 2)); corr_rmse = np.sqrt(np.mean((r[te] - feats(K, te) @ w) ** 2))
    s_te = np.where(te[sub])[0]; idx_ae = sub[s_te]
    e0 = sky_err(i, 0, te, ref[te]); e1 = sky_err(i, feats(K, te) @ w, te, ref[te])
    a0 = sky_err(i, 0, idx_ae, ae[s_te]); a1 = sky_err(i, feats(K, idx_ae) @ w, idx_ae, ae[s_te])
    f0 = sky_err(i, 0, far, ref[far]); f1 = sky_err(i, feats(K, far) @ w, far, ref[far])
    res = dict(K=K, alpha=a, n_features=feats(K, tr).shape[1], val_rmse=best[2], cv_mean=best[3], cv_sd=best[4],
               test_lon_rmse_before=base_rmse, test_lon_rmse_after=corr_rmse,
               test_sky_p95_before=np.percentile(e0, 95), test_sky_p95_after=np.percentile(e1, 95),
               test_sky_p95_vs_AE_before=np.percentile(a0, 95), test_sky_p95_vs_AE_after=np.percentile(a1, 95),
               far_sky_p95_before=np.percentile(f0, 95), far_sky_p95_after=np.percentile(f1, 95))
    out[name] = {k: float(v) for k, v in res.items()}
    print(f'\n{name}: chose K={K} (harmonics), alpha={a}, {res["n_features"]} coefficients')
    print(f'  validation RMSE {best[2]:.4f} deg | blocked 5-fold CV {best[3]:.4f} ± {best[4]:.4f} deg')
    print(f'  TEST 2000-2050 longitude RMSE {base_rmse:.4f} -> {corr_rmse:.4f} deg')
    print(f'  TEST sky p95 vs ERFA {res["test_sky_p95_before"]:.4f} -> {res["test_sky_p95_after"]:.4f} | vs Astronomy Engine {res["test_sky_p95_vs_AE_before"]:.4f} -> {res["test_sky_p95_vs_AE_after"]:.4f}')
    print(f'  Out of range 2050-2200 sky p95 {res["far_sky_p95_before"]:.4f} -> {res["far_sky_p95_after"]:.4f}')
    print('  K alpha  val_rmse  cv_mean')
    for row in sorted(table, key=lambda t: t[2])[:4]: print(f'  {row[0]} {row[1]:<6} {row[2]:.4f}   {row[3]:.4f}')
json.dump(out, open('data/experiment.json', 'w'), indent=1)
