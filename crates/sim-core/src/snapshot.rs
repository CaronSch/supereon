//! Saved worlds and state hashes.
//!
//! A snapshot is `MAGIC`, the length of a JSON header, the header, then named arrays of
//! little-endian 32-bit words. Header fields and arrays that an older build did not write take
//! default values, so new state only needs a sensible default. Never rename a field or an array.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::{
    cause::{Cause, Decline, Prime, padded},
    climate::Air,
    events::{Event, LoggedAction, Observers},
    grid::Grid,
    population::{Cell, Energy, Medium, Population, SLOTS, TRAITS, Traits},
    preset::Preset,
    species::{SpeciesRecord, SpeciesTable},
    terrain::{Derived, Terrain},
    world::{Parts, World},
};

const MAGIC: &[u8; 8] = b"EONSNAP1";
/// The two words of each population's [`Prime`].
const PRIME_ARRAYS: [&str; 2] = ["primeFlow", "primeStrain"];

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Header {
    preset: Preset,
    seed: u64,
    level: u32,
    step: u64,
    bands: Vec<f64>,
    air: Air,
    dimming: f64,
    living: Vec<Option<SpeciesRecord>>,
    extinct: Vec<SpeciesRecord>,
    next_id: u32,
    declines: Vec<Decline>,
    #[serde(deserialize_with = "padded")]
    extinctions: [u32; Cause::COUNT],
    events: Vec<Event>,
    transitions: Vec<String>,
    actions: Vec<LoggedAction>,
    observers: Observers,
    /// Name and length in words of each array, in file order.
    arrays: Vec<(String, u32)>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum SnapshotError {
    NotASnapshot,
    Truncated,
    Header(String),
    /// The named array does not match the grid or the number of populations.
    Array(&'static str),
}

impl std::fmt::Display for SnapshotError {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            Self::NotASnapshot => write!(f, "this is not a snapshot"),
            Self::Truncated => write!(f, "the snapshot is cut short"),
            Self::Header(error) => write!(f, "the snapshot header is unreadable: {error}"),
            Self::Array(name) => write!(f, "the snapshot array `{name}` does not fit the world"),
        }
    }
}

impl std::error::Error for SnapshotError {}

impl World {
    pub fn snapshot(&self) -> Vec<u8> {
        let populations = || self.cells.iter().flat_map(Cell::iter);
        let count: usize = self.cells.iter().map(Cell::len).sum();
        let mut arrays: Vec<(String, u32)> = vec![];
        let mut data: Vec<u8> =
            Vec::with_capacity(4 * (self.cells.len() * 4 + count * (TRAITS + 5)));
        let mut array = |name: &str, words: &mut dyn Iterator<Item = u32>| {
            let start = data.len();
            data.extend(words.flat_map(u32::to_le_bytes));
            arrays.push((name.to_owned(), ((data.len() - start) / 4) as u32));
        };
        array(
            "elevation",
            &mut self.terrain.elevation.iter().map(|x| x.to_bits()),
        );
        array(
            "nutrients",
            &mut self.terrain.nutrients.iter().map(|x| x.to_bits()),
        );
        array("vents", &mut self.terrain.vents.iter().map(|x| x.to_bits()));
        array("populations", &mut self.cells.iter().map(|c| c.len));
        array("species", &mut populations().map(|(h, _)| h as u32));
        array(
            "biomass",
            &mut populations().map(|(_, p)| p.biomass.to_bits()),
        );
        array(
            "wayOfLife",
            &mut populations().map(|(_, p)| p.energy as u32 | (p.medium as u32) << 8),
        );
        for (i, name) in Traits::names().into_iter().enumerate() {
            array(
                name,
                &mut populations().map(|(_, p)| p.traits.as_array()[i].to_bits()),
            );
        }
        for (i, name) in PRIME_ARRAYS.into_iter().enumerate() {
            let primes = self
                .cells
                .iter()
                .zip(&self.primes)
                .flat_map(|(c, primes)| &primes[..c.len()]);
            array(name, &mut primes.map(|prime| prime.to_words()[i]));
        }
        let header = Header {
            preset: self.preset.clone(),
            seed: self.seed,
            level: self.grid.level,
            step: self.step,
            bands: self.climate.bands.clone(),
            air: self.air,
            dimming: self.dust,
            living: self.species.living.clone(),
            extinct: self.species.extinct.clone(),
            next_id: self.species.next_id,
            declines: self.species.declines.clone(),
            extinctions: self.species.extinctions,
            events: self.events.clone(),
            transitions: self.transitions.clone(),
            actions: self.actions.clone(),
            observers: self.observers.clone(),
            arrays,
        };
        let header = serde_json::to_vec(&header).expect("the header has no unserialisable values");
        let mut out = Vec::with_capacity(12 + header.len() + data.len());
        out.extend(MAGIC);
        out.extend((header.len() as u32).to_le_bytes());
        out.extend(header);
        out.extend(data);
        out
    }

    pub fn from_snapshot(bytes: &[u8]) -> Result<Self, SnapshotError> {
        let rest = bytes
            .strip_prefix(MAGIC)
            .ok_or(SnapshotError::NotASnapshot)?;
        let (length, rest) = rest.split_first_chunk().ok_or(SnapshotError::Truncated)?;
        let (header, mut data) = rest
            .split_at_checked(u32::from_le_bytes(*length) as usize)
            .ok_or(SnapshotError::Truncated)?;
        let header: Header =
            serde_json::from_slice(header).map_err(|e| SnapshotError::Header(e.to_string()))?;
        if !Grid::LEVELS.contains(&header.level) {
            return Err(SnapshotError::Header(format!(
                "grid level {}",
                header.level
            )));
        }
        let mut arrays = HashMap::new();
        for (name, words) in &header.arrays {
            let (array, after) = data
                .split_at_checked(*words as usize * 4)
                .ok_or(SnapshotError::Truncated)?;
            arrays.insert(name.as_str(), array);
            data = after;
        }
        // An array's words, or `default` repeated when the build that saved it did not have it.
        let words = |name: &'static str, length: usize, default: u32| match arrays.get(name) {
            None => Ok(vec![default; length]),
            Some(array) if array.len() == length * 4 => Ok(array
                .as_chunks()
                .0
                .iter()
                .map(|&bytes| u32::from_le_bytes(bytes))
                .collect()),
            Some(_) => Err(SnapshotError::Array(name)),
        };
        let floats = |name, length, default: f32| -> Result<Vec<f32>, SnapshotError> {
            Ok(words(name, length, default.to_bits())?
                .into_iter()
                .map(f32::from_bits)
                .collect())
        };

        let grid = Grid::new(header.level);
        let elevation = floats("elevation", grid.len(), 0.0)?;
        let terrain = Terrain {
            nutrients: floats("nutrients", grid.len(), 0.6)?,
            vents: floats("vents", grid.len(), 1.0)?,
            derived: Derived::new(&grid, &elevation),
            elevation,
        };
        let lengths = words("populations", grid.len(), 0)?;
        if lengths.iter().any(|&n| n as usize > SLOTS) {
            return Err(SnapshotError::Array("populations"));
        }
        let count = lengths.iter().map(|&n| n as usize).sum();
        let species = words("species", count, 0)?;
        if species
            .iter()
            .any(|&h| !matches!(header.living.get(h as usize), Some(Some(_))))
        {
            return Err(SnapshotError::Array("species"));
        }
        let biomass = floats("biomass", count, 0.0)?;
        let way_of_life = words("wayOfLife", count, 0)?;
        let defaults = Traits {
            temp_optimum: 288.0,
            temp_tolerance: 15.0,
            dispersal: -2.5,
            ..Default::default()
        }
        .as_array();
        let mut traits = Vec::with_capacity(TRAITS);
        for (name, default) in Traits::names().into_iter().zip(defaults) {
            traits.push(floats(name, count, default)?);
        }
        let [prime_flow, prime_strain] = PRIME_ARRAYS.map(|name| words(name, count, 0));
        let (prime_flow, prime_strain) = (prime_flow?, prime_strain?);
        let mut cells = vec![Cell::default(); grid.len()];
        let mut primes = vec![[Prime::default(); SLOTS]; grid.len()];
        let mut i = 0;
        for ((cell, primes), &n) in cells.iter_mut().zip(&mut primes).zip(&lengths) {
            for _ in 0..n {
                let population = Population {
                    traits: Traits::from_array(std::array::from_fn(|t| traits[t][i])),
                    biomass: biomass[i],
                    energy: Energy::ALL[(way_of_life[i] & 0xff) as usize % Energy::COUNT],
                    medium: Medium::ALL[(way_of_life[i] >> 8 & 0xff) as usize % Medium::COUNT],
                };
                let slot = cell.push(species[i] as u16, population);
                primes[slot] = Prime::from_words([prime_flow[i], prime_strain[i]]);
                i += 1;
            }
        }
        let mut declines = header.declines;
        declines.resize(header.living.len(), Decline::default());
        let origins = header
            .living
            .iter()
            .map(|s| s.as_ref().map_or_else(Traits::default, |s| s.traits))
            .collect();
        let parts = Parts {
            preset: header.preset,
            seed: header.seed,
            step: header.step,
            terrain,
            bands: header.bands,
            air: header.air,
            cells,
            primes,
            species: SpeciesTable {
                living: header.living,
                extinct: header.extinct,
                next_id: header.next_id,
                declines,
                extinctions: header.extinctions,
                origins,
            },
            events: header.events,
            transitions: header.transitions,
            actions: header.actions,
            observers: header.observers,
            dust: header.dimming,
        };
        Ok(Self::from_parts(parts, grid))
    }

    /// Hash of everything that influences the future of the world.
    pub fn state_hash(&self) -> u64 {
        let mut hash = Hash(0xcbf2_9ce4_8422_2325);
        hash.add(self.step);
        for x in self.climate.bands.iter().chain([
            &self.air.oxidant,
            &self.air.carbon,
            &self.air.reduced,
            &self.dust,
        ]) {
            hash.add(x.to_bits());
        }
        for cell in &self.cells {
            hash.add(cell.len as u64);
            for (handle, p) in cell.iter() {
                hash.add(
                    handle as u64
                        | (p.energy as u64) << 16
                        | (p.medium as u64) << 24
                        | (p.biomass.to_bits() as u64) << 32,
                );
                for [a, b] in p.traits.as_array().as_chunks().0 {
                    hash.add(a.to_bits() as u64 | (b.to_bits() as u64) << 32);
                }
            }
        }
        for (handle, species) in self.species.iter() {
            hash.add(handle as u64 | (species.id as u64) << 32);
        }
        hash.0
    }
}

/// FNV-1a over 64-bit words, with a shift so that high bits reach the low ones.
struct Hash(u64);

impl Hash {
    fn add(&mut self, word: u64) {
        self.0 = (self.0 ^ word).wrapping_mul(0x0000_0100_0000_01b3);
        self.0 ^= self.0 >> 29;
    }
}
