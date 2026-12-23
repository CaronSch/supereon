//! What the outside sees: world-level numbers, render frames and cell details.

use serde::Serialize;
use serde_repr::Serialize_repr;

use crate::{
    cause::Cause,
    math::exp10,
    population::{Energy, Medium, SLOTS, Traits},
    species::SpeciesRecord,
    world::World,
};

/// Carbon as a share of body mass.
const CARBON_SHARE: f32 = 0.1;

#[derive(Clone, Debug, Serialize)]
pub struct NamedGas {
    pub name: String,
    pub bar: f64,
}

/// World-level numbers; one line of `sim-cli run --json`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    pub year: u64,
    pub living_species: u32,
    pub total_species: u32,
    /// Species that ever died out, by [`Cause`].
    pub extinctions: [u32; Cause::COUNT],
    pub mean_richness: f32,
    pub occupied: f32,
    /// Gt C.
    pub biomass: f64,
    pub biomass_by_energy: [f64; Energy::COUNT],
    pub biomass_by_medium: [f64; Medium::COUNT],
    pub gases: [NamedGas; 3],
    pub mean_temperature: f32,
    pub ice_fraction: f32,
    pub max_log_mass: f32,
    pub transitions: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize_repr)]
#[repr(u8)]
pub enum Biome {
    DeepLiquid = 0,
    ShallowLiquid = 1,
    FrozenLiquid = 2,
    IceSheet = 3,
    ColdDesert = 4,
    Tundra = 5,
    ColdForest = 6,
    Grassland = 7,
    TemperateForest = 8,
    HotDesert = 9,
    Savanna = 10,
    Rainforest = 11,
    Scorched = 12,
}

/// Per-cell state for the renderer. Reused between frames.
#[derive(Default)]
pub struct RenderFrame {
    pub temperature: Vec<f32>,
    pub precipitation: Vec<f32>,
    /// kg C/m².
    pub biomass: Vec<f32>,
    pub richness: Vec<u8>,
    pub biome: Vec<u8>,
    /// Species id with the most biomass; 0 for none.
    pub dominant: Vec<u32>,
    pub dominant_hue: Vec<f32>,
    pub watched: Vec<f32>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PopulationDetail {
    pub species: u32,
    pub energy: Energy,
    pub medium: Medium,
    pub biomass: f32,
    /// Individuals per km².
    pub density: f32,
    pub traits: Traits,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CellDetail {
    pub cell: u32,
    pub year: u64,
    pub latitude: f32,
    pub longitude: f32,
    pub elevation: f32,
    pub temperature: f32,
    pub precipitation: f32,
    pub biome: Biome,
    pub light: f32,
    pub populations: Vec<PopulationDetail>,
}

impl World {
    pub fn metrics(&self) -> Metrics {
        let (mut energy, mut medium) = ([0.0f64; Energy::COUNT], [0.0f64; Medium::COUNT]);
        let (mut populations, mut occupied, mut frozen, mut largest) = (0, 0, 0, f32::NEG_INFINITY);
        for (c, cell) in self.cells.iter().enumerate() {
            occupied += usize::from(!cell.is_empty());
            populations += cell.len();
            frozen += usize::from(self.climate.cells[c].frozen);
            for (_, p) in cell.iter() {
                energy[p.energy as usize] += p.biomass as f64;
                medium[p.medium as usize] += p.biomass as f64;
                largest = crate::math::max(largest, p.traits.log_mass);
            }
        }
        let gt = self.cell_area / 1e12;
        let gases = &self.preset.gases;
        let named = |gas: &crate::preset::Gas, bar| NamedGas {
            name: gas.name.clone(),
            bar,
        };
        Metrics {
            year: self.year(),
            living_species: self.species.count() as u32,
            total_species: self.species.next_id - 1,
            extinctions: self.species.extinctions,
            mean_richness: populations as f32 / occupied.max(1) as f32,
            occupied: occupied as f32 / self.cells.len() as f32,
            biomass: energy.iter().sum::<f64>() * gt,
            biomass_by_energy: energy.map(|x| x * gt),
            biomass_by_medium: medium.map(|x| x * gt),
            gases: [
                named(&gases.oxidant, self.air.oxidant),
                named(&gases.carbon, self.air.carbon),
                named(&gases.reduced, self.air.reduced),
            ],
            mean_temperature: self.mean_temperature() as f32,
            ice_fraction: frozen as f32 / self.cells.len() as f32,
            max_log_mass: if occupied > 0 { largest } else { 0.0 },
            transitions: self.transitions.clone(),
        }
    }

    pub fn biome(&self, cell: usize) -> Biome {
        let climate = &self.climate.cells[cell];
        let height = self.terrain.elevation[cell];
        let degrees = self.preset.solvent.relative(climate.temperature);
        let rain = climate.precipitation / self.preset.solvent.rain;
        if height < 0.0 {
            return match () {
                _ if climate.frozen => Biome::FrozenLiquid,
                _ if height > -500.0 => Biome::ShallowLiquid,
                _ => Biome::DeepLiquid,
            };
        }
        match (degrees, rain) {
            (d, _) if d > 60.0 => Biome::Scorched,
            (d, r) if d < -12.0 && r > 0.02 => Biome::IceSheet,
            (d, _) if d < -12.0 => Biome::ColdDesert,
            (d, _) if d < 0.0 => Biome::Tundra,
            (d, r) if d < 8.0 => match r {
                _ if r < 0.1 => Biome::ColdDesert,
                _ if r < 0.2 => Biome::Grassland,
                _ => Biome::ColdForest,
            },
            (d, r) if d < 20.0 => match r {
                _ if r < 0.15 => Biome::HotDesert,
                _ if r < 0.4 => Biome::Grassland,
                _ => Biome::TemperateForest,
            },
            (_, r) if r < 0.3 => Biome::HotDesert,
            (_, r) if r < 1.0 => Biome::Savanna,
            _ => Biome::Rainforest,
        }
    }

    pub fn fill_frame(&self, frame: &mut RenderFrame, watched: Option<u32>) {
        let watched = watched.and_then(|id| self.species.handle_of(id));
        let n = self.cells.len();
        frame.temperature.clear();
        frame
            .temperature
            .extend(self.climate.cells.iter().map(|c| c.temperature));
        frame.precipitation.clear();
        frame
            .precipitation
            .extend(self.climate.cells.iter().map(|c| c.precipitation));
        frame.biome.clear();
        frame.biome.extend((0..n).map(|c| self.biome(c) as u8));
        frame.richness.clear();
        frame
            .richness
            .extend(self.cells.iter().map(|c| c.len() as u8));
        for column in [
            &mut frame.biomass,
            &mut frame.dominant_hue,
            &mut frame.watched,
        ] {
            column.clear();
            column.reserve(n);
        }
        frame.dominant.clear();
        for cell in &self.cells {
            let (mut sum, mut top, mut most, mut range) = (0.0, None, 0.0, 0.0);
            for (handle, p) in cell.iter() {
                sum += p.biomass;
                if p.biomass > most {
                    (top, most) = (Some((handle, p.traits.hue)), p.biomass);
                }
                if Some(handle) == watched {
                    range = p.biomass;
                }
            }
            frame.biomass.push(sum);
            frame.watched.push(range);
            frame
                .dominant
                .push(top.map_or(0, |(h, _)| self.species.id_of(h)));
            frame.dominant_hue.push(top.map_or(0.0, |(_, hue)| hue));
        }
    }

    pub fn cell_detail(&self, cell: u32) -> CellDetail {
        let c = cell as usize;
        let climate = &self.climate.cells[c];
        let (latitude, longitude) = self.grid.lat_lon(c);
        let mut populations = Vec::with_capacity(SLOTS);
        populations.extend(self.cells[c].iter().map(|(handle, p)| PopulationDetail {
            species: self.species.id_of(handle),
            energy: p.energy,
            medium: p.medium,
            biomass: p.biomass,
            density: p.biomass * 1e6 / (CARBON_SHARE * exp10(p.traits.log_mass)),
            traits: p.traits,
        }));
        populations.sort_by(|a, b| b.biomass.total_cmp(&a.biomass));
        CellDetail {
            cell,
            year: self.year(),
            latitude,
            longitude,
            elevation: self.terrain.elevation[c],
            temperature: climate.temperature,
            precipitation: climate.precipitation,
            biome: self.biome(c),
            light: climate.light,
            populations,
        }
    }

    /// Living species plus the extinct ones that were kept, by id.
    pub fn species_tree(&self) -> Vec<SpeciesRecord> {
        let mut all: Vec<_> = self
            .species
            .iter()
            .map(|(_, s)| s.clone())
            .chain(self.species.extinct.iter().cloned())
            .collect();
        all.sort_unstable_by_key(|s| s.id);
        all
    }
}
