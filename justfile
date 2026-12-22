set shell := ["bash", "-euo", "pipefail", "-c"]

default:
    @just --list

# Formatting, lints, unit tests and type checks. Must finish in under 30 s.
check:
    cargo fmt --all --check
    cargo clippy --workspace --all-targets --quiet -- -D warnings
    cargo test --workspace --quiet
    just wasm
    cd web && bun install --frozen-lockfile --silent && bun run check
    web/node_modules/.bin/tsc -p agents/tsconfig.json
    node --test "agents/**/*.test.ts"

# Build the wasm simulation into web/src/sim/pkg.
wasm:
    bash crates/sim-wasm/build.sh

# Serve the page on http://localhost:5173.
dev:
    just wasm
    cd web && bun install --frozen-lockfile --silent && bun run dev

# Run the agent daemon on http://localhost:5174, with the coding agent "claude" or "omp".
daemon agent="claude":
    node agents/daemon.ts --agent {{agent}}

# Run every gate on the current branch, compared with the commit it started from.
gates base:
    node agents/gates/run.ts --base {{base}}
