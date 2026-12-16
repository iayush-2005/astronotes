# AstroNotes — one command per step. Run `make help` to list them.
SHELL      := /bin/bash
PY         ?= .venv/bin/python
QA_DIR     := .qa-assets
WASM       := engine/target/wasm32-unknown-unknown/release/astronotes_engine.wasm
WB_VERSION := $(shell grep -A1 'name = "wasm-bindgen"$$' engine/Cargo.lock | grep version | cut -d'"' -f2)
MSG        ?= Update AstroNotes
PYABS      := $(if $(filter /%,$(PY)),$(PY),$(if $(findstring /,$(PY)),$(CURDIR)/$(PY),$(PY)))

.PHONY: help setup test wasm serve qa-assets qa check accuracy pages deploy pr url clean

help: ## List the commands
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-10s %s\n", $$1, $$2}'

setup: ## One-time: Rust WebAssembly target, wasm-bindgen, Python test tools
	rustup target add wasm32-unknown-unknown
	cargo install wasm-bindgen-cli --version $(WB_VERSION) --locked
	python3 -m venv .venv
	$(PY) -m pip install -q --upgrade pip playwright numpy
	$(PY) -m pip install -q pyerfa astronomy-engine || echo "Note: accuracy tools did not install; only 'make accuracy' needs them."
	$(PY) -m playwright install --with-deps chromium || $(PY) -m playwright install chromium
	@echo "Setup done. Check: wasm-bindgen --version"

test: ## Rust unit tests + sync merge unit tests
	cargo test --manifest-path engine/Cargo.toml --release
	node --test qa/sync_core.test.js

wasm: ## Compile the Rust engine to WebAssembly into pkg/
	cargo build --manifest-path engine/Cargo.toml --target wasm32-unknown-unknown --release
	wasm-bindgen --target web --out-dir pkg $(WASM)

serve: wasm ## Build, then serve at http://localhost:8000
	@echo "Open http://localhost:8000  (Ctrl+C to stop)"
	python3 -m http.server 8000

qa-assets:
	@mkdir -p $(QA_DIR)
	@test -f $(QA_DIR)/axe/package/axe.min.js || (cd $(QA_DIR) && npm pack -q axe-core@4.14.1 && mkdir -p axe && tar xzf axe-core-4.14.1.tgz -C axe)
	@test -f $(QA_DIR)/k19/package/dist/katex.min.js || (cd $(QA_DIR) && npm pack -q katex@0.19.1 && mkdir -p k19 && tar xzf katex-0.19.1.tgz -C k19)

qa: qa-assets ## Run the 56-check browser QA suite
	$(PY) qa/qa_suite.py $(QA_DIR)/k19/package/dist $(QA_DIR)/axe/package/axe.min.js

check: test qa ## Everything CI runs before a deploy

accuracy: ## Re-run the accuracy validation (about a minute)
	mkdir -p qa/accuracy/data
	cd qa/accuracy && $(PYABS) reference.py
	cargo run -q --release --manifest-path engine/Cargo.toml --example export -- 2305447.5 2524593.5 10 > qa/accuracy/data/v11.csv
	cd qa/accuracy && $(PYABS) score.py data/v11.csv data/v11.json

pages: ## One-time: switch GitHub Pages to deploy from GitHub Actions
	gh api -X POST "repos/{owner}/{repo}/pages" -f build_type=workflow || gh api -X PUT "repos/{owner}/{repo}/pages" -f build_type=workflow

deploy: check ## Test, commit, push, and watch the deploy (MSG="your message")
	git add -A
	git commit -m "$(MSG)" || echo "Nothing new to commit"
	git push
	sleep 5 && gh run watch --exit-status $$(gh run list --limit 1 --json databaseId --jq '.[0].databaseId')
	@$(MAKE) --no-print-directory url

pr: check ## Test, put your changes on a new branch and open a pull request (MSG="what changed")
	@branch="change-$$(date +%Y%m%d-%H%M%S)"; \
	git switch -c "$$branch" && git add -A && git commit -m "$(MSG)" && git push -u origin "$$branch" && \
	gh pr create --base main --title "$(MSG)" --body "Opened with make pr. QA checks run automatically." && \
	echo "Waiting for the QA checks on GitHub..." && gh pr checks --watch; \
	git switch main

url: ## Print the live site address
	@gh api "repos/{owner}/{repo}/pages" --jq .html_url

clean: ## Remove build output
	rm -rf pkg engine/target $(QA_DIR) qa/accuracy/data
