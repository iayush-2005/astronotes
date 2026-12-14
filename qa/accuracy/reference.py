"""Build the reference dataset: heliocentric ecliptic-J2000 positions from two
independent models. ERFA plan94 (Simon et al. 1994, used by astropy) for every
date; Astronomy Engine (VSOP87) on a subsample to check the references agree."""
import numpy as np, erfa, astronomy, csv, sys
jd = np.arange(2305447.5, 2524593.5 + 1, 10.0)          # 1600-01-01 .. 2200-01-01, every 10 days
eps = np.radians(84381.448 / 3600)                        # J2000 mean obliquity
rot = np.array([[1, 0, 0], [0, np.cos(eps), np.sin(eps)], [0, -np.sin(eps), np.cos(eps)]])
ref = np.zeros((len(jd), 8, 3))
for i in range(8):
    pv = erfa.plan94(2400000.5, jd - 2400000.5, i + 1)   # equatorial J2000, AU; i=2 is Earth-Moon barycentre
    ref[:, i, :] = pv['p'] @ rot.T
np.save('data/jd.npy', jd); np.save('data/ref_erfa.npy', ref)

bodies = [astronomy.Body.Mercury, astronomy.Body.Venus, astronomy.Body.EMB, astronomy.Body.Mars,
          astronomy.Body.Jupiter, astronomy.Body.Saturn, astronomy.Body.Uranus, astronomy.Body.Neptune]
R = astronomy.Rotation_EQJ_ECL()
sub = np.arange(0, len(jd), 10)                           # every 100 days
ae = np.zeros((len(sub), 8, 3))
for k, j in enumerate(sub):
    t = astronomy.Time(jd[j] - 2451545.0)
    for i, b in enumerate(bodies):
        v = astronomy.RotateVector(R, astronomy.HelioVector(b, t))
        ae[k, i] = (v.x, v.y, v.z)
np.save('data/ref_ae.npy', ae); np.save('data/sub.npy', sub)
def ang(a, b): return np.degrees(np.arccos(np.clip((a * b).sum(-1) / np.linalg.norm(a, axis=-1) / np.linalg.norm(b, axis=-1), -1, 1)))
d = ang(ref[sub], ae) * 3600
names = 'Mercury Venus Earth Mars Jupiter Saturn Uranus Neptune'.split()
print('Reference agreement, ERFA vs Astronomy Engine, heliocentric direction (arcsec):')
for i, n in enumerate(names): print(f'  {n:8s} median {np.median(d[:, i]):7.2f}  max {d[:, i].max():7.2f}')
