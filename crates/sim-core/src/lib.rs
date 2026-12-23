//! A deterministic, population-level simulation of evolution on a planet.
//!
//! See `docs/ARCHITECTURE.md` for the rules that keep runs reproducible.

mod cause;
mod climate;
mod ecology;
mod events;
mod grid;
pub mod math;
mod metrics;
mod population;
mod preset;
mod rng;
mod snapshot;
mod species;
mod terrain;
mod world;

pub use cause::Cause;
pub use ecology::STEP_YEARS;
pub use events::{Action, Event, EventKind, LoggedAction};
pub use grid::Grid;
pub use metrics::{Biome, CellDetail, Metrics, RenderFrame};
pub use population::{Energy, Medium, SLOTS, Traits};
pub use preset::Preset;
pub use snapshot::SnapshotError;
pub use species::SpeciesRecord;
pub use world::World;
