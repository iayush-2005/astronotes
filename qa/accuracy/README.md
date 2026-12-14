# Accuracy validation

Measures the orbit engine against two independent ephemerides (ERFA plan94 and Astronomy Engine).

```bash
cd qa/accuracy && mkdir -p data
pip install numpy pyerfa astronomy-engine
python3 reference.py                                   # ground truth, 1600-2200 every 10 days
cargo run --release --manifest-path ../../engine/Cargo.toml --example export -- 2305447.5 2524593.5 10 > data/v11.csv
python3 score.py data/v11.csv data/v11.json            # error by era, planet and decade fold
cargo run --release --manifest-path ../../engine/Cargo.toml --example export -- 2378496.5 2470172.5 1 > data/v11_daily.csv
python3 client_stats.py                                # pixels on screen, close-approach dates (needs data/v1.csv for the v1 column)
python3 experiment.py                                  # learned Jupiter/Saturn correction: time splits + blocked 5-fold CV
```
