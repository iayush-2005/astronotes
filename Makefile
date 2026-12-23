# AstroNotes v2 — one command per step. Run `make help` to list them.
SHELL      := /bin/bash
PY         ?= .venv/bin/python
QA_DIR     := .qa-assets
WASM       := engine/target/wasm32-unknown-unknown/release/astronotes_engine.wasm
WB_VERSION := $(shell grep -A1 'name = "wasm-bindgen"$$' engine/Cargo.lock | grep version | cut -d'"' -f2)
MSG        ?= Update AstroNotes
PYABS      := $(if $(filter /%,$(PY)),$(PY),$(if $(findstring /,$(PY)),$(CURDIR)/$(PY),$(PY)))

.PHONY: release ai-check help setup install dev wasm build serve test typecheck licenses fixture qa-assets qa check accuracy pages deploy pr url clean worker-install worker-dev worker-check worker-deploy worker-key

help: ## List the commands
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-10s %s\n", $$1, $$2}'

setup: ## One-time: Rust WebAssembly target, wasm-bindgen, Python test tools, npm packages
	rustup target add wasm32-unknown-unknown
	cargo install wasm-bindgen-cli --version $(WB_VERSION) --locked
	python3 -m venv .venv
	$(PY) -m pip install -q --upgrade pip playwright numpy
	$(PY) -m pip install -q pyerfa astronomy-engine || echo "Note: accuracy tools did not install; only 'make accuracy' needs them."
	$(PY) -m playwright install --with-deps chromium || $(PY) -m playwright install chromium
	$(MAKE) --no-print-directory install
	@echo "Setup done. Check: wasm-bindgen --version && node --version"

install: ## Install the exact npm packages from package-lock.json
	npm ci

node_modules: package-lock.json
	npm ci
	@touch node_modules

dev: node_modules wasm ## Dev server with hot reload at http://localhost:8000 (Ctrl+C to stop)
	npm run dev

wasm: ## Compile the Rust engine to WebAssembly into public/pkg/
	cargo build --manifest-path engine/Cargo.toml --target wasm32-unknown-unknown --release
	wasm-bindgen --target web --out-dir public/pkg $(WASM)

build: node_modules wasm ## Production build into dist/ (what GitHub Pages serves)
	npm run build

serve: build ## Build, then serve dist/ at http://localhost:8000 exactly as it will go live
	@echo "Open http://localhost:8000  (Ctrl+C to stop)"
	npm run preview

typecheck: node_modules ## TypeScript type check
	npm run typecheck

licenses: build ## Fail if a package in the built site is not permissively licensed
	npm run licenses

fixture: ## Regenerate the Rust↔TypeScript parity fixture after changing the engine
	cargo run -q --release --manifest-path engine/Cargo.toml --example dump > qa/engine_fixture.txt

test: node_modules ## Rust tests + TypeScript tests (engine parity, markdown, XSS) + sync tests
	cargo test --manifest-path engine/Cargo.toml --release
	@cargo run -q --release --manifest-path engine/Cargo.toml --example dump | diff -q - qa/engine_fixture.txt >/dev/null \
	  || (echo "Rust engine changed: run 'make fixture' and commit qa/engine_fixture.txt"; exit 1)
	npm test

qa-assets:
	@mkdir -p $(QA_DIR)
	@test -f $(QA_DIR)/axe/package/axe.min.js || (cd $(QA_DIR) && npm pack -q axe-core@4.14.1 && mkdir -p axe && tar xzf axe-core-4.14.1.tgz -C axe)
	@test -f $(QA_DIR)/k19/package/dist/katex.min.js || (cd $(QA_DIR) && npm pack -q katex@0.19.1 && mkdir -p k19 && tar xzf katex-0.19.1.tgz -C k19)

qa: qa-assets build ## Run the browser QA suite against dist/
	$(PY) qa/qa_suite.py $(QA_DIR)/k19/package/dist $(QA_DIR)/axe/package/axe.min.js

check: typecheck test licenses qa ## Everything CI runs before a deploy

accuracy: ## Re-run the accuracy validation (about a minute)
	mkdir -p qa/accuracy/data
	cd qa/accuracy && $(PYABS) reference.py
	cargo run -q --release --manifest-path engine/Cargo.toml --example export -- 2305447.5 2524593.5 10 > qa/accuracy/data/v11.csv
	cd qa/accuracy && $(PYABS) score.py data/v11.csv data/v11.json

pages: ## One-time: switch GitHub Pages to deploy from GitHub Actions
	gh api -X POST "repos/{owner}/{repo}/pages" -f build_type=workflow || gh api -X PUT "repos/{owner}/{repo}/pages" -f build_type=workflow

deploy: check ## Admin only (main is protected): test, commit, push, watch the deploy (MSG="message")
	git add -A
	git commit -m "$(MSG)" || echo "Nothing new to commit"
	git push
	sleep 5 && gh run watch --exit-status $$(gh run list --limit 1 --json databaseId --jq '.[0].databaseId')
	@$(MAKE) --no-print-directory url

pr: check ## Test, put your changes on a new branch and open a pull request (MSG="what changed")
	@cur=$$(git branch --show-current); \
	if [ "$$cur" = "main" ]; then branch="change-$$(date +%Y%m%d-%H%M%S)"; git switch -c "$$branch" || exit 1; else branch="$$cur"; fi; \
	git add -A && (git commit -m "$(MSG)" || echo "Nothing new to commit") && git push -u origin "$$branch" && \
	url=$$(gh pr view "$$branch" --json url --jq .url 2>/dev/null || gh pr create --base main --head "$$branch" --title "$(MSG)" --body "Opened with make pr. QA checks run automatically.") && \
	echo "Pull request: $$url" && echo "Waiting for GitHub to start the QA checks..." && \
	for i in 1 2 3 4 5 6 7 8 9 10 11 12; do sleep 10; gh pr checks "$$url" >/dev/null 2>&1; [ $$? -ne 1 ] && break; done; \
	gh pr checks "$$url" --watch --interval 20 || echo "Checks did not all pass (or the network dropped): see $$url"; \
	echo ""; echo "To merge after review:  gh pr merge $$url --squash --delete-branch && git switch main && git pull"

worker-install: ## NASA Worker: install Cloudflare's wrangler tool (in worker/)
	cd worker && npm ci

worker-dev: worker-install ## NASA Worker: run it locally at http://localhost:8787 (Ctrl+C to stop)
	cd worker && WRANGLER_SEND_METRICS=false npx wrangler dev --port 8787

worker-check: worker-install ## NASA Worker: build it exactly as Cloudflare will, without deploying
	cd worker && WRANGLER_SEND_METRICS=false npx wrangler deploy --dry-run --outdir .wrangler-check

worker-key: worker-install ## NASA Worker: store your NASA key as a secret on Cloudflare (asks for it)
	cd worker && WRANGLER_SEND_METRICS=false npx wrangler secret put NASA_KEY

worker-deploy: worker-install ## NASA Worker: deploy to Cloudflare (needs: npx wrangler login, once)
	cd worker && WRANGLER_SEND_METRICS=false npx wrangler deploy

url: ## Print the live site address
	@gh api "repos/{owner}/{repo}/pages" --jq .html_url

clean: ## Remove build output
	rm -rf dist public/pkg pkg engine/target $(QA_DIR) qa/accuracy/data

# AI search with the real model (all-MiniLM-L6-v2): downloads ~23 MB from Hugging Face once into .ai-cache/,
# then checks that questions in plain words find the right notes, and prints every score.
ai-check:
	npx vitest run --config vitest.ai.config.ts --silent=false

# After the v2.0 pull request is merged: tag main and publish the GitHub release, with the notes
# from docs/whats-new-2.0.md. Refuses to run off main, with local changes, or if the tag exists.
VERSION := $(shell node -p "require('./package.json').version")
release: ## Publish GitHub release v$(VERSION) from main (after merging)
	@test "$$(git branch --show-current)" = main || { echo "Switch to main first: git switch main && git pull"; exit 1; }
	@git fetch -q origin && test -z "$$(git status --porcelain)" && test "$$(git rev-parse HEAD)" = "$$(git rev-parse origin/main)" || { echo "main must be clean and up to date: git pull"; exit 1; }
	@! git rev-parse -q --verify "refs/tags/v$(VERSION)" >/dev/null || { echo "v$(VERSION) is already tagged."; exit 1; }
	gh release create "v$(VERSION)" --target main --title "AstroNotes $(VERSION)" --notes-file docs/whats-new-2.0.md --latest
	@echo "Released: https://github.com/iayush-2005/astronotes/releases/tag/v$(VERSION)"
