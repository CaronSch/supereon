//! World definitions. Everything specific to a kind of planet is data in `presets/*.json`.

use serde::{Deserialize, Serialize};

use crate::population::{Energy, Medium};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Preset {
    pub id: String,
    pub name: String,
    pub description: String,
    pub star: Star,
    pub orbit: Orbit,
    pub planet: Planet,
    pub solvent: Solvent,
    pub gases: Gases,
    pub geology: Geology,
    pub life: Life,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Star {
    /// Surface temperature in K.
    pub temperature_k: f32,
    /// Light arriving at the planet in W/m².
    pub flux: f32,
    /// Share of that light that photosynthesis can use, relative to sunlight.
    pub usable_light: f32,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Orbit {
    pub tidally_locked: bool,
    pub obliquity_deg: f32,
    /// Orbital cycle of the tilt.
    pub obliquity_swing_deg: f32,
    pub obliquity_period_kyr: f32,
    /// Orbital cycle of the yearly light, as a fraction of `star.flux`.
    pub flux_swing: f32,
    pub flux_period_kyr: f32,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Planet {
    /// Relative to Earth.
    pub gravity: f32,
    pub radius_km: f32,
    /// Share of the surface below sea level.
    pub liquid_fraction: f32,
    /// Height of the highest mountains and depth of the deepest trenches, in m.
    pub relief_m: f32,
    /// Heat moved from warm to cold latitudes, in W/m²/K (Earth: 0.6).
    pub heat_transport: f32,
    pub albedo: f32,
    pub ice_albedo: f32,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Solvent {
    pub name: String,
    pub freeze_k: f32,
    pub boil_k: f32,
    /// Rainfall at the reference temperature, in m per year.
    pub rain: f32,
}

impl Solvent {
    /// Kelvin per "degree" of a scale on which the solvent freezes at 0 and boils at 100.
    pub fn degree(&self) -> f32 {
        (self.boil_k - self.freeze_k) / 100.0
    }

    /// Temperature on that scale. For water it is °C.
    pub fn relative(&self, kelvin: f32) -> f32 {
        (kelvin - self.freeze_k) / self.degree()
    }
}

/// The global gas pool. Presets name each role; on Earth they are O₂, CO₂ and CH₄.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Gases {
    /// Released by oxygenic light users, needed by large and active bodies.
    pub oxidant: Gas,
    /// The carbon source of producers.
    pub carbon: Gas,
    /// Released by chemical metabolisms and by decay without oxidant.
    pub reduced: Gas,
    /// Infrared optical depth of everything else.
    pub background_opacity: f32,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Gas {
    pub name: String,
    /// Partial pressure at the start, in bar.
    pub bar: f64,
    /// Opacity added per e-fold of pressure above `opacity_bar`.
    pub opacity: f32,
    pub opacity_bar: f64,
}

/// Rates in Gt of carbon equivalent per year for an Earth-sized planet.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Geology {
    pub volcanic_carbon: f64,
    /// Share of sunlight that the smallest large eruption blocks; the largest block up to eight
    /// times as much. Cooling is harder to bear where the solvent is liquid in a narrow range.
    #[serde(default = "earthly_eruption_veil")]
    pub eruption_veil: f64,
    /// Volcanic gases that use up oxidant.
    pub volcanic_reductant: f64,
    /// Oxidant made without life, e.g. by sunlight in the upper atmosphere.
    pub oxidant_source: f64,
    /// Rock weathering that turns oxidant into carbon, at `oxidant_reference_bar`.
    pub oxidative_weathering: f64,
    pub oxidant_reference_bar: f64,
    /// Rock weathering that removes carbon, at `carbon_reference_bar` and the reference temperature.
    pub silicate_weathering: f64,
    pub carbon_reference_bar: f64,
    /// How much more carbon the oceans hold than the air.
    pub carbon_buffer: f64,
    /// Share of dead biomass that is buried for good.
    pub burial: f64,
    /// How long sunlight takes to destroy the reduced gas.
    pub reduced_lifetime_yr: f64,
    /// Share of the reduced gas that oxidant destroys per year and bar.
    pub reduced_burning: f64,
    /// Mean chemical energy at vents and in rocks, in kg C fixable per m² and year.
    pub chemical_energy: f32,
}

/// For worlds saved before presets had their own.
fn earthly_eruption_veil() -> f64 {
    0.03
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Life {
    /// Activation energy of metabolism in eV: how strongly warmth speeds up life.
    pub activation_ev: f32,
    /// Typical surface temperature, at which rocks weather at the rate given above.
    pub reference_k: f32,
    /// Best possible production of light users, in kg C per m² and year at Earth's mean light.
    pub productivity: f32,
    /// Oxidant pressures that allow bodies of many cells, life on land, and flight.
    pub multicellular_oxidant: f32,
    pub land_oxidant: f32,
    pub flight_oxidant: f32,
    /// Gas released per unit of carbon fixed by chemical metabolism: [oxidant, carbon, reduced].
    pub chemical_gases: [f64; 3],
    /// Energy sources that mutation can reach, with the chance per mutant.
    pub pathways: Vec<Pathway>,
    /// Chance per mutant of moving to another medium.
    pub medium_shift: f32,
    pub founders: Vec<Founder>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pathway {
    pub energy: Energy,
    pub chance: f32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Founder {
    pub energy: Energy,
    pub medium: Medium,
    pub log_mass: f32,
}

macro_rules! builtin {
    ($($name:literal),*) => {
        [$(include_str!(concat!("../../../presets/", $name, ".json"))),*]
    };
}

impl Preset {
    pub fn from_json(json: &str) -> Result<Self, serde_json::Error> {
        serde_json::from_str(json)
    }

    pub fn builtin() -> Vec<Self> {
        builtin![
            "earth",
            "archean",
            "tidally-locked",
            "ocean-world",
            "ammonia-water",
            "titan"
        ]
        .map(|json| Self::from_json(json).expect("built-in presets are valid"))
        .into()
    }

    pub fn find(id: &str) -> Option<Self> {
        Self::builtin().into_iter().find(|preset| preset.id == id)
    }
}
