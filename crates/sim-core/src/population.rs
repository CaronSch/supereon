//! What lives in a cell: up to 32 populations, each with its own average traits.

use serde::{Deserialize, Serialize};
use serde_repr::{Deserialize_repr, Serialize_repr};

use crate::{
    cause::Primes,
    math::{clamp, exp10},
    preset::Preset,
    rng::Rng,
};

pub const SLOTS: usize = 32;

/// How a population gets its energy.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize_repr, Deserialize_repr)]
#[repr(u8)]
pub enum Energy {
    #[default]
    Chemical = 0,
    AnoxygenicLight = 1,
    OxygenicLight = 2,
    Prey = 3,
}

impl Energy {
    pub const COUNT: usize = 4;
    pub const ALL: [Self; Self::COUNT] = [
        Self::Chemical,
        Self::AnoxygenicLight,
        Self::OxygenicLight,
        Self::Prey,
    ];
}

/// Where a population lives.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize_repr, Deserialize_repr)]
#[repr(u8)]
pub enum Medium {
    #[default]
    Water = 0,
    Land = 1,
    Air = 2,
}

impl Medium {
    pub const COUNT: usize = 3;
    pub const ALL: [Self; Self::COUNT] = [Self::Water, Self::Land, Self::Air];
}

/// Average heritable traits of a population.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
#[repr(C)]
pub struct Traits {
    /// log10 body mass in kg.
    pub log_mass: f32,
    /// log10 (own mass / prey mass) the population hunts best.
    pub prey_ratio: f32,
    /// K.
    pub temp_optimum: f32,
    /// Width of the thermal niche in K.
    pub temp_tolerance: f32,
    /// Tolerance of the oxidant, 0..1.
    pub chem_tolerance: f32,
    /// log10 fraction of biomass that leaves the cell per step.
    pub dispersal: f32,
    /// Body-plan genes, 0..1; used for drawing only.
    pub segments: f32,
    pub symmetry: f32,
    pub limbs: f32,
    pub hue: f32,
}

pub const TRAITS: usize = 10;

struct Spec {
    /// Name of the array in snapshots. Never rename one.
    name: &'static str,
    low: f32,
    high: f32,
    /// Standard deviation of one mutation.
    step: f32,
    /// A change this large on its own makes a new species.
    species_gap: f32,
    /// `step`, `species_gap` and a width are in degrees of the solvent's scale, not in absolute units.
    thermal: bool,
}

#[rustfmt::skip]
const SPECS: [Spec; TRAITS] = [
    Spec { name: "logMass",       low: -15.0, high: 5.0,   step: 0.12, species_gap: 1.4,  thermal: false },
    Spec { name: "preyRatio",     low: -3.0,  high: 5.0,   step: 0.15, species_gap: 1.8,  thermal: false },
    Spec { name: "tempOptimum",   low: 20.0,  high: 800.0, step: 1.0,  species_gap: 12.0, thermal: true },
    Spec { name: "tempTolerance", low: 2.0,   high: 60.0,  step: 0.5,  species_gap: 10.0, thermal: true },
    Spec { name: "chemTolerance", low: 0.0,   high: 1.0,   step: 0.04, species_gap: 0.5,  thermal: false },
    Spec { name: "dispersal",     low: -3.0,  high: -1.3,  step: 0.1,  species_gap: 1.5,  thermal: false },
    Spec { name: "segments",      low: 0.0,   high: 1.0,   step: 0.03, species_gap: 1.0,  thermal: false },
    Spec { name: "symmetry",      low: 0.0,   high: 1.0,   step: 0.03, species_gap: 1.0,  thermal: false },
    Spec { name: "limbs",         low: 0.0,   high: 1.0,   step: 0.03, species_gap: 1.0,  thermal: false },
    Spec { name: "hue",           low: 0.0,   high: 1.0,   step: 0.03, species_gap: 1.0,  thermal: false },
];

/// [`SPECS`] scaled to a preset's solvent.
pub struct TraitScale {
    low: [f32; TRAITS],
    high: [f32; TRAITS],
    step: [f32; TRAITS],
    inverse_gap: [f32; TRAITS],
}

impl TraitScale {
    pub fn new(preset: &Preset) -> Self {
        let degree = preset.solvent.degree();
        let unit = |spec: &Spec| if spec.thermal { degree } else { 1.0 };
        let width = |spec: &Spec| {
            if spec.name == "tempTolerance" {
                degree
            } else {
                1.0
            }
        };
        Self {
            low: SPECS.each_ref().map(|s| s.low * width(s)),
            high: SPECS.each_ref().map(|s| s.high * width(s)),
            step: SPECS.each_ref().map(|s| s.step * unit(s)),
            inverse_gap: SPECS.each_ref().map(|s| 1.0 / (s.species_gap * unit(s))),
        }
    }

    pub fn mutate(&self, traits: &Traits, rng: &mut Rng) -> Traits {
        let old = traits.as_array();
        Traits::from_array(std::array::from_fn(|i| {
            clamp(
                old[i] + self.step[i] * rng.normal(),
                self.low[i],
                self.high[i],
            )
        }))
    }

    /// Squared distance in units of "far enough apart to be another species".
    pub fn distance2(&self, a: &Traits, b: &Traits) -> f32 {
        let (a, b) = (a.as_array(), b.as_array());
        let mut sum = 0.0;
        for i in 0..TRAITS {
            let d = (a[i] - b[i]) * self.inverse_gap[i];
            sum += d * d;
        }
        sum
    }
}

impl Traits {
    pub fn names() -> [&'static str; TRAITS] {
        SPECS.each_ref().map(|s| s.name)
    }

    #[inline(always)]
    pub fn as_array(&self) -> [f32; TRAITS] {
        [
            self.log_mass,
            self.prey_ratio,
            self.temp_optimum,
            self.temp_tolerance,
            self.chem_tolerance,
            self.dispersal,
            self.segments,
            self.symmetry,
            self.limbs,
            self.hue,
        ]
    }

    #[inline(always)]
    pub fn from_array(a: [f32; TRAITS]) -> Self {
        Self {
            log_mass: a[0],
            prey_ratio: a[1],
            temp_optimum: a[2],
            temp_tolerance: a[3],
            chem_tolerance: a[4],
            dispersal: a[5],
            segments: a[6],
            symmetry: a[7],
            limbs: a[8],
            hue: a[9],
        }
    }
}

/// Index into the table of living species. Freed handles are reused, so it is not a species id.
pub type Handle = u16;

/// A population whose species has not been named yet.
pub const UNNAMED: Handle = Handle::MAX;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
#[repr(C)]
pub struct Population {
    pub traits: Traits,
    /// kg C per m².
    pub biomass: f32,
    pub energy: Energy,
    pub medium: Medium,
}

impl Population {
    /// Biomass that moves to each open neighbour per step.
    #[inline(always)]
    pub fn emigrants(&self) -> f32 {
        self.biomass * exp10(self.traits.dispersal) * (1.0 / 6.0)
    }
}

/// Biomass that joins a population, with the biomass-weighted sum of its traits.
#[derive(Clone, Copy, Default)]
pub struct Arrivals {
    traits: [f32; TRAITS],
    biomass: f32,
}

impl Arrivals {
    #[inline(always)]
    pub fn add(&mut self, traits: &Traits, biomass: f32) {
        for (sum, x) in self.traits.iter_mut().zip(traits.as_array()) {
            *sum += x * biomass;
        }
        self.biomass += biomass;
    }

    #[inline(always)]
    pub fn join(&self, population: &mut Population) {
        if self.biomass <= 0.0 {
            return;
        }
        let total = population.biomass + self.biomass;
        let inverse = 1.0 / total;
        let mut traits = population.traits.as_array();
        for (own, sum) in traits.iter_mut().zip(self.traits) {
            *own = (*own * population.biomass + sum) * inverse;
        }
        population.traits = Traits::from_array(traits);
        population.biomass = total;
    }
}

#[derive(Clone)]
#[repr(C, align(64))]
pub struct Cell {
    pub species: [Handle; SLOTS],
    pub len: u32,
    /// Cached [`Population::emigrants`], read by the neighbours.
    pub emigrants: [f32; SLOTS],
    pub slots: [Population; SLOTS],
}

impl Default for Cell {
    fn default() -> Self {
        Self {
            species: [UNNAMED; SLOTS],
            len: 0,
            emigrants: [0.0; SLOTS],
            slots: [Population::default(); SLOTS],
        }
    }
}

impl Cell {
    #[inline(always)]
    pub fn len(&self) -> usize {
        // The mask tells the compiler that indexing below `len` stays in bounds.
        (self.len as usize).min(SLOTS)
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    pub fn iter(&self) -> impl Iterator<Item = (Handle, &Population)> {
        let n = self.len();
        self.species[..n].iter().copied().zip(&self.slots[..n])
    }

    pub fn find(&self, species: Handle) -> Option<usize> {
        self.iter().position(|(handle, _)| handle == species)
    }

    pub fn push(&mut self, species: Handle, population: Population) -> usize {
        let i = self.len();
        self.species[i] = species;
        self.slots[i] = population;
        self.emigrants[i] = population.emigrants();
        self.len += 1;
        i
    }

    pub fn remove(&mut self, slot: usize) {
        let last = self.len() - 1;
        self.species[slot] = self.species[last];
        self.slots[slot] = self.slots[last];
        self.emigrants[slot] = self.emigrants[last];
        self.species[last] = UNNAMED;
        self.len -= 1;
    }

    /// Removes populations without biomass.
    pub fn remove_empty(&mut self, primes: &mut Primes) {
        for slot in (0..self.len()).rev() {
            if self.slots[slot].biomass <= 0.0 {
                primes[slot] = primes[self.len() - 1];
                self.remove(slot);
            }
        }
    }
}
