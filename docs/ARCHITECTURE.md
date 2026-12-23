# Architecture

An evolution sandbox: a deterministic population-level simulation in Rust, drawn in the browser. `evolution-sandbox-spec.md` has the reasoning; this file describes the code.

```
crates/sim-core    simulation; no browser or GPU dependencies
crates/sim-cli     headless runner used by agents and the gates
crates/sim-wasm    wasm-bindgen wrapper that the web worker drives
web/src/sim        worker, scheduler, snapshot store, typed client (protocol.ts is the contract)
web/src/render     three.js views: planet/region (planet/), close-up creatures (ecosystem/)
web/src/ui         Svelte panels, timeline, tree of life; App.svelte wires everything together
presets/*.json     world definitions; data, not code
agents/            daemon, prompts and gates of the LLM feature loop
```

## Setup

macOS or Linux with [rustup](https://rustup.rs) (it installs the pinned nightly by itself), [bun](https://bun.sh), Node 23.6 or newer, `just`, binaryen (for `wasm-opt`) and the wasm-bindgen command line tool in the version that `crates/sim-wasm/Cargo.toml` names:

```
brew install just binaryen
cargo install wasm-bindgen-cli --version 0.2.130 --locked
```

Then `just dev`. The agent loop also needs `claude` or `omp`, logged in. The browser gates need Playwright's Chromium: `cd web && bunx playwright install chromium`.

## Commands

| Command | Use |
|---|---|
| `just check` | Formatting, lints, unit tests, type checks. Under 30 s. |
| `just wasm` | Build `sim-wasm` into `web/src/sim/pkg`. |
| `just dev` | Build the wasm package, then serve the page on http://localhost:5173. |
| `just daemon` | Run the agent daemon on http://localhost:5174. `just daemon omp` uses omp instead of Claude Code. |
| `just gates <base>` | Run every gate on the current branch, compared with `<base>`. |
| `cargo run --release -p sim-cli -- run --preset earth --seed 1 --myr 50 --level 3 --json` | Headless run. |

## Replay rules

A run is identified by (build, preset, seed, level, action log) and must be bit-identical on every machine, thread count and target.

- A step reads only the previous step's state and writes a second buffer.
- Random numbers come from ChaCha8 keyed by seed and purpose, with one stream per (step, cell).
- No `f32::exp`, `f64::powf` and friends: they call the platform's maths library. Use `sim_core::math`. Clippy enforces this.
- No `f32::min`/`max`: their result for ±0 may differ between targets. Use `math::min`/`math::max`.
- New species, joins and extinctions are applied in (cell, slot) order after the parallel part.
- Global totals are summed over cells in index order.
- User actions go through `World::act`, which logs them with their year. Replays read the log.
- Observers read the state and never change it.

## sim-core

`World` is the whole simulation:

```rust
World::new(preset: Preset, seed: u64, level: u32) -> World
world.step()                                  // 1,000 years
world.year() -> u64
world.act(Action::Asteroid { cell, diameter_km })   // applied at the start of the next step, logged
world.actions() -> &[LoggedAction]
world.replay_actions(&[LoggedAction])         // schedules logged actions that are still ahead
world.snapshot() -> Vec<u8>
World::from_snapshot(&[u8]) -> Result<World, SnapshotError>
world.state_hash() -> u64
world.metrics() -> Metrics
world.events() -> &[Event]                    // Event { seq, year, kind, code, text }
world.add_feature_event(id, title)            // hot reload marker in the timeline
world.fill_frame(&mut RenderFrame, watched: Option<u32>)
world.cell_detail(cell) -> CellDetail
world.species_tree() -> Vec<SpeciesRecord>
world.info() -> &Preset; world.grid() -> &Grid; world.elevation() -> &[f32]
Preset::builtin() -> Vec<Preset>              // presets/*.json, embedded at build time
Preset::from_json(&str) -> Result<Preset, _>
```

One step runs in this order: logged actions, climate (every 10 steps), then for every cell in parallel (`ecology.rs`) migration, the food web, local extinction, newcomers and mutants, and finally names for new species, the exchange of gases, the species census (every 10 steps) and the observers (every 1,000).

The food web works in *activity*, biomass times the local pace of life, so that warmth changes how fast things happen and how much biomass there is, but not who eats whom.

Every extinct species has a `cause` (`cause.rs`), and `Metrics::extinctions` counts all of them, including the short-lived ones that the tree forgets. Each population remembers how strained it was at its best; when it dies out in a cell, the cause is whatever has become worse the most since. A species' cause is the one behind most of the range that it lost and never regained, with older losses fading. Counting every local loss instead would blame whatever happens at the edges of ranges, where populations come and go all the time. Causes are saved in snapshots, so a rewind repeats them, but they never influence the world and are not part of the state hash.

All JSON uses camelCase and matches `web/src/sim/protocol.ts`.

Snapshots are a JSON header plus named little-endian arrays. Every header field has `#[serde(default)]`, and an array missing from an old snapshot takes its default, so new state must have a sensible default. Never rename a saved field or array.

## Browser

The page talks to one module worker through `SimClient` (`protocol.ts`). The worker owns the wasm instance and a rayon thread pool, runs only the steps that are due at the requested speed within a time budget, then copies a `Frame` out of wasm memory and posts it. Renderers and panels never touch wasm memory.

Snapshots go to the origin private file system every 10 Myr, tagged with the build id. Seeking loads the nearest earlier one and replays the action log. Rewind stops at the last code change.

Threads need cross-origin isolation, so the dev server sends COOP and COEP headers. Vite's own reload is off: the daemon tells the page when a merge is built, the page saves the world, reloads itself and carries on.

The ecosystem view is observation only. It samples creatures from `CellDetail` and never writes back.

## Long runs

Every preset has run for 1 Gyr on the full grid (seed 1, level 5) without a number that is not finite and with life throughout: `sim-cli run --preset <id> --seed 1 --level 5 --myr 1000 --every 10 --json`. Transitions that a preset starts with are not listed.

| Preset | Living species, peak / end | Temperature | Gases at the end, bar | Transitions |
|---|---|---|---|---|
| earth | 899 / 671 | 287.6 K | O₂ 0.29, CO₂ 3.5e-4 | land, many cells |
| archean | 542 / 427 | 284.3 K | O₂ 0.20 (from 1e-9), CO₂ 6.9e-3 | predation, oxygenic photosynthesis, many cells, land |
| tidally-locked | 1,990 / 1,755 | 281.6 K | O₂ 0.22, CO₂ 1.4e-2 | many cells, land |
| ocean-world | 346 / 319 | 282.0 K | O₂ 0.30, CO₂ 1.2e-4 | land, many cells |
| ammonia-water | 329 / 325 | 219.8 K | N₂O 8.8e-3, CO₂ 6.8e-4 | predation, oxygenic photosynthesis, many cells |
| titan | 35 / 35 | 96.8 K | H₂ 1.4e-3, CH₄ 0.47 | predation, land, many cells |

The small grid is no substitute for this. Its neighbouring cells differ more, so species stay less specialised and survive shocks that end all life on the full grid. Rerun the full grid after changing anything that shifts the climate quickly, above all for ammonia-water and titan. They have no ice-covered sea, which keeps a constant temperature and probably shelters life on the other worlds. One run takes about an hour on three threads.
