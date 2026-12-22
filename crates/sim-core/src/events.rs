//! The world's timeline, user actions, and observers that notice when something interesting happens.

use serde::{Deserialize, Serialize};

use crate::{
    metrics::Metrics,
    population::{Energy, Medium},
};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EventKind {
    #[default]
    Transition,
    Impact,
    /// A large volcanic eruption that veils the sky.
    Eruption,
    MassExtinction,
    /// Something worth a new feature; forwarded to the agent daemon.
    Trigger,
    /// A new feature was loaded into the running world.
    Feature,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Event {
    pub seq: u32,
    pub year: u64,
    pub kind: EventKind,
    /// Machine-readable name.
    pub code: String,
    /// One sentence for people.
    pub text: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum Action {
    #[serde(rename_all = "camelCase")]
    Asteroid { cell: u32, diameter_km: f32 },
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoggedAction {
    /// The action takes effect at the start of the step that begins in this year.
    pub year: u64,
    pub action: Action,
}

/// Years between observations.
pub const OBSERVE_YEARS: u64 = 1_000_000;
/// Diversity is stuck when it changes by less than a tenth for this many observations.
const STAGNATION: usize = 50;
/// The same trigger does not fire again for this long.
const TRIGGER_PAUSE_YEARS: u64 = 100_000_000;

/// Watches the world between steps. Reads the state and never changes it.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Observers {
    /// Living species at the last observations, oldest first.
    diversity: Vec<u32>,
    /// Observations in a row at which land was open but empty.
    empty_land: u32,
    /// Year each trigger last fired.
    fired: Vec<(String, u64)>,
}

impl Observers {
    /// Returns events as (kind, code, text).
    pub fn observe(
        &mut self,
        m: &Metrics,
        land_open: bool,
        has_land: bool,
    ) -> Vec<(EventKind, String, String)> {
        let mut found = vec![];
        if let Some(&before) = self.diversity.last()
            && before >= 20
            && (m.living_species as f32) < 0.6 * before as f32
        {
            let text = format!(
                "Living species fell from {before} to {} within a million years.",
                m.living_species
            );
            found.push((EventKind::MassExtinction, "massExtinction".to_owned(), text));
        }
        self.diversity.push(m.living_species);
        if self.diversity.len() > STAGNATION {
            self.diversity.remove(0);
        }

        let mut trigger = |code: &str, text: String| {
            let last = self.fired.iter_mut().find(|(c, _)| c == code);
            match last {
                Some((_, year)) if m.year < *year + TRIGGER_PAUSE_YEARS => return,
                Some((_, year)) => *year = m.year,
                None => self.fired.push((code.to_owned(), m.year)),
            }
            found.push((EventKind::Trigger, code.to_owned(), text));
        };
        let (low, high) = self
            .diversity
            .iter()
            .fold((u32::MAX, 0), |(l, h), &d| (l.min(d), h.max(d)));
        if self.diversity.len() == STAGNATION
            && high > 0
            && (high - low) as f32 <= 0.1 * high as f32
        {
            trigger(
                "stagnantDiversity",
                format!(
                    "Diversity has stayed between {low} and {high} species for {STAGNATION} million years."
                ),
            );
        }
        let land_life = m.biomass_by_medium[Medium::Land as usize] > 0.0;
        self.empty_land = if has_land && land_open && !land_life {
            self.empty_land + 1
        } else {
            0
        };
        if self.empty_land as usize >= STAGNATION {
            trigger(
                "emptyLand",
                "Land could support life, but nothing has moved there for 50 million years."
                    .to_owned(),
            );
        }
        if m.biomass_by_medium[Medium::Air as usize] > 0.0 {
            trigger(
                "slowFliers",
                "Something flies, but it spreads over the planet no faster than what walks."
                    .to_owned(),
            );
        }
        if m.max_log_mass > 4.5 {
            trigger(
                "giantBodies",
                "Bodies have reached the largest size the model can describe.".to_owned(),
            );
        }
        if m.biomass_by_energy[Energy::Prey as usize] == 0.0 && m.year > 100_000_000 {
            trigger("noPredators", "Nothing eats anything else.".to_owned());
        }
        found
    }
}
