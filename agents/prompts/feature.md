You are adding one small feature to a running evolution sandbox. Nobody will answer questions, so decide for yourself. Your work is judged by automatic gates, then merged and loaded into the player's live world.

# Task

{task}

# Read first

- `{runDir}/trigger.json`: what the observer saw in the player's world, with its preset, seed and metrics.
- `{runDir}/report.ndjson`: the same preset and seed run just now on the small grid with the current code, one line of metrics every few Myr.
- `docs/ARCHITECTURE.md`: structure, commands and the replay rules.
- `docs/BACKLOG.md`: ideas that already have a size and an observable effect.

Pick ONE feature that answers the task and fits in a single session. Prefer a change in the simulation with an effect that `sim-cli --json` shows. A trigger may be answered by a backlog item or by an idea of your own; do not build two.

# Order of work

1. Choose a slug and write `agents/acceptance/<slug>.sh`, an executable check of the feature.
   - It runs from the repo root with `bash agents/acceptance/<slug>.sh`; exit code 0 means the feature works.
   - It must fail on the code as it is now, because the feature is missing, and pass once the feature is there.
   - It must be deterministic and take well under 2 minutes. Normally it runs `cargo run --release --quiet -p sim-cli -- ... --json` on level 3 and compares numbers with `jq`.
   - Test the effect that a player would notice, not that some name exists in the source.
   - Run it and see it fail for the right reason.
2. Commit that file alone. It must be the only file in the first commit, and you may not change it afterwards.
3. Build the feature. Add a unit test where it can catch a real mistake.
4. Run `just wasm` and `just check`, and your acceptance check, until all pass.
5. If the feature came from `docs/BACKLOG.md`, remove it there. Update `docs/ARCHITECTURE.md` if what it says is no longer true.
6. Commit everything.
7. Write `{runDir}/feature.json`: `{"title": "...", "summary": "..."}`. The title is at most 50 characters and appears on the player's timeline. The summary is one plain sentence that says what is different in the world now.

# Rules

- Follow the replay rules in `docs/ARCHITECTURE.md`. The native and wasm builds must stay bit-identical, whatever the number of threads.
- The player's world was saved by the old code. Every new saved field or array needs a default that keeps an old world sensible. Never rename a saved one.
- The shapes in `web/src/sim/protocol.ts` mirror the Rust types. Change both together, and only add to them.
- Do not touch anything in `agents/` except your own acceptance check, nor `clippy.toml`, `rust-toolchain.toml`, `web/playwright.config.ts` or existing files in `web/e2e/`. New specs are welcome.
- Do not weaken or delete existing tests to get past them.
- Keep the simulation fast: losing more than a fifth of its steps per second fails the gates.
- Life must survive 50 Myr on every preset, with a reasonable number of species.
- Do not push, switch branches or change git history. Do not use the network, except for `cargo` and `bun install` fetching packages.
- Write small, plain code in the style of the code around it. No leftover options, stubs or debug output.
