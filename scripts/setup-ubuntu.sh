#!/usr/bin/env bash
# One-time setup for AstroNotes on Ubuntu 22.04 / 24.04. Safe to re-run.
set -euo pipefail

echo "==> System packages"
sudo apt update
sudo apt install -y build-essential pkg-config libssl-dev curl wget git python3 python3-venv python3-pip nodejs npm

echo "==> GitHub CLI (official apt repository)"
if ! command -v gh >/dev/null; then
  sudo mkdir -p -m 755 /etc/apt/keyrings
  wget -qO- https://cli.github.com/packages/githubcli-archive-keyring.gpg | sudo tee /etc/apt/keyrings/githubcli-archive-keyring.gpg >/dev/null
  sudo chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" | sudo tee /etc/apt/sources.list.d/github-cli.list >/dev/null
  sudo apt update && sudo apt install -y gh
fi

echo "==> Rust (rustup)"
if ! command -v cargo >/dev/null; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
fi
source "$HOME/.cargo/env"

echo "==> Zed editor"
command -v zed >/dev/null || curl -f https://zed.dev/install.sh | sh

echo "==> Project tools (WebAssembly target, wasm-bindgen, Playwright)"
make setup

echo "Done. Next: gh auth login, then: zed ."
