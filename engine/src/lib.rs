//! AstroNotes orbit engine.
//!
//! Heliocentric planet positions in 3D from JPL's approximate mean orbital
//! elements and their rates (valid 1800–2050). Validated against ERFA plan94 and
//! Astronomy Engine: see the QA report. Fine for teaching and visuals, not for
//! pointing a telescope.
//!
//! Build for the browser:  wasm-pack build --target web --release
//! Run the tests natively: cargo test

use std::f64::consts::PI;
use wasm_bindgen::prelude::*;

/// J2000.0 epoch as a Julian Date.
const J2000: f64 = 2_451_545.0;

/// One planet's mean elements at J2000 and their rates per Julian century
/// (JPL "Keplerian Elements for Approximate Positions of the Major Planets",
/// table 1, valid 1800-2050, mean ecliptic and equinox of J2000).
/// Order: a (AU), e, I (deg), L (deg), long. of perihelion (deg), long. of node (deg).
struct Planet {
    el: [f64; 6],
    rate: [f64; 6],
}

const PLANETS: [Planet; 8] = [
    Planet { el: [0.387_099_27, 0.205_635_93, 7.004_979_02, 252.250_323_50, 77.457_796_28, 48.330_765_93],
             rate: [0.000_000_37, 0.000_019_06, -0.005_947_49, 149_472.674_111_75, 0.160_476_89, -0.125_340_81] }, // Mercury
    Planet { el: [0.723_335_66, 0.006_776_72, 3.394_676_05, 181.979_099_50, 131.602_467_18, 76.679_842_55],
             rate: [0.000_003_90, -0.000_041_07, -0.000_788_90, 58_517.815_387_29, 0.002_683_29, -0.277_694_18] }, // Venus
    Planet { el: [1.000_002_61, 0.016_711_23, -0.000_015_31, 100.464_571_66, 102.937_681_93, 0.0],
             rate: [0.000_005_62, -0.000_043_92, -0.012_946_68, 35_999.372_449_81, 0.323_273_64, 0.0] }, // Earth-Moon barycentre
    Planet { el: [1.523_710_34, 0.093_394_10, 1.849_691_42, -4.553_432_05, -23.943_629_59, 49.559_538_91],
             rate: [0.000_018_47, 0.000_078_82, -0.008_131_31, 19_140.302_684_99, 0.444_410_88, -0.292_573_43] }, // Mars
    Planet { el: [5.202_887_00, 0.048_386_24, 1.304_396_95, 34.396_440_51, 14.728_479_83, 100.473_909_09],
             rate: [-0.000_116_07, -0.000_132_53, -0.001_837_14, 3_034.746_127_75, 0.212_526_68, 0.204_691_06] }, // Jupiter
    Planet { el: [9.536_675_94, 0.053_861_79, 2.485_991_87, 49.954_244_23, 92.598_878_31, 113.662_424_48],
             rate: [-0.001_250_60, -0.000_509_91, 0.001_936_09, 1_222.493_622_01, -0.418_972_16, -0.288_677_94] }, // Saturn
    Planet { el: [19.189_164_64, 0.047_257_44, 0.772_637_83, 313.238_104_51, 170.954_276_30, 74.016_925_03],
             rate: [-0.001_961_76, -0.000_043_97, -0.002_429_39, 428.482_027_85, 0.408_052_81, 0.042_405_89] }, // Uranus
    Planet { el: [30.069_922_76, 0.008_590_48, 1.770_043_47, -55.120_029_69, 44.964_762_27, 131.784_225_74],
             rate: [0.000_262_91, 0.000_051_05, 0.000_353_72, 218.459_453_25, -0.322_414_64, -0.005_086_64] }, // Neptune
];

/// Index of the Earth-Moon barycentre in `PLANETS`.
const EARTH: usize = 2;

/// Solve Kepler's equation M = E - e·sin(E) for E with Newton's method.
pub fn solve_kepler(m: f64, e: f64) -> f64 {
    let mut ecc_anom = m + e * m.sin();
    for _ in 0..8 {
        let f = ecc_anom - e * ecc_anom.sin() - m;
        ecc_anom -= f / (1.0 - e * ecc_anom.cos());
    }
    ecc_anom
}

/// Wrap an angle in degrees to the range [-180, 180).
fn wrap_deg(x: f64) -> f64 {
    (x + 180.0).rem_euclid(360.0) - 180.0
}

/// Elements of planet `i` at Julian Date `jd`: (a, e, I, L, perihelion, node), angles in radians.
fn elements(i: usize, jd: f64) -> [f64; 6] {
    let t = (jd - J2000) / 36_525.0;
    let p = &PLANETS[i];
    let mut el = [0.0; 6];
    for k in 0..6 {
        el[k] = p.el[k] + p.rate[k] * t;
        if k >= 2 {
            el[k] = el[k].to_radians();
        }
    }
    el
}

/// Point on the orbit for eccentric anomaly E, in ecliptic J2000 coordinates (AU).
fn orbit_point(el: &[f64; 6], ecc_anom: f64) -> [f64; 3] {
    let [a, e, inc, _, peri, node] = *el;
    let w = peri - node; // argument of perihelion
    let xp = a * (ecc_anom.cos() - e);
    let yp = a * (1.0 - e * e).sqrt() * ecc_anom.sin();
    let (cw, sw, cn, sn, ci, si) = (w.cos(), w.sin(), node.cos(), node.sin(), inc.cos(), inc.sin());
    [
        (cw * cn - sw * sn * ci) * xp + (-sw * cn - cw * sn * ci) * yp,
        (cw * sn + sw * cn * ci) * xp + (-sw * sn + cw * cn * ci) * yp,
        (sw * si) * xp + (cw * si) * yp,
    ]
}

/// Heliocentric ecliptic (x, y, z) of planet `i` at Julian Date `jd`, in AU.
pub fn helio3(i: usize, jd: f64) -> [f64; 3] {
    let el = elements(i, jd);
    let mean_anom = wrap_deg((el[3] - el[4]).to_degrees()).to_radians();
    orbit_point(&el, solve_kepler(mean_anom, el[1]))
}

/// Heliocentric (x, y) projected onto the ecliptic, in AU.
pub fn helio(i: usize, jd: f64) -> (f64, f64) {
    let [x, y, _] = helio3(i, jd);
    (x, y)
}

/// Distance in AU between planet `i` and Earth (or the Sun, when `i` is Earth).
pub fn distance(i: usize, jd: f64) -> f64 {
    let p = helio3(i, jd);
    let o = if i == EARTH { [0.0; 3] } else { helio3(EARTH, jd) };
    ((p[0] - o[0]).powi(2) + (p[1] - o[1]).powi(2) + (p[2] - o[2]).powi(2)).sqrt()
}

// ---------------------------------------------------------------------------
// Functions exported to JavaScript. Flat Vec<f64> becomes a Float64Array.
// ---------------------------------------------------------------------------

/// All eight positions at `jd`: [x0, y0, x1, y1, …] in AU.
#[wasm_bindgen]
pub fn positions(jd: f64) -> Vec<f64> {
    (0..PLANETS.len())
        .flat_map(|i| {
            let (x, y) = helio(i, jd);
            [x, y]
        })
        .collect()
}

/// `samples` points around planet `i`'s orbit: [x, y, x, y, …] in AU.
#[wasm_bindgen]
pub fn orbit_path(i: usize, samples: usize) -> Vec<f64> {
    let el = elements(i, J2000 + 9_490.0); // orbit shape as of 2026; it drifts very slowly
    (0..=samples)
        .flat_map(|k| {
            let [x, y, _] = orbit_point(&el, 2.0 * PI * k as f64 / samples as f64);
            [x, y]
        })
        .collect()
}

/// Distance from Earth (from the Sun for Earth) every `step` days for `days`
/// days from `jd0`: [jd, d, jd, d, …].
#[wasm_bindgen]
pub fn distance_series(i: usize, jd0: f64, days: f64, step: f64) -> Vec<f64> {
    let n = (days / step).floor() as usize;
    (0..=n)
        .flat_map(|k| {
            let jd = jd0 + k as f64 * step;
            [jd, distance(i, jd)]
        })
        .collect()
}

/// Closest approach to Earth (or perihelion, for Earth) within `days` days:
/// [jd, distance_au]. Scans daily, then refines to the hour.
#[wasm_bindgen]
pub fn closest_approach(i: usize, jd0: f64, days: f64) -> Vec<f64> {
    let mut best = (jd0, f64::MAX);
    let mut jd = jd0;
    while jd <= jd0 + days {
        let d = distance(i, jd);
        if d < best.1 {
            best = (jd, d);
        }
        jd += 1.0;
    }
    let mut jd = best.0 - 1.0;
    while jd <= best.0 + 1.0 {
        let d = distance(i, jd);
        if d < best.1 {
            best = (jd, d);
        }
        jd += 1.0 / 24.0;
    }
    vec![best.0, best.1]
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Julian Date for a calendar date at 0h UT (Fliegel–Van Flandern).
    fn jd(y: i64, m: i64, d: i64) -> f64 {
        let a = (14 - m) / 12;
        let yy = y + 4800 - a;
        let mm = m + 12 * a - 3;
        (d + (153 * mm + 2) / 5 + 365 * yy + yy / 4 - yy / 100 + yy / 400 - 32045) as f64 - 0.5
    }

    #[test]
    fn kepler_solution_satisfies_equation() {
        for &e in &[0.0, 0.0167, 0.2056, 0.9] {
            for k in 0..36 {
                let m = -PI + k as f64 * PI / 18.0;
                let ecc = solve_kepler(m, e);
                assert!((ecc - e * ecc.sin() - m).abs() < 1e-12);
            }
        }
    }

    #[test]
    fn earth_is_closest_to_sun_in_early_january() {
        let [when, d] = closest_approach(EARTH, jd(2026, 12, 1), 60.0)[..] else { panic!() };
        assert!((0.982..0.985).contains(&d), "perihelion distance {d}");
        let days_after_dec_1 = when - jd(2026, 12, 1);
        assert!((30.0..40.0).contains(&days_after_dec_1), "perihelion {days_after_dec_1} days after 1 Dec");
    }

    #[test]
    fn mars_close_approach_2027() {
        // Mars was at opposition in mid-January 2025; the next close approach
        // is about one synodic period (~780 days) later, in early 2027.
        let [when, d] = closest_approach(3, jd(2026, 6, 1), 400.0)[..] else { panic!() };
        let days = when - jd(2027, 2, 1);
        assert!(days.abs() < 30.0, "approach {days} days from 1 Feb 2027");
        assert!((0.6..0.75).contains(&d), "distance {d} AU");
    }

    #[test]
    fn keplers_third_law_holds() {
        for p in &PLANETS {
            let period_years = 36_000.0 / p.rate[3];
            assert!((period_years.powi(2) / p.el[0].powi(3) - 1.0).abs() < 0.02);
        }
    }

    #[test]
    fn mercury_latitude_reaches_its_inclination() {
        // Over one orbit Mercury's heliocentric latitude should peak near ±7°.
        let peak = (0..88)
            .map(|d| { let [x, y, z] = helio3(0, jd(2026, 1, 1) + d as f64); z.atan2(x.hypot(y)).to_degrees().abs() })
            .fold(0.0, f64::max);
        assert!((6.9..7.1).contains(&peak), "peak latitude {peak}");
    }
}

/// All eight positions in 3D: [x0, y0, z0, x1, …] in AU, ecliptic J2000.
#[wasm_bindgen]
pub fn positions3(jd: f64) -> Vec<f64> {
    (0..PLANETS.len()).flat_map(|i| helio3(i, jd)).collect()
}
