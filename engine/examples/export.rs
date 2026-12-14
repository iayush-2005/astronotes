//! Prints planet positions as CSV for a date range, for accuracy checks.
//! Usage: cargo run --release --example export -- <jd_start> <jd_end> <step_days>
fn main() {
    let a: Vec<f64> = std::env::args().skip(1).map(|s| s.parse().unwrap()).collect();
    let (start, end, step) = (a[0], a[1], a[2]);
    println!("jd,planet,x,y,z");
    let mut jd = start;
    while jd <= end {
        let p = astronotes_engine::positions3(jd);
        for i in 0..8 {
            println!("{jd:.1},{i},{:.10},{:.10},{:.10}", p[3 * i], p[3 * i + 1], p[3 * i + 2]);
        }
        jd += step;
    }
}
