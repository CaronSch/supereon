//! The whole simulation: owns the state and advances it one step at a time.

use rayon::prelude::*;

use crate::{
    cause::{Cause, Prime, Primes},
    climate::{Air, CLIMATE_YEARS, Climate, silicate_weathering},
    ecology::{Changes, Conditions, Context, Flows, Naming, SINGLE_CELL, STEP_YEARS, step_cell},
    events::{Action, Event, EventKind, LoggedAction, OBSERVE_YEARS, Observers},
    grid::Grid,
    math::{exp2, max, min},
    population::{Arrivals, Cell, Energy, Medium, Population, SLOTS, TraitScale, Traits},
    preset::{Founder, Preset},
    rng::{Purpose, Rng},
    species::SpeciesTable,
    terrain::Terrain,
};

/// Cells per parallel task.
const CHUNK: usize = 24;
/// 1 Gt of carbon equivalent, as pressure on an Earth-sized planet.
const BAR_PER_GT: f64 = 4.7e-7;
/// A joining population must be this close to a sister species, in units of squared species gaps.
const SISTER_DISTANCE2: f32 = 1.0;
/// Share of dead biomass that ends up as reduced gas when there is no oxidant.
const FERMENTED: f64 = 0.03;
/// Large eruptions per Myr for each Gt C per year that a planet's volcanoes release; on Earth one
/// every five Myr.
const ERUPTIONS_PER_MYR: f64 = 1.25;
/// An eruption releases as much carbon as the planet's volcanoes do in this many years, per unit
/// of its veil.
const ERUPTION_CARBON_YEARS: f64 = 5e5;

pub struct World {
    pub(crate) preset: Preset,
    pub(crate) seed: u64,
    pub(crate) step: u64,
    pub(crate) grid: Grid,
    pub(crate) terrain: Terrain,
    pub(crate) climate: Climate,
    pub(crate) air: Air,
    pub(crate) cells: Vec<Cell>,
    pub(crate) primes: Vec<Primes>,
    pub(crate) species: SpeciesTable,
    pub(crate) events: Vec<Event>,
    pub(crate) transitions: Vec<String>,
    pub(crate) actions: Vec<LoggedAction>,
    pub(crate) observers: Observers,
    /// Share of sunlight blocked in the wake of impacts and eruptions.
    pub(crate) dust: f64,
    /// m².
    pub(crate) cell_area: f64,
    next_cells: Vec<Cell>,
    flows: Vec<Flows>,
    scale: TraitScale,
    rng: Rng,
}

/// State that a snapshot restores; the rest is derived from it.
pub(crate) struct Parts {
    pub preset: Preset,
    pub seed: u64,
    pub step: u64,
    pub terrain: Terrain,
    pub bands: Vec<f64>,
    pub air: Air,
    pub cells: Vec<Cell>,
    pub primes: Vec<Primes>,
    pub species: SpeciesTable,
    pub events: Vec<Event>,
    pub transitions: Vec<String>,
    pub actions: Vec<LoggedAction>,
    pub observers: Observers,
    pub dust: f64,
}

impl World {
    pub fn new(preset: Preset, seed: u64, level: u32) -> Self {
        let grid = Grid::new(level);
        let terrain = Terrain::new(&grid, &preset, seed);
        let gases = &preset.gases;
        let air = Air {
            oxidant: gases.oxidant.bar,
            carbon: gases.carbon.bar,
            reduced: gases.reduced.bar,
        };
        let mut world = Self::from_parts(
            Parts {
                seed,
                step: 0,
                terrain,
                bands: Climate::initial_bands(&preset, &air),
                air,
                cells: vec![Cell::default(); grid.len()],
                primes: vec![[Prime::default(); SLOTS]; grid.len()],
                species: SpeciesTable::new(),
                events: vec![],
                transitions: vec![],
                actions: vec![],
                observers: Observers::default(),
                dust: 0.0,
                preset,
            },
            grid,
        );
        for founder in world.preset.life.founders.clone() {
            world.found(&founder);
        }
        world.census();
        world
    }

    pub(crate) fn from_parts(parts: Parts, grid: Grid) -> Self {
        // Climate was last updated at the start of the step that led here.
        let last_update =
            (parts.step * STEP_YEARS).saturating_sub(1) / CLIMATE_YEARS * CLIMATE_YEARS;
        let climate = Climate::new(
            parts.bands,
            &parts.preset,
            &grid,
            &parts.terrain,
            last_update,
        );
        let radius = parts.preset.planet.radius_km as f64 * 1000.0;
        Self {
            seed: parts.seed,
            step: parts.step,
            terrain: parts.terrain,
            climate,
            air: parts.air,
            next_cells: vec![Cell::default(); grid.len()],
            flows: vec![Flows::default(); grid.len()],
            cells: parts.cells,
            primes: parts.primes,
            species: parts.species,
            events: parts.events,
            transitions: parts.transitions,
            actions: parts.actions,
            observers: parts.observers,
            dust: parts.dust,
            cell_area: 4.0 * std::f64::consts::PI * radius * radius / grid.len() as f64,
            scale: TraitScale::new(&parts.preset),
            rng: Rng::new(parts.seed, Purpose::Evolution),
            preset: parts.preset,
            grid,
        }
    }

    pub fn year(&self) -> u64 {
        self.step * STEP_YEARS
    }

    pub fn seed(&self) -> u64 {
        self.seed
    }

    pub fn level(&self) -> u32 {
        self.grid.level
    }

    pub fn info(&self) -> &Preset {
        &self.preset
    }

    pub fn grid(&self) -> &Grid {
        &self.grid
    }

    pub fn elevation(&self) -> &[f32] {
        &self.terrain.elevation
    }

    pub fn events(&self) -> &[Event] {
        &self.events
    }

    pub fn actions(&self) -> &[LoggedAction] {
        &self.actions
    }

    /// Logs an action; it takes effect at the start of the next step. Acting in the past starts a
    /// new timeline, so actions scheduled for later are dropped.
    pub fn act(&mut self, action: Action) {
        let year = self.year();
        self.actions.retain(|a| a.year <= year);
        self.actions.push(LoggedAction { year, action });
    }

    /// Takes over everything that is still ahead from a complete action log, e.g. after loading a
    /// snapshot.
    pub fn replay_actions(&mut self, log: &[LoggedAction]) {
        let year = self.year();
        self.actions.retain(|a| a.year < year);
        self.actions.extend(log.iter().filter(|a| a.year >= year));
    }

    pub fn add_feature_event(&mut self, id: &str, title: &str) {
        self.record(EventKind::Feature, id.to_owned(), title.to_owned());
    }

    fn record(&mut self, kind: EventKind, code: String, text: String) {
        let seq = self.events.last().map_or(1, |e| e.seq + 1);
        self.events.push(Event {
            seq,
            year: self.year(),
            kind,
            code,
            text,
        });
    }

    pub(crate) fn mean_temperature(&self) -> f64 {
        self.climate.bands.iter().sum::<f64>() / self.climate.bands.len() as f64
    }

    /// Advances the world by 1,000 years.
    pub fn step(&mut self) {
        let year = self.year();
        for i in 0..self.actions.len() {
            if self.actions[i].year == year {
                let Action::Asteroid { cell, diameter_km } = self.actions[i].action;
                self.impact(cell, diameter_km);
            }
        }
        if year.is_multiple_of(CLIMATE_YEARS) {
            self.erupt();
            let dust = std::mem::take(&mut self.dust);
            self.climate
                .relax_bands(&self.preset, &self.air, year, dust);
            self.climate
                .update_cells(&self.preset, &self.grid, &self.terrain, year);
            // Dust settles within years. What lingers, and fades, is the disturbed climate.
            self.dust = 0.6 * dust;
        }

        let context = Context {
            grid: &self.grid,
            terrain: &self.terrain.derived,
            climate: &self.climate.cells,
            conditions: Conditions::new(&self.preset, &self.air),
            scale: &self.scale,
            preset: &self.preset,
            origins: &self.species.origins,
            rng: &self.rng,
            step: self.step,
            rarity: 10_242.0 / self.cells.len() as f64,
        };
        let old = &self.cells;
        let changes: Vec<Changes> = self
            .next_cells
            .par_chunks_mut(CHUNK)
            .zip(self.flows.par_chunks_mut(CHUNK))
            .zip(self.primes.par_chunks_mut(CHUNK))
            .enumerate()
            // Small tasks, so that no step waits for a slow core to finish a big one.
            .with_max_len(1)
            .map_init(
                || vec![0; context.origins.len()],
                |slot_of, (chunk, ((cells, flows), primes))| {
                    let mut changes = Changes::default();
                    for (i, ((cell, flow), primes)) in
                        cells.iter_mut().zip(flows).zip(primes).enumerate()
                    {
                        let index = chunk * CHUNK + i;
                        *flow =
                            step_cell(&context, index, old, cell, primes, slot_of, &mut changes);
                    }
                    changes
                },
            )
            .collect();
        std::mem::swap(&mut self.cells, &mut self.next_cells);
        self.step += 1;

        for &(species, cause) in changes.iter().flat_map(|c| &c.losses) {
            self.species.declines[species as usize].lose(cause);
        }
        for naming in changes.iter().flat_map(|c| &c.namings) {
            self.name_species(naming);
        }
        for naming in changes.iter().flat_map(|c| &c.namings) {
            let cell = naming.cell as usize;
            self.cells[cell].remove_empty(&mut self.primes[cell]);
        }
        self.exchange_gases();
        if self.year().is_multiple_of(CLIMATE_YEARS) {
            self.census();
        }
        if self.year().is_multiple_of(OBSERVE_YEARS) {
            self.observe();
        }
    }

    /// Gives a population that drifted away from its species, or changed its way of life, a name.
    /// Slots must not move while others wait for a name, so a population that ends here is only
    /// emptied.
    fn name_species(&mut self, naming: &Naming) {
        let (cell, slot) = (naming.cell as usize, naming.slot as usize);
        let p = self.cells[cell].slots[slot];
        let parent = self.species.get(naming.parent);
        let (parent_id, grandparent_id) = (parent.id, parent.parent);
        let sister = (!naming.new_way_of_life)
            .then(|| {
                self.species
                    .iter()
                    .filter(|(h, s)| {
                        *h != naming.parent
                            && s.energy == p.energy
                            && s.medium == p.medium
                            && (s.parent == parent_id
                                || s.id == grandparent_id
                                || s.parent == grandparent_id)
                    })
                    .map(|(h, s)| (h, self.scale.distance2(&s.traits, &p.traits)))
                    .filter(|&(_, d)| d < SISTER_DISTANCE2)
                    .min_by(|a, b| a.1.total_cmp(&b.1).then(a.0.cmp(&b.0)))
                    .map(|(h, _)| h)
            })
            .flatten();
        let name = sister.or_else(|| {
            let biomass = p.biomass as f64 * self.cell_area / 1e12;
            let handle = self.species.add(parent_id, self.year(), &p, biomass);
            if handle.is_some() {
                self.note_transition(&p);
            }
            handle
        });
        if !naming.new_way_of_life && name.is_some() {
            self.species.declines[naming.parent as usize].lose(Cause::Evolved);
        }
        let cell = &mut self.cells[cell];
        match name.map(|handle| (handle, cell.find(handle))) {
            Some((handle, None)) => cell.species[slot] = handle,
            Some((_, Some(resident))) => {
                let mut arrivals = Arrivals::default();
                arrivals.add(&p.traits, p.biomass);
                arrivals.join(&mut cell.slots[resident]);
                cell.emigrants[resident] = cell.slots[resident].emigrants();
                cell.slots[slot].biomass = 0.0;
            }
            // Every handle is taken. A drifted population can keep its name, a new one cannot.
            None if naming.new_way_of_life => cell.slots[slot].biomass = 0.0,
            None => {}
        }
    }

    /// Marks what this kind of life has achieved; the first time also goes into the timeline.
    fn note_transition(&mut self, p: &Population) {
        let oxidant = self.preset.gases.oxidant.name.clone();
        let reached = [
            (
                p.energy == Energy::OxygenicLight,
                "oxygenicPhotosynthesis",
                format!("Life learned to split its solvent with light, releasing {oxidant}."),
            ),
            (
                p.energy == Energy::Prey,
                "predation",
                "Something started to eat other living things.".to_owned(),
            ),
            (
                p.traits.log_mass > SINGLE_CELL + 0.5,
                "multicellularity",
                "The first bodies made of many cells appeared.".to_owned(),
            ),
            (
                p.medium == Medium::Land,
                "landLife",
                "Life moved onto land.".to_owned(),
            ),
            (
                p.medium == Medium::Air,
                "flight",
                "Life took to the air.".to_owned(),
            ),
        ];
        for (applies, code, text) in reached {
            if applies && !self.transitions.iter().any(|t| t == code) {
                self.transitions.push(code.to_owned());
                if self.step > 0 {
                    self.record(EventKind::Transition, code.to_owned(), text);
                }
            }
        }
    }

    /// Life and rocks change the atmosphere. Sinks are solved implicitly, so no gas goes negative.
    fn exchange_gases(&mut self) {
        let mut fixed = [0.0f64; 3];
        let mut lost = 0.0f64;
        for flow in &self.flows {
            for (sum, x) in fixed.iter_mut().zip(flow.fixed) {
                *sum += x as f64;
            }
            lost += flow.lost as f64;
        }
        let gt = self.cell_area / 1e12;
        let fixed = fixed.map(|x| x * gt);
        let buried = lost * gt * self.preset.geology.burial;
        let all_fixed: f64 = fixed.iter().sum();
        let oxygenic = if all_fixed > 0.0 {
            fixed[Energy::OxygenicLight as usize] / all_fixed
        } else {
            0.0
        };
        let chemical = self
            .preset
            .life
            .chemical_gases
            .map(|share| share * fixed[Energy::Chemical as usize]);

        let geology = &self.preset.geology;
        let planet = &self.preset.planet;
        let size = planet.radius_km as f64 / 6371.0;
        // The presets give rates for an Earth-sized planet; larger ones have more rock.
        let surface = size * size;
        let years = STEP_YEARS as f64;
        let to_bar = BAR_PER_GT * planet.gravity as f64 / surface * years;
        let air = self.air;

        let relax = |bar: f64, gain: f64, loss: f64, capacity: f64| {
            let gain = max_f64(gain, 0.0) * to_bar / capacity;
            let loss = max_f64(loss, 0.0) * to_bar / capacity;
            // Loss is proportional to what is there, which keeps the result positive.
            (bar + gain) / (1.0 + loss / max_f64(bar, 1e-12))
        };
        let weathered =
            geology.oxidative_weathering * surface * air.oxidant / geology.oxidant_reference_bar;
        let scavenged = geology.volcanic_reductant * surface * air.oxidant / (air.oxidant + 1e-6);
        self.air.oxidant = relax(
            air.oxidant,
            buried * oxygenic + geology.oxidant_source * surface + max_f64(chemical[0], 0.0),
            weathered + scavenged + max_f64(-chemical[0], 0.0),
            1.0,
        );
        self.air.carbon = relax(
            air.carbon,
            geology.volcanic_carbon * surface + weathered + max_f64(chemical[1], 0.0),
            buried
                + silicate_weathering(&self.preset, &air, self.mean_temperature()) * surface
                + max_f64(-chemical[1], 0.0),
            geology.carbon_buffer,
        );
        // Without oxidant some of the dead ferments. Sunlight and oxidant destroy the gas again.
        let anoxic = 1e-3 / (1e-3 + air.oxidant);
        let source = (max_f64(chemical[2], 0.0) + lost * gt * FERMENTED * anoxic) * to_bar;
        let decay = 1.0 / geology.reduced_lifetime_yr + geology.reduced_burning * air.oxidant;
        self.air.reduced = (air.reduced + source) / (1.0 + years * decay);
    }

    fn census(&mut self) {
        let mut biomass = vec![0.0f64; self.species.living.len()];
        let mut cells = vec![0u32; self.species.living.len()];
        for cell in &self.cells {
            for (handle, p) in cell.iter() {
                biomass[handle as usize] += p.biomass as f64;
                cells[handle as usize] += 1;
            }
        }
        let gt = self.cell_area / 1e12;
        biomass.iter_mut().for_each(|b| *b *= gt);
        self.species.census(self.year(), &biomass, &cells);
    }

    fn observe(&mut self) {
        let metrics = self.metrics();
        let has_land = self.terrain.elevation.iter().any(|&h| h >= 0.0);
        let land_open = self.air.oxidant as f32 >= self.preset.life.land_oxidant;
        for (kind, code, text) in self.observers.observe(&metrics, land_open, has_land) {
            self.record(kind, code, text);
        }
    }

    /// Puts a founding species into every cell where it can live.
    fn found(&mut self, founder: &Founder) {
        let mut rng = Rng::new(self.seed, Purpose::Founding).at(0, self.species.next_id);
        let degree = self.preset.solvent.degree();
        // Adapted to the median temperature of its medium.
        let mut felt: Vec<f32> = (0..self.cells.len())
            .filter(|&c| self.terrain.derived.media[c] >> founder.medium as u8 & 1 == 1)
            .map(|c| self.climate.cells[c].felt[founder.medium as usize])
            .collect();
        if felt.is_empty() {
            return;
        }
        felt.sort_by(f32::total_cmp);
        let traits = Traits {
            log_mass: founder.log_mass,
            prey_ratio: 2.0,
            temp_optimum: felt[felt.len() / 2],
            temp_tolerance: 15.0 * degree,
            chem_tolerance: Conditions::new(&self.preset, &self.air).tolerated(),
            dispersal: -2.5,
            segments: rng.uniform(),
            symmetry: rng.uniform(),
            limbs: rng.uniform(),
            hue: rng.uniform(),
        };
        let population = Population {
            traits,
            biomass: 1e-5,
            energy: founder.energy,
            medium: founder.medium,
        };
        let Some(handle) = self.species.add(0, 0, &population, 0.0) else {
            return;
        };
        self.note_transition(&population);
        for (c, cell) in self.cells.iter_mut().enumerate() {
            if self.terrain.derived.media[c] >> founder.medium as u8 & 1 == 1 && cell.len() < SLOTS
            {
                cell.push(handle, population);
            }
        }
    }

    /// An asteroid: kills most life nearby and a share of it everywhere, large bodies first, and
    /// disturbs the climate for some tens of thousands of years.
    fn impact(&mut self, cell: u32, diameter_km: f32) {
        let target = (cell as usize).min(self.cells.len() - 1);
        // Relative to the energy of a 10 km body.
        let energy = (diameter_km / 10.0) * (diameter_km / 10.0) * (diameter_km / 10.0);
        let rng = Rng::new(self.seed, Purpose::Impact);
        // Everything within a quarter of a radian dies for a 10 km body.
        let reach = min(0.25 * (diameter_km / 10.0), 3.0);
        // Fires, darkness and cold everywhere else.
        let shock = min(2.5 * energy, 20.0);
        for c in 0..self.cells.len() {
            let mut rng = rng.at(self.step, c as u32);
            let angle = crate::math::acosf(crate::math::clamp(self.grid.dot(target, c), -1.0, 1.0));
            let near = 6.0 * exp2(-(angle / reach) * (angle / reach) * 3.0);
            let cell = &mut self.cells[c];
            let mut slot = 0;
            while slot < cell.len() {
                let p = &cell.slots[slot];
                let bulk = 0.15 + max(p.traits.log_mass + 9.0, 0.0) * 0.12;
                let sheltered = if p.medium == Medium::Water { 0.6 } else { 1.0 };
                let starved = if p.energy == Energy::Chemical {
                    0.3
                } else {
                    1.0
                };
                let survival = exp2(-(near + shock * bulk * sheltered * starved));
                if rng.uniform() < survival {
                    cell.slots[slot].biomass *= survival;
                    cell.emigrants[slot] = cell.slots[slot].emigrants();
                    slot += 1;
                } else {
                    let species = cell.species[slot] as usize;
                    self.species.declines[species].lose(Cause::Asteroid);
                    self.primes[c][slot] = self.primes[c][cell.len() - 1];
                    cell.remove(slot);
                }
            }
        }
        self.dust = (self.dust + 0.12 * energy as f64).min(0.5);
        self.air.carbon += 1e-4 * energy as f64;
        let text = format!("An asteroid {diameter_km:.0} km across hit the planet.");
        self.record(EventKind::Impact, "asteroid".to_owned(), text);
    }

    /// Rarely, a large eruption veils the sky, which cools the planet for some ten thousand years,
    /// and adds carbon to the air, which warms it for longer. Planets whose volcanoes release more
    /// carbon erupt more often.
    fn erupt(&mut self) {
        let geology = &self.preset.geology;
        let chance = ERUPTIONS_PER_MYR * geology.volcanic_carbon * CLIMATE_YEARS as f64 / 1e6;
        let mut rng = Rng::new(self.seed, Purpose::Eruption).at(self.step, 0);
        if rng.uniform() as f64 >= chance {
            return;
        }
        // Most are small: more than half block less than twice the least.
        let size = rng.uniform();
        let veil = geology.eruption_veil * exp2(3.0 * size * size) as f64;
        // Shared between the air and the oceans, like the carbon the volcanoes always release.
        let years = ERUPTION_CARBON_YEARS * veil;
        self.air.carbon +=
            geology.volcanic_carbon * years * BAR_PER_GT * self.preset.planet.gravity as f64
                / geology.carbon_buffer;
        self.dust = (self.dust + veil).min(0.5);
        let text = format!(
            "A great volcanic eruption veiled the sky, blocking {:.0}% of the sunlight.",
            veil * 100.0
        );
        self.record(EventKind::Eruption, "volcanicWinter".to_owned(), text);
    }
}

fn max_f64(a: f64, b: f64) -> f64 {
    if a > b { a } else { b }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eruptions_follow_the_volcanic_carbon_and_most_are_small() {
        let mut world = World::new(Preset::find("earth").unwrap(), 1, 1);
        let carbon = world.air.carbon;
        let mut veils = vec![];
        // A thousand Myr of climate updates, without the steps in between.
        for update in 0..100_000 {
            world.step = update * CLIMATE_YEARS / STEP_YEARS;
            world.dust = 0.0;
            world.erupt();
            if world.dust > 0.0 {
                veils.push(world.dust);
            }
        }
        // Earth's volcanoes release 0.16 Gt C per year: about 200 eruptions.
        assert!(
            (150..250).contains(&veils.len()),
            "{} eruptions",
            veils.len()
        );
        assert!(veils.iter().all(|v| (0.03..0.24).contains(v)), "{veils:?}");
        let small = veils.iter().filter(|&&v| v < 0.06).count();
        assert!(
            2 * small > veils.len(),
            "{small} of {} are small",
            veils.len()
        );
        // Each one adds some ten thousand years' worth of volcanic carbon.
        let added = (world.air.carbon - carbon) / veils.len() as f64;
        assert!((1e-5..1e-4).contains(&added), "{added} bar per eruption");
    }
}
