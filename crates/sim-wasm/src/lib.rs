//! What the web worker sees of `sim-core`. Structured data crosses as JSON, arrays as copies.

use js_sys::{Float32Array, Uint8Array, Uint32Array};
use serde::Serialize;
use sim_core::{Action, Preset, RenderFrame, World};
use wasm_bindgen::prelude::*;

#[cfg(target_arch = "wasm32")]
pub use wasm_bindgen_rayon::init_thread_pool;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = console, js_name = error)]
    fn console_error(message: &str);
}

/// Without this a panic is only "unreachable executed", with no message.
#[wasm_bindgen(start)]
fn start() {
    std::panic::set_hook(Box::new(|info| console_error(&info.to_string())));
}

fn json(value: &(impl Serialize + ?Sized)) -> Result<String, JsError> {
    Ok(serde_json::to_string(value)?)
}

/// The part of a preset the page shows; `PresetInfo` in `protocol.ts`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PresetInfo<'a> {
    id: &'a str,
    name: &'a str,
    description: &'a str,
    star_temperature: f32,
    tidally_locked: bool,
    gravity: f32,
    solvent: SolventInfo<'a>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SolventInfo<'a> {
    name: &'a str,
    freeze_k: f32,
    boil_k: f32,
}

impl<'a> From<&'a Preset> for PresetInfo<'a> {
    fn from(preset: &'a Preset) -> Self {
        Self {
            id: &preset.id,
            name: &preset.name,
            description: &preset.description,
            star_temperature: preset.star.temperature_k,
            tidally_locked: preset.orbit.tidally_locked,
            gravity: preset.planet.gravity,
            solvent: SolventInfo {
                name: &preset.solvent.name,
                freeze_k: preset.solvent.freeze_k,
                boil_k: preset.solvent.boil_k,
            },
        }
    }
}

/// The built-in presets as a JSON array of `PresetInfo`.
#[wasm_bindgen]
pub fn presets() -> Result<String, JsError> {
    json(
        &Preset::builtin()
            .iter()
            .map(PresetInfo::from)
            .collect::<Vec<_>>(),
    )
}

#[wasm_bindgen]
pub struct Simulation {
    world: World,
    frame: RenderFrame,
}

impl From<World> for Simulation {
    fn from(world: World) -> Self {
        Self {
            world,
            frame: RenderFrame::default(),
        }
    }
}

#[wasm_bindgen]
impl Simulation {
    /// `preset` is the id of a built-in preset or a whole preset as JSON.
    #[wasm_bindgen(constructor)]
    pub fn new(preset: &str, seed: f64, level: u32) -> Result<Self, JsError> {
        let preset = if preset.starts_with('{') {
            Preset::from_json(preset)?
        } else {
            Preset::builtin()
                .into_iter()
                .find(|known| known.id == preset)
                .ok_or_else(|| JsError::new(&format!("There is no world type called {preset}")))?
        };
        Ok(World::new(preset, seed as u64, level).into())
    }

    #[wasm_bindgen(js_name = fromSnapshot)]
    pub fn from_snapshot(bytes: &[u8]) -> Result<Self, JsError> {
        Ok(World::from_snapshot(bytes)?.into())
    }

    pub fn snapshot(&self) -> Uint8Array {
        Uint8Array::from(self.world.snapshot().as_slice())
    }

    pub fn step(&mut self, steps: u32) {
        for _ in 0..steps {
            self.world.step();
        }
    }

    pub fn asteroid(&mut self, cell: u32, diameter_km: f32) {
        self.world.act(Action::Asteroid { cell, diameter_km });
    }

    /// The action log as JSON, for `replay_actions`.
    pub fn actions(&self) -> Result<String, JsError> {
        json(self.world.actions())
    }

    #[wasm_bindgen(js_name = replayActions)]
    pub fn replay_actions(&mut self, actions: &str) -> Result<(), JsError> {
        self.world
            .replay_actions(&serde_json::from_str::<Vec<_>>(actions)?);
        Ok(())
    }

    #[wasm_bindgen(js_name = addFeatureEvent)]
    pub fn add_feature_event(&mut self, id: &str, title: &str) {
        self.world.add_feature_event(id, title);
    }

    #[wasm_bindgen(getter)]
    pub fn year(&self) -> f64 {
        self.world.year() as f64
    }

    #[wasm_bindgen(getter)]
    pub fn seed(&self) -> f64 {
        self.world.seed() as f64
    }

    #[wasm_bindgen(getter)]
    pub fn level(&self) -> u32 {
        self.world.level()
    }

    #[wasm_bindgen(getter, js_name = cellCount)]
    pub fn cell_count(&self) -> usize {
        self.world.elevation().len()
    }

    /// `seq` of the newest event, 0 when there is none.
    #[wasm_bindgen(getter, js_name = lastEvent)]
    pub fn last_event(&self) -> f64 {
        self.world
            .events()
            .last()
            .map_or(0.0, |event| event.seq as f64)
    }

    #[wasm_bindgen(js_name = eventsAfter)]
    pub fn events_after(&self, seq: f64) -> Result<String, JsError> {
        let events = self.world.events();
        json(&events[events.partition_point(|event| event.seq as f64 <= seq)..])
    }

    /// Hex, like `sim-cli hash`.
    #[wasm_bindgen(js_name = stateHash)]
    pub fn state_hash(&self) -> String {
        format!("{:016x}", self.world.state_hash())
    }

    #[wasm_bindgen(js_name = presetInfo)]
    pub fn preset_info(&self) -> Result<String, JsError> {
        json(&PresetInfo::from(self.world.info()))
    }

    pub fn metrics(&self) -> Result<String, JsError> {
        json(&self.world.metrics())
    }

    #[wasm_bindgen(js_name = cellDetail)]
    pub fn cell_detail(&self, cell: u32) -> Result<String, JsError> {
        json(&self.world.cell_detail(cell))
    }

    #[wasm_bindgen(js_name = speciesTree)]
    pub fn species_tree(&self) -> Result<String, JsError> {
        json(&self.world.species_tree())
    }

    /// xyz per cell.
    pub fn positions(&self) -> Float32Array {
        Float32Array::from(self.world.grid().positions.as_flattened())
    }

    pub fn neighbours(&self) -> Uint32Array {
        Uint32Array::from(self.world.grid().neighbours.as_flattened())
    }

    pub fn elevation(&self) -> Float32Array {
        Float32Array::from(self.world.elevation())
    }

    /// Refreshes the arrays below.
    #[wasm_bindgen(js_name = renderFrame)]
    pub fn render_frame(&mut self, watched: Option<u32>) {
        self.world.fill_frame(&mut self.frame, watched);
    }

    pub fn temperature(&self) -> Float32Array {
        Float32Array::from(self.frame.temperature.as_slice())
    }

    pub fn precipitation(&self) -> Float32Array {
        Float32Array::from(self.frame.precipitation.as_slice())
    }

    pub fn biomass(&self) -> Float32Array {
        Float32Array::from(self.frame.biomass.as_slice())
    }

    pub fn richness(&self) -> Uint8Array {
        Uint8Array::from(self.frame.richness.as_slice())
    }

    pub fn biome(&self) -> Uint8Array {
        Uint8Array::from(self.frame.biome.as_slice())
    }

    pub fn dominant(&self) -> Uint32Array {
        Uint32Array::from(self.frame.dominant.as_slice())
    }

    #[wasm_bindgen(js_name = dominantHue)]
    pub fn dominant_hue(&self) -> Float32Array {
        Float32Array::from(self.frame.dominant_hue.as_slice())
    }

    pub fn watched(&self) -> Float32Array {
        Float32Array::from(self.frame.watched.as_slice())
    }
}
