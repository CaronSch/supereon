# Supereon

Watch life evolve on a planet over millions of years, in your browser.

![The globe of an Earth-like world after 51 million years](docs/images/globe.webp)

Pick one of six worlds, from an Earth-like planet to a methane moon like Titan, and let time run. Populations compete, hunt, spread, mutate and split into new species. They also change their world: once life evolves to make oxygen, it builds up in the air.

- **Look closer:** open a cell of the globe to see its creatures, drawn from the traits they evolved.
- **Follow the family tree:** every species shows what it descends from and, once extinct, why it died out.
- **Interfere:** drop an asteroid, see who survives, then rewind and try again.

![Creatures and plants in a shallow sea](docs/images/creatures.webp)

## Run it

You need macOS or Linux, [rustup](https://rustup.rs), [bun](https://bun.sh), [Node](https://nodejs.org) 23.6 or newer, and:

```sh
brew install just binaryen
cargo install wasm-bindgen-cli --version 0.2.130 --locked
```

Then:

```sh
git clone https://github.com/CaronSch/supereon.git
cd supereon
just dev
```

Open http://localhost:5173.

## How it works

The simulation is written in Rust and runs in the browser as multithreaded WebAssembly. Svelte and three.js draw the page. It simulates populations rather than individual animals, on a globe of 10,242 cells, in steps of 1,000 years. The same world and seed always give the same history.

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) describes the code, and the [original spec](evolution-sandbox-spec.md) explains the design.

## Licence

[MIT](LICENSE)
