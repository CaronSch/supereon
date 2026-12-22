# Evolution sandbox: recommended stack and proof-of-concept spec

**Recommendation:** write the simulation in Rust and compile it to WebAssembly, running in a Web Worker. Draw it with WebGPU. Use Svelte only for the UI panels. Don't use flux. The hardest part isn't raw speed. You can't simulate individual creatures over millions of years, so the design simulates **populations by default** and only creates individual creatures when you zoom all the way in.

## 1. Stack options compared

| Option | Verdict | Why |
|---|---|---|
| **Rust simulation → wasm in a Web Worker, multithreaded with `wasm-bindgen-rayon`** | ✅ Core | Close to native speed. It gives the same results every run for the same seed, so runs can be replayed. The **same code also runs natively**, which gives coding agents a headless simulator that can test a change in minutes on a small grid. That matters more for "fully agentic" development than anything else here. |
| **WebGPU renderer in TypeScript** (three.js `WebGPURenderer`, custom shaders in three.js's own shader language, TSL) | ✅ Rendering | Drawing is light: about 10k globe cells plus a few thousand creature instances. three.js falls back to WebGL2 on its own as long as shaders use TSL rather than raw WGSL, and LLMs write three.js well. |
| **Svelte / SvelteKit** | ✅ UI only (static single-page app, no server rendering) | Fine for panels, the timeline and the tree-of-life view. It never touches the performance-critical code. Plain Svelte with Vite works just as well. |
| **WebGPU compute for the simulation itself** | ❌ Not for evolution | Fastest option, but floating-point results can differ between GPUs, which breaks replay, and the headless runner would no longer test the same code. It could later drive visuals, such as close-up creature behaviour. |
| **C# (Unity, Godot, Blazor)** | ❌ | Unity can target WebGPU, but its browser builds are heavy and slow to iterate on. Godot 4 can't export C# projects to the web. Blazor interprets C# in the browser by default; compiling ahead of time is faster but makes builds slower and downloads larger. |
| **All-Rust with Bevy** | Possible alternative | One language end to end, but compiles are slow (fewer agent iterations per hour) and UI tooling is weaker. |
| **flux (`gattaca-com/flux`) on a Rust backend** | ❌ For this project | See below. |

**Why not flux.** Its README describes worker threads pinned to physical cores with Linux CPU affinity, shared-memory queues between processes, and timing based on the CPU cycle counter. None of that exists in browser wasm. It also targets a different kind of problem: low-latency event streaming. Evolution is a batch computation where every cell updates each step, and handling each organism as an event over millions of years isn't feasible in any framework. If you ever want a big native server that streams a world to the browser, the Rust simulation library can run there unchanged; flux could act as the transport layer at that point, not now.

## 2. Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI["Svelte UI: controls, tree of life"] --> W
    W["Sim worker: Rust wasm + rayon"] -- "copied render frames" --> R["WebGPU renderer"]
    R --> L2["Zoomed-in creatures"]
  end
  CLI["sim-cli: native headless runner"] --> Core
  W --> Core["sim-core crate"]
  UI -- "feature request" --> D["Local agent daemon"]
  D --> A["Coding agent in a git worktree"]
  A -- "gates pass, merge" --> HR["Hot reload + state migration"]
  HR --> W
```

```
crates/sim-core    simulation code; no browser or GPU dependencies
crates/sim-cli     sim-cli run --preset earth --seed 1 --myr 500 --json  (used by agents and the gates)
crates/sim-wasm    wasm-bindgen wrapper for the worker: step(n), snapshot(), render_frame()
web/               Svelte + three.js WebGPU front end
presets/*.json     world definitions (data, not code)
agents/            daemon, prompts and gate scripts for the LLM loop
justfile           `just check` must finish in under 30 s
```

Rules that keep replays exact:

- Double-buffer each step: every cell reads only last step's state.
- Give each cell its own random-number stream, seeded from (seed, step, cell). Results then don't depend on the thread count. Use a generator that is the same on every platform, such as ChaCha8, not `SmallRng`, which differs between 64-bit native and wasm.
- Use the `libm` crate for maths functions, with its default `arch` feature turned off, so the native and wasm builds use the same code.
- Apply species-level events (new species, extinctions) in sorted order.
- Add up global totals (atmosphere, biomass) in fixed cell order. Floating-point sums change with the order, so a plain parallel sum would break replay.
- Log user actions, such as a triggered asteroid, with their simulation time, and replay them from the log.

These rules apply within one build of the simulation. After each batch of steps, the worker copies what the renderer needs into a separate frame buffer, so the renderer never reads a step in progress.

Multithreaded wasm needs the page to send two "cross-origin isolation" headers (COOP and COEP) and needs nightly Rust. Both are trivial during development.

## 3. Simulation model

**Planet.** A geodesic sphere of 10,242 roughly hexagonal cells (subdivision level 5). Terrain and sea level are generated once per world. Each cell stores: elevation, land or liquid, temperature, precipitation, nutrients and solvent availability. Biomes are classified from temperature and rainfall, generalised to whatever liquid the world uses.

**Atmosphere.** One global pool holds O₂, CO₂ and CH₄ (or each preset's equivalents). Every way of getting energy uses up and releases gases in proportion to the biomass turned over. Respiration and decay reverse most of what photosynthesis does; a small fixed share of dead biomass is buried, and that share is what leaves oxygen behind. Volcanic gases and rock weathering remove oxygen and add CO₂ at rates set by the preset. Living things change the atmosphere, the atmosphere changes the climate, and the climate changes selection. With that loop, an Archean world can produce its own Great Oxidation Event without it being scripted.

**World presets** are data files. Each one sets: the star (luminosity and spectrum), the orbit, whether one side always faces the star, gravity, the atmosphere, the liquid and the temperature range where it stays liquid, which metabolic pathways mutation can reach, and an Arrhenius temperature factor, so cold worlds evolve more slowly.

| Preset | Key features |
|---|---|
| Earth-like | Water, O₂, oxygen-producing photosynthesis |
| Archean Earth | No oxygen; methane-producing microbes; oxygen-producing photosynthesis can evolve |
| Tidally locked M-dwarf world | Permanent day and night sides; life mostly in the twilight band between them |
| Super-Earth ocean world | High gravity, deep oceans, life mostly in water |
| Cold ammonia–water world | Narrow liquid range, slow metabolism (speculative) |
| Titan-like methane/ethane world | Very slow life chemistry (highly speculative) |

**Genome.** A fixed-length vector of traits that converts into a body and behaviour: log body mass, how it gets energy (light, chemicals or prey), what it eats (relative to its own size), temperature optimum and tolerance, chemical tolerance, living medium (water, land or air), dispersal, and body-plan genes used only for drawing (segments, symmetry, limbs, colour). Each population (one species in one cell) keeps its own average traits, so the same species can adapt differently in warm and cold places. Life-history traits come from body mass by standard scaling rules: metabolic rate per unit of biomass falls as $M^{-1/4}$, and generation time grows as $\tau \propto M^{1/4} e^{E/kT}$.

**One ecology step** has two parts. First, each cell balances its own populations. Biomass $B$ in each species slot follows

$$\frac{dB}{dt} = B\,(\varepsilon I_s - m_s(T)) - \text{predation}$$

- **Intake $I_s$ is shared.** Each cell has a fixed yearly budget of light, nutrients and chemical energy, split between the species that use it. The more biomass there is, the less each unit gets, and that is what limits growth.
- **Predation is one flow.** What predators eat is exactly what their prey lose. Predators keep the fraction $\varepsilon$ of it.

Many species go through thousands of generations in one 1,000-year step, so the step doesn't follow their booms and busts. It solves for the balanced population levels, starting from the last step's values and using a fixed number of damped iterations. Each cell holds up to 32 species slots; when it's full, the weakest species dies out locally. Species interact only within a body-size window, which keeps the number of species pairs per cell small.

Second, populations spread. Each one sends a small fraction of its biomass, set by its dispersal trait, to the neighbouring cells. Arrivals of a species already there mix into its average traits, weighted by biomass; others take a free slot or compete for one.

Fitness isn't a hand-written formula. It's simply each population's growth rate per unit of biomass in its environment.

**Evolution**, using the adaptive-dynamics approach:

- **Mutations:** simulating every mutation is impossible, since microbes have astronomically many. Instead, each population tries a random number of mutants per step, drawn from a Poisson distribution with mean $\lambda_0 (\tau_0/\tau)^{1/4}$. Short generations and warm worlds still evolve faster, but over a compressed range. Start with $\lambda_0 = 0.02$ and $\tau_0$ = 1 year, then tune. Each mutant is the parent's traits plus Gaussian noise. It takes hold only if a small number of them would grow among the current residents.
- **Speciation:** a successful mutant normally just shifts its population's average traits. Once that average is far enough from the traits the species started with, the population becomes a new species in the family tree, or joins a sister species that is already close enough. Changing category, such as energy source or living medium, is a rare separate mutation that always starts a new species with a little of the parent's biomass.
- **Major transitions** (multicellularity, moving onto land, flight) are unlocked by trait thresholds plus world conditions. Large bodies, for example, need enough oxygen.

**Events:** asteroid impacts, triggered by you.

## 4. Time scaling

Simulation time is a 64-bit count of years. Each layer of the model runs on its own step size:

| Layer | Step | Contents |
|---|---|---|
| Climate | 10 kyr | Temperature and rain from sunlight (by latitude and tilt, or by distance from the point facing the star on a locked world), greenhouse gases and orbital cycles |
| Ecology and evolution | 1 kyr | Section 3 |
| Individual creatures (close-up zoom only) | 1/60 s | Visual creatures only |

The speed control runs from 1 kyr/s up to the fastest the machine can sustain, plus pause and single-step. The scheduler runs only the steps that are due at the chosen speed, within a fixed time budget, and shows the **speed actually achieved**.

Rough throughput estimate, to be measured natively in milestone 1 and in the browser in milestone 2: about 330k species-slot updates per step, run in parallel, comes to roughly 100–300 steps per second on an 8-thread laptop. That's 100–300 kyr/s, or 1 Gyr in about 1–3 hours. If the browser falls short, use fewer cells or species slots.

**Rewind:** save a full snapshot to browser disk storage every 10 Myr, about 20 MB each, or 2 GB per Gyr. Because runs are reproducible, scrubbing back means "load the snapshot and replay to the target". At the estimated speed, the worst case is a 33–100 s wait. Rewind reaches back to the last time a new feature was loaded, because new code would replay the past differently.

## 5. Zoom levels

| Zoom | Scale | Shows | Speed limit |
|---|---|---|---|
| Planet | Globe | Biomes, most common species, overlays (O₂, biomass, diversity) | Full speed |
| Region | About 1,000 km | Cell detail, each species' range, migration | Up to about 10 kyr/s |
| Ecosystem | About 1 km | **Creatures created on the spot:** sampled from the cell's population mix, with procedural meshes built from body-plan genes, and simple behaviours (flocking, grazing, predation) | Creatures move in real time; the planet's clock is paused |
| Tree of life | Not a map | The family tree, coloured by trait, linked to the timeline | — |

The ecosystem view is **observation only** in the PoC. The population model stays the single source of truth, so zooming in can't change history.

## 6. The LLM feature loop

```mermaid
flowchart LR
  T["Trigger"] --> I["Coding agent in a worktree"]
  I --> G["Gates"]
  G -- pass --> M["Merge + hot reload"]
  G -- fail --> I
  M --> T
```

1. **Triggers** come from observers inside the simulation. Examples: diversity stuck for 50 Myr; an empty niche nobody fills; a trait crossing a threshold the model doesn't handle (a "flight" trait, but nothing that uses it); a regular schedule; or your own backlog. The browser sends the trigger to a small local daemon, which runs one agent session at a time.
2. **Coding agent:** works on its own branch. It reads a compact `sim-cli --json` report of the current state, plus `docs/ARCHITECTURE.md` and the backlog, and picks one feature. It first commits an automated acceptance check for that feature, then edits the Rust or web code directly. New saved fields need default values, so older snapshots still load.
3. **Gates.** Agents can't edit these; protect `agents/gates/`, or they'll weaken their own tests:
   - `cargo test` and `cargo clippy` pass;
   - the feature's acceptance check fails on the old code and passes on the new code;
   - the native and wasm builds give the same state hash for the same seed;
   - simulation steps per second don't drop below a set floor;
   - 50 Myr headless runs on every preset, on a small 642-cell grid, produce no NaN values, life survives, and diversity stays within a sane range (roughly 1–3 minutes for all six at the estimated speed);
   - a snapshot saved by the previous build loads and keeps running;
   - Playwright screenshot checks of each zoom level.
4. **Hot reload:** after the merge and build, the daemon tells the page. The page saves a snapshot of the running world, reloads itself with the new code, migrates the state, resumes and saves a fresh snapshot. This covers both simulation and UI changes. Vite's automatic reload is turned off (`server.hmr: false` and `server.ws: false`), so a merge can't reload the page before the world is saved. The new feature shows up in the in-game timeline. The simulation keeps running while the agent works; the reload itself is a short pause.

## 7. PoC milestones and "done" criteria

1. **`sim-core` and `sim-cli`:** Earth preset, grid, climate, populations, mutation, speciation, JSON metrics, and a first native steps/s figure.
2. **Browser:** wasm worker, globe rendering, time controls, rewind from snapshots, and steps/s measured in the browser, which settles the grid size.
3. **More world:** tree-of-life view, the other five presets, asteroid impacts.
4. **Close-up zoom:** created-on-the-spot creatures, at least 500 at 60 fps.
5. **Agent loop:** daemon, gates, hot reload.

The PoC is done when:

- all 6 presets run 1 Gyr headless on the full grid without NaN values, and life survives;
- the planet view runs at 100 kyr/s or faster;
- the Earth preset peaks at 100 or more living species;
- replays within a build are bit-identical;
- one feature has gone through the agent loop with no human input and been hot-reloaded into a running world.
