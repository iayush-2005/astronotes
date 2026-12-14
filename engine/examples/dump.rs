//! Prints 3D positions and the next Mars close approach for one date, to compare with the JavaScript engine.
fn main() {
    for jd in [2378496.5, 2451545.0, 2461388.5, 2470172.5] {
        let p = astronotes_engine::positions3(jd);
        println!("{}", p.iter().map(|v| format!("{v:.10}")).collect::<Vec<_>>().join(","));
    }
    let c = astronotes_engine::closest_approach(3, 2461388.5, 800.0);
    println!("{:.6},{:.10}", c[0], c[1]);
}
