//! Climate: a one-dimensional energy balance along the axis the light is symmetric about (latitude,
//! or distance from the point facing the star), then local corrections for each cell.

use rayon::prelude::*;
use serde::{Deserialize, Serialize};

use crate::{
    grid::Grid,
    math::{clamp, cos, exp, exp2, log, max, min, smoothstep},
    population::Medium,
    preset::Preset,
    terrain::Terrain,
};

/// Years between climate updates.
pub const CLIMATE_YEARS: u64 = 10_000;

const BANDS: usize = 64;
const STEFAN_BOLTZMANN: f64 = 5.67e-8;
const BOLTZMANN_EV: f32 = 8.617e-5;
/// Mean light on Earth in W/m², the unit of [`CellClimate::light`].
const EARTH_LIGHT: f32 = 1361.0 / 4.0;

/// Partial pressures in bar.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Air {
    pub oxidant: f64,
    pub carbon: f64,
    pub reduced: f64,
}

pub struct Climate {
    /// Mean temperature of each band, from one pole (or the dark side) to the other, in K.
    pub bands: Vec<f64>,
    /// What the cells feel; recomputed from `bands` by [`Climate::update_cells`].
    pub cells: Vec<CellClimate>,
}

/// The physical environment of a cell, constant between climate updates.
#[derive(Clone, Copy, Debug, Default)]
pub struct CellClimate {
    /// K, at the surface.
    pub temperature: f32,
    /// Metres of liquid per year.
    pub precipitation: f32,
    /// Light relative to Earth's mean.
    pub light: f32,
    /// Liquid surface is frozen over.
    pub frozen: bool,
    /// What populations in each medium feel, in K. Liquid under ice stays at its freezing point.
    pub felt: [f32; Medium::COUNT],
    /// Metabolic rate relative to the preset's reference temperature, per medium.
    pub pace: [f32; Medium::COUNT],
    /// Production that light allows in liquid and on land, and chemical energy, in kg C/m²/yr.
    pub supply: [f32; 3],
}

impl Climate {
    pub fn new(preset: &Preset, grid: &Grid, terrain: &Terrain, air: &Air) -> Self {
        let mut climate = Self {
            bands: vec![preset.life.reference_k as f64; BANDS],
            cells: vec![Default::default(); grid.len()],
        };
        for _ in 0..200 {
            climate.relax_bands(preset, air, 0, 0.0);
        }
        climate.update_cells(preset, grid, terrain);
        climate
    }

    /// Moves the band temperatures towards balance at `year`. `forcing` is extra heat in W/m².
    pub fn relax_bands(&mut self, preset: &Preset, air: &Air, year: u64, forcing: f64) {
        let (planet, orbit) = (&preset.planet, &preset.orbit);
        let cycle = |period_kyr: f32| {
            if period_kyr > 0.0 {
                sin_cycle(year as f64 / (period_kyr as f64 * 1000.0))
            } else {
                0.0
            }
        };
        let flux = preset.star.flux as f64 / 4.0
            * (1.0 + orbit.flux_swing as f64 * cycle(orbit.flux_period_kyr));
        let tilt = (orbit.obliquity_deg as f64
            + orbit.obliquity_swing_deg as f64 * cycle(orbit.obliquity_period_kyr))
        .to_radians();
        let gases = &preset.gases;
        let opacity = gases.background_opacity as f64
            + [
                (&gases.oxidant, air.oxidant),
                (&gases.carbon, air.carbon),
                (&gases.reduced, air.reduced),
            ]
            .iter()
            .filter(|(gas, _)| gas.opacity > 0.0)
            .map(|(gas, bar)| gas.opacity as f64 * log(1.0 + bar / gas.opacity_bar))
            .sum::<f64>();
        let escape = 1.0 / (1.0 + 0.75 * opacity);

        // One Newton step of absorbed - emitted + transport = 0: a tridiagonal system in the change.
        let width = 2.0 / BANDS as f64;
        let transport = |edge: usize| {
            let mu = edge as f64 * width - 1.0;
            planet.heat_transport as f64 * (1.0 - mu * mu) / (width * width)
        };
        let t = &mut self.bands;
        let (mut upper, mut right) = ([0.0; BANDS], [0.0; BANDS]);
        for i in 0..BANDS {
            let mu = (i as f64 + 0.5) * width - 1.0;
            let ice = smoothstep(2.0, -12.0, preset.solvent.relative(t[i] as f32)) as f64;
            let albedo = planet.albedo as f64 * (1.0 - ice) + planet.ice_albedo as f64 * ice;
            let absorbed =
                flux * light_share(mu, orbit.tidally_locked, tilt) * (1.0 - albedo) + forcing;
            let emitted = escape * STEFAN_BOLTZMANN * t[i] * t[i] * t[i] * t[i];
            let (below, above) = (transport(i), transport(i + 1));
            let from_below = if i > 0 {
                below * (t[i - 1] - t[i])
            } else {
                0.0
            };
            let from_above = if i + 1 < BANDS {
                above * (t[i + 1] - t[i])
            } else {
                0.0
            };
            let excess = absorbed - emitted + from_below + from_above;
            let diagonal = 4.0 * emitted / t[i] + below + above;
            // Thomas algorithm, forward sweep. The outer transports are zero at the poles.
            let pivot = diagonal - if i > 0 { below * upper[i - 1] } else { 0.0 };
            upper[i] = above / pivot;
            right[i] = (excess + if i > 0 { below * right[i - 1] } else { 0.0 }) / pivot;
        }
        let mut change = 0.0;
        for i in (0..BANDS).rev() {
            change = right[i]
                + if i + 1 < BANDS {
                    upper[i] * change
                } else {
                    0.0
                };
            // Half a step keeps the ice-albedo switch from flipping back and forth.
            t[i] += 0.5 * change;
        }
    }

    pub fn update_cells(&mut self, preset: &Preset, grid: &Grid, terrain: &Terrain) {
        let locked = preset.orbit.tidally_locked;
        let solvent = &preset.solvent;
        let life = &preset.life;
        let tilt = (preset.orbit.obliquity_deg as f64).to_radians();
        // Rates are normalised to the reference temperature.
        let pace = |kelvin: f32| {
            let exponent =
                life.activation_ev / BOLTZMANN_EV * (1.0 / life.reference_k - 1.0 / kelvin);
            exp2(exponent * std::f32::consts::LOG2_E)
        };
        self.cells
            .par_iter_mut()
            .with_min_len(256)
            .enumerate()
            .for_each(|(c, cell)| {
                let [x, y, _] = grid.positions[c];
                let mu = if locked { x } else { y };
                let at = clamp(
                    (mu + 1.0) * 0.5 * BANDS as f32 - 0.5,
                    0.0,
                    BANDS as f32 - 1.001,
                );
                let i = at as usize;
                let band = self.bands[i] as f32
                    + (self.bands[i + 1] - self.bands[i]) as f32 * (at - i as f32);
                let height = max(terrain.elevation[c], 0.0);
                let temperature = band
                    - 5.0 * solvent.degree() * (height / 1000.0) * min(preset.planet.gravity, 2.0);
                let degrees = solvent.relative(temperature);

                // Rain falls where warm air rises, and where moisture reaches.
                let rising = if locked {
                    0.2 + 1.2 * max(mu, 0.0)
                } else {
                    let latitude = mu.abs();
                    0.35 + 0.9 * exp2(-(latitude / 0.2) * (latitude / 0.2))
                        + 0.45 * exp2(-((latitude - 0.75) / 0.2) * ((latitude - 0.75) / 0.2))
                };
                let humidity = exp2(clamp((degrees - 15.0) / 12.0, -4.0, 1.5));
                let precipitation = solvent.rain * rising * humidity * terrain.derived.moisture[c];

                let frozen = degrees < -2.0;
                let light = light_share(mu as f64, locked, tilt) as f32 * preset.star.flux
                    / 4.0
                    / EARTH_LIGHT;
                let usable = light * preset.star.usable_light * life.productivity;
                let nutrients = terrain.nutrients[c];
                let liquid = terrain.derived.liquid_share[c];
                let wet = precipitation / (precipitation + 0.4 * solvent.rain);
                // Photosynthesis breaks down long before the solvent boils.
                let usable = usable * smoothstep(75.0, 55.0, degrees);
                let boiling = smoothstep(105.0, 95.0, degrees);
                let thawed = smoothstep(-15.0, 0.0, degrees);

                *cell = CellClimate {
                    temperature,
                    precipitation,
                    light,
                    frozen,
                    felt: [max(temperature, solvent.freeze_k), temperature, temperature],
                    pace: [
                        pace(max(temperature, solvent.freeze_k)),
                        pace(temperature),
                        pace(temperature),
                    ],
                    supply: [
                        usable * nutrients * liquid * if frozen { 0.03 } else { 1.0 },
                        if terrain.elevation[c] >= 0.0 {
                            usable * nutrients * (1.0 - liquid) * wet * thawed
                        } else {
                            0.0
                        },
                        preset.geology.chemical_energy * terrain.vents[c] * boiling,
                    ],
                };
            });
    }
}

/// Yearly mean light at `mu` (sine of latitude, or cosine of the angle from the point facing the
/// star) relative to the global mean.
fn light_share(mu: f64, locked: bool, tilt: f64) -> f64 {
    if locked {
        return if mu > 0.0 { 4.0 * mu } else { 0.0 };
    }
    // Legendre expansion of yearly mean insolation for a tilted planet.
    let p2 = |x: f64| 0.5 * (3.0 * x * x - 1.0);
    let p4 = |x: f64| (35.0 * x * x * x * x - 30.0 * x * x + 3.0) / 8.0;
    let axis = cos(tilt);
    1.0 - 5.0 / 8.0 * p2(axis) * p2(mu) - 9.0 / 64.0 * p4(axis) * p4(mu)
}

fn sin_cycle(turns: f64) -> f64 {
    crate::math::sin(std::f64::consts::TAU * (turns - turns.floor()))
}

/// Rock weathering speeds up with warmth and carbon, which holds temperature steady over millions
/// of years.
pub fn silicate_weathering(preset: &Preset, air: &Air, mean_temperature: f64) -> f64 {
    let geology = &preset.geology;
    let warmth = (mean_temperature - preset.life.reference_k as f64)
        / (14.0 * preset.solvent.degree() as f64);
    geology.silicate_weathering
        * crate::math::pow(air.carbon / geology.carbon_reference_bar, 0.4)
        * exp(warmth.clamp(-6.0, 6.0))
}
