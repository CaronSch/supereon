//! One step of one cell: arrivals, balance of the food web, colonists, mutation.
//!
//! All rates are per unit of biomass and year. Every population's upkeep falls with body mass as
//! M^-1/4, and its feeding capacity has the same factor, so what matters is the ratio of gain to
//! loss: above 1 a population grows, below 1 it shrinks, and the balance is where it is 1.

use crate::{
    climate::{Air, CellClimate},
    grid::Grid,
    math::{clamp, exp2, exp10, log10f, max, min, smoothstep},
    population::{Arrivals, Cell, Energy, Handle, Medium, Population, SLOTS, TraitScale, UNNAMED},
    preset::Preset,
    rng::Rng,
    terrain::Derived,
};

/// Years per ecology step.
pub const STEP_YEARS: u64 = 1000;

/// Body-size classes, each `BIN_WIDTH` decades wide. A population uses the two nearest ones, so
/// populations further apart than that neither compete for a resource nor share predators.
const BINS: usize = 12;
const BIN_LOW: f32 = -15.0;
const BIN_WIDTH: f32 = 20.0 / (BINS - 1) as f32;

/// Food is addressed as one array: liquid light, land light, chemical energy, then prey in liquid
/// and prey on land, each split by size class.
const RESOURCES: usize = 3 * BINS;
const FOODS: usize = 5 * BINS;

/// Fixed number of damped iterations towards balance per step.
const ITERATIONS: usize = 4;

/// Upkeep of a 1 kg producer at the reference temperature, per year.
const UPKEEP: f32 = 0.05;
/// Upkeep relative to a chemical or light user of the same mass.
const UPKEEP_FACTOR: [f32; Energy::COUNT] = [1.0, 1.0, 1.0, 3.0];
/// Share of what is eaten that becomes biomass.
const YIELD: [f32; Energy::COUNT] = [0.5, 0.5, 0.5, 0.25];
/// Upkeep relative to life in liquid.
const MEDIUM_FACTOR: [f32; Medium::COUNT] = [1.0, 1.15, 1.6];

/// Prey is half used up at this multiple of a typical producer stock.
const PREY_HALF: f32 = 0.12;
/// Strength of competition between predators for the same prey.
const PREY_SHARING: f32 = 1.0;

/// A population dies out locally when its yearly energy use falls below this share of the best
/// possible production.
const MIN_FLOW: f32 = 4e-4;
/// Share of the parent's biomass that founds a species with a new way of life.
const FOUNDER_SHARE: f32 = 0.02;

/// Mean number of mutants per step for a population with a generation time of a year.
const MUTANTS: f32 = 0.01;
/// Chance per cell and step that colonists arrive from anywhere on the planet.
const RAFTING: f32 = 2e-4;

/// Everything a cell step reads besides the cells themselves.
pub struct Context<'a> {
    pub grid: &'a Grid,
    pub terrain: &'a Derived,
    pub climate: &'a [CellClimate],
    pub conditions: Conditions,
    pub scale: &'a TraitScale,
    pub preset: &'a Preset,
    /// Traits each living species started with, by handle.
    pub origins: &'a [crate::population::Traits],
    pub rng: &'a Rng,
    pub step: u64,
    /// Scales the chances in the preset, which are meant for a full grid, so that a small grid has
    /// as many rare mutants on the whole planet.
    pub rarity: f64,
}

/// What the state of the atmosphere means for life, the same in every cell during a step.
#[derive(Clone, Debug)]
pub struct Conditions {
    /// Oxidant on a 0..1 log scale.
    oxidant: f32,
    /// Best possible ratio of gain to loss, by energy source.
    gain: [f32; Energy::COUNT],
    /// Largest body mass without extra upkeep, by medium and energy source.
    mass_cap: [[f32; Energy::COUNT]; Medium::COUNT],
    /// Whether a population may move into the medium.
    open: [bool; Medium::COUNT],
    /// Share of each producer light budget per size class.
    spectrum: [f32; RESOURCES],
    prey_half2: [f32; 2 * BINS],
    turnover: [f32; 2 * BINS],
    /// [`MIN_FLOW`] in kg C/m²/yr.
    min_flow: f32,
}

/// Largest log10 mass of a single-celled body.
pub const SINGLE_CELL: f32 = -9.0;

impl Conditions {
    pub fn new(preset: &Preset, air: &Air) -> Self {
        let life = &preset.life;
        let oxidant_bar = air.oxidant as f32;
        let oxidant = clamp((log10f(oxidant_bar + 1e-9) + 6.0) / 6.0, 0.0, 1.0);
        let carbon = (air.carbon / (air.carbon + 4e-5)) as f32;
        let aerobic = oxidant_bar / (oxidant_bar + 0.3 * life.multicellular_oxidant);
        let gain = [5.0, 4.0 * carbon, 6.0 * carbon, 1.9 + 3.6 * aerobic];

        let excess = log10f(max(oxidant_bar, 1e-12) / life.multicellular_oxidant);
        let breathing = if excess <= 0.0 {
            SINGLE_CELL
        } else {
            SINGLE_CELL + 14.0 * smoothstep(-0.2, 1.3, excess)
        };
        // Bones and wings give way under gravity, and floating light users stay near the surface.
        let weight = log10f(preset.planet.gravity);
        let body_cap = [5.0, 4.0 - 1.5 * weight, 1.2 - 2.0 * weight];
        let light_cap = [1.0, 3.6 - 1.5 * weight, 0.0];
        let mass_cap = std::array::from_fn(|medium| {
            // Chemical energy is too thinly spread for large bodies.
            [
                min(breathing, -3.0),
                min(breathing, -6.0),
                min(breathing, light_cap[medium]),
                min(breathing, body_cap[medium]),
            ]
        });

        let mut spectrum = [0.0; RESOURCES];
        for (channel, weights) in spectrum.chunks_mut(BINS).enumerate() {
            for (bin, weight) in weights.iter_mut().enumerate() {
                let mass = BIN_LOW + bin as f32 * BIN_WIDTH;
                *weight = match channel {
                    // Plankton does most of the work in liquid, large plants on land.
                    0 => exp2(-(mass + 14.0) / 6.0),
                    1 => 0.35 + exp2(-(mass / 3.5) * (mass / 3.5)),
                    _ => exp2(-(mass + 14.0) / 2.5),
                };
            }
            let total: f32 = weights.iter().sum();
            weights.iter_mut().for_each(|w| *w /= total);
        }
        let turnover: [f32; 2 * BINS] =
            std::array::from_fn(|i| 1.0 / upkeep_by_mass(BIN_LOW + (i % BINS) as f32 * BIN_WIDTH));
        let prey_half2 = turnover.map(|years| {
            let half = PREY_HALF * life.productivity / BINS as f32 * years;
            half * half
        });
        Self {
            oxidant,
            gain,
            mass_cap,
            open: [
                true,
                oxidant_bar >= life.land_oxidant,
                oxidant_bar >= life.flight_oxidant,
            ],
            spectrum,
            prey_half2,
            turnover,
            min_flow: MIN_FLOW * life.productivity,
        }
    }

    /// Tolerance a population needs so that the oxidant does it no harm.
    pub fn tolerated(&self) -> f32 {
        self.oxidant
    }
}

#[inline(always)]
fn upkeep_by_mass(log_mass: f32) -> f32 {
    UPKEEP * exp10(-0.25 * log_mass)
}

/// Per-population rates that stay fixed while the food web is balanced.
#[derive(Clone, Copy, Default)]
struct Rates {
    upkeep: f32,
    /// Food taken per unit of biomass when it is plentiful.
    appetite: f32,
    /// First of the two food classes used, and the share taken from the second.
    food: u32,
    food_split: f32,
    /// The same for the size class in which it is prey, counted from the start of the prey pools.
    size: u32,
    size_split: f32,
}

impl Rates {
    /// First food and first size class. The limits let the compiler drop bounds checks.
    #[inline(always)]
    fn classes(&self) -> (usize, usize) {
        (
            (self.food as usize).min(FOODS - 2),
            (self.size as usize).min(2 * BINS - 2),
        )
    }
}

#[inline(always)]
fn size_class(log_mass: f32) -> (u32, f32) {
    let at = clamp(
        (log_mass - BIN_LOW) * (1.0 / BIN_WIDTH),
        0.0,
        BINS as f32 - 1.001,
    );
    let bin = at as u32;
    (bin, at - bin as f32)
}

/// What a population in this cell pays and can take. `on_land` says which prey fliers hunt.
#[inline(always)]
fn rates(
    p: &Population,
    world: &Conditions,
    climate: &CellClimate,
    degree: f32,
    on_land: bool,
) -> Rates {
    let (t, e, m) = (&p.traits, p.energy as usize, p.medium as usize);
    let base = upkeep_by_mass(t.log_mass) * UPKEEP_FACTOR[e] * climate.pace[m];
    let oversize = max(t.log_mass - world.mass_cap[m][e], 0.0);
    // Flight does not work for specks of dust.
    let undersize = if p.medium == Medium::Air {
        max(-7.0 - t.log_mass, 0.0)
    } else {
        0.0
    };
    let upkeep =
        base * MEDIUM_FACTOR[m] * exp2(3.0 * (oversize + undersize)) * (1.0 + exp10(t.dispersal));

    // A wide thermal niche costs peak performance, and so does protection against the oxidant.
    let off = (climate.felt[m] - t.temp_optimum) / t.temp_tolerance;
    let poisoned = 5.0 * max(world.oxidant - t.chem_tolerance, 0.0);
    // Prey a few hundred times lighter is the easiest to handle.
    let awkward = if p.energy == Energy::Prey {
        (t.prey_ratio - 2.2) * (1.0 / 2.6)
    } else {
        0.0
    };
    let performance = exp2(-(off * off + poisoned * poisoned + awkward * awkward))
        / ((1.0 + t.temp_tolerance / (30.0 * degree)) * (1.0 + 0.2 * t.chem_tolerance));
    let appetite = base * world.gain[e] * performance / YIELD[e];

    let prey_pool =
        BINS as u32 * u32::from(p.medium == Medium::Land || (p.medium == Medium::Air && on_land));
    let own_pool = BINS as u32 * u32::from(p.medium != Medium::Water);
    let (bin, size_split) = size_class(t.log_mass);
    let (food, food_split) = match p.energy {
        Energy::Prey => {
            let (bin, split) = size_class(t.log_mass - t.prey_ratio);
            (RESOURCES as u32 + prey_pool + bin, split)
        }
        Energy::Chemical => (2 * BINS as u32 + bin, size_split),
        _ => (
            BINS as u32 * u32::from(p.medium == Medium::Land) + bin,
            size_split,
        ),
    };
    Rates {
        upkeep,
        appetite,
        food,
        food_split,
        size: own_pool + bin,
        size_split,
    }
}

/// How well fed and how hunted populations are, by food and size class.
struct FoodWeb {
    /// Share of its appetite that a population gets.
    served: [f32; FOODS],
    /// Loss to predators per unit of biomass.
    hunted: [f32; 2 * BINS],
}

impl FoodWeb {
    #[inline(always)]
    fn served(&self, r: &Rates) -> f32 {
        let (i, _) = r.classes();
        self.served[i] + (self.served[i + 1] - self.served[i]) * r.food_split
    }

    #[inline(always)]
    fn hunted(&self, r: &Rates) -> f32 {
        let (_, i) = r.classes();
        self.hunted[i] + (self.hunted[i + 1] - self.hunted[i]) * r.size_split
    }

    /// Gain over loss.
    #[inline(always)]
    fn growth(&self, r: &Rates, energy: Energy) -> f32 {
        r.appetite * YIELD[energy as usize] * self.served(r) / (r.upkeep + self.hunted(r))
    }
}

/// Yearly carbon flows of a cell in kg C/m².
#[derive(Clone, Copy, Debug, Default)]
pub struct Flows {
    /// Carbon fixed, by producer type.
    pub fixed: [f32; 3],
    /// Upkeep, i.e. dead and respired biomass.
    pub lost: f32,
}

/// A population that needs naming, in the order it was found.
#[derive(Clone, Copy, Debug)]
pub struct Naming {
    pub cell: u32,
    pub slot: u8,
    pub parent: Handle,
    /// A new way of life always makes a new species; drift may join an existing one.
    pub new_way_of_life: bool,
}

/// `slot_of` maps every living species' handle to 0; it is scratch space and is left as found.
pub fn step_cell(
    ctx: &Context,
    index: usize,
    old: &[Cell],
    out: &mut Cell,
    slot_of: &mut [u8],
    namings: &mut Vec<Naming>,
) -> Flows {
    let world = &ctx.conditions;
    let climate = &ctx.climate[index];
    let media = ctx.terrain.media[index];
    let on_land = media >> Medium::Land as u8 & 1 == 1;
    let degree = ctx.preset.solvent.degree();
    let rate = |p: &Population| rates(p, world, climate, degree, on_land);
    let mut rng = ctx.rng.at(ctx.step, index as u32);

    // Last step's populations, minus those that left.
    let source = &old[index];
    let n = source.len();
    out.len = source.len;
    out.species = source.species;
    out.slots[..n].copy_from_slice(&source.slots[..n]);
    for i in 0..n {
        let leaving =
            source.emigrants[i] * ctx.terrain.open[index][out.slots[i].medium as usize] as f32;
        out.slots[i].biomass -= leaving;
        slot_of[out.species[i] as usize] = i as u8 + 1;
    }

    // Arrivals of species that already live here; the first entry collects all the others.
    let ring = &ctx.grid.neighbours[index];
    let mut arrivals = [Arrivals::default(); SLOTS + 1];
    for &neighbour in ring {
        if neighbour as usize != index {
            let from = &old[neighbour as usize];
            for j in 0..from.len() {
                let slot = slot_of[from.species[j] as usize] as usize;
                arrivals[slot.min(SLOTS)].add(&from.slots[j].traits, from.emigrants[j]);
            }
        }
    }
    for (population, arrivals) in out.slots[..n].iter_mut().zip(&arrivals[1..]) {
        arrivals.join(population);
    }

    // Species that do not live here yet get a chance from one neighbour per step, and rarely from
    // anywhere on the planet.
    let turn = (ctx.step + index as u64) as usize % 6;
    let raft = (rng.uniform() < RAFTING).then(|| rng.below(old.len() as u32));
    let mut newcomers = [(0u32, 0u8); 2 * SLOTS];
    let mut newcomer_count = 0;
    for cell in [Some(ring[turn]), raft].into_iter().flatten() {
        let from = &old[cell as usize];
        for j in 0..from.len() {
            let fits = media >> from.slots[j].medium as u8 & 1 == 1;
            if fits && slot_of[from.species[j] as usize] == 0 {
                newcomers[newcomer_count] = (cell, j as u8);
                newcomer_count += 1;
            }
        }
    }
    for &species in &source.species[..n] {
        slot_of[species as usize] = 0;
    }

    let mut rate_of = [Rates::default(); SLOTS];
    for i in 0..n {
        rate_of[i] = rate(&out.slots[i]);
    }
    let supply: [f32; RESOURCES] =
        std::array::from_fn(|i| climate.supply[i / BINS] * world.spectrum[i]);
    let (web, flows) = balance(world, &supply, &mut out.slots[..n], &rate_of[..n]);

    // Newcomers settle if they would grow here.
    for &(cell, slot) in &newcomers[..newcomer_count] {
        let from = &old[cell as usize];
        let slot = slot as usize % SLOTS;
        let mut settler = from.slots[slot];
        if out.find(from.species[slot]).is_some() {
            continue;
        }
        let r = rate(&settler);
        if web.growth(&r, settler.energy) <= 1.0 {
            continue;
        }
        settler.biomass = max(from.emigrants[slot], 2.0 * world.min_flow / r.upkeep);
        settle(out, &mut rate_of, from.species[slot], settler, r);
    }

    // Local extinctions.
    let mut i = 0;
    while i < out.len() {
        if out.slots[i].biomass * rate_of[i].upkeep < world.min_flow {
            rate_of[i] = rate_of[out.len() - 1];
            out.remove(i);
        } else {
            i += 1;
        }
    }

    mutate(
        ctx,
        index,
        out,
        &mut rate_of,
        &web,
        media,
        &mut rng,
        namings,
        rate,
    );

    for i in 0..out.len() {
        out.emigrants[i] = out.slots[i].emigrants();
    }
    flows
}

/// Puts a population into a free slot, or into that of the weakest one if it is stronger.
fn settle(
    out: &mut Cell,
    rate_of: &mut [Rates; SLOTS],
    species: Handle,
    population: Population,
    rates: Rates,
) -> Option<usize> {
    if out.len() == SLOTS {
        let flow = |i: usize| out.slots[i].biomass * rate_of[i].upkeep;
        let mut weakest = 0;
        for i in 1..SLOTS {
            if flow(i) < flow(weakest) {
                weakest = i;
            }
        }
        if out.species[weakest] == UNNAMED || flow(weakest) >= population.biomass * rates.upkeep {
            return None;
        }
        rate_of[weakest] = rate_of[SLOTS - 1];
        out.remove(weakest);
    }
    let slot = out.push(species, population);
    rate_of[slot] = rates;
    Some(slot)
}

/// Moves the populations towards the level at which every one gains what it loses.
#[inline(always)]
fn balance(
    world: &Conditions,
    supply: &[f32; RESOURCES],
    populations: &mut [Population],
    rates: &[Rates],
) -> (FoodWeb, Flows) {
    let mut web = FoodWeb {
        served: [0.0; FOODS],
        hunted: [0.0; 2 * BINS],
    };
    // One array per quantity, so that the arithmetic vectorises.
    let mut biomass = [0.0f32; SLOTS];
    let mut appetite = [0.0f32; SLOTS];
    let mut yields = [0.0f32; SLOTS];
    let mut upkeep = [1.0f32; SLOTS];
    let mut is_hunter = [false; SLOTS];
    for (i, (p, r)) in populations.iter().zip(rates).enumerate() {
        biomass[i] = p.biomass;
        appetite[i] = r.appetite;
        yields[i] = YIELD[p.energy as usize];
        upkeep[i] = r.upkeep;
        is_hunter[i] = p.energy == Energy::Prey;
    }
    let mut served = [0.0f32; SLOTS];
    let mut hunted = [0.0f32; SLOTS];
    let mut flows = Flows::default();
    for iteration in 0..ITERATIONS {
        let mut wanted = [0.0f32; FOODS];
        let mut stock = [0.0f32; 2 * BINS];
        for (i, r) in rates.iter().enumerate() {
            let (food, size) = r.classes();
            let demand = appetite[i] * biomass[i];
            wanted[food] += demand * (1.0 - r.food_split);
            wanted[food + 1] += demand * r.food_split;
            stock[size] += biomass[i] * (1.0 - r.size_split);
            stock[size + 1] += biomass[i] * r.size_split;
        }
        // A fixed budget is shared by everyone who wants it.
        for i in 0..RESOURCES {
            web.served[i] = supply[i] / (supply[i] + wanted[i] + 1e-12);
        }
        // Rare prey is hard to find, and hungry predators get in each other's way.
        for i in 0..2 * BINS {
            let (prey, demand) = (stock[i], wanted[RESOURCES + i]);
            let crowding = PREY_SHARING * prey * demand * world.turnover[i];
            let per_prey = prey / (prey * prey + world.prey_half2[i] + crowding + 1e-20);
            web.served[RESOURCES + i] = prey * per_prey;
            web.hunted[i] = demand * per_prey;
        }
        for (i, r) in rates.iter().enumerate() {
            served[i] = web.served(r);
            hunted[i] = web.hunted(r);
        }
        if iteration == ITERATIONS - 1 {
            for (i, p) in populations.iter().enumerate() {
                if p.energy != Energy::Prey {
                    flows.fixed[p.energy as usize] +=
                        appetite[i] * biomass[i] * served[i] * yields[i];
                }
                flows.lost += upkeep[i] * biomass[i];
            }
        }
        for i in 0..SLOTS {
            let growth = appetite[i] * yields[i] * served[i] / (upkeep[i] + hunted[i]);
            let change = clamp(growth, 1.0 / 16.0, 16.0).sqrt();
            // Predators react more slowly than their prey, which keeps the two from oscillating.
            let slow_change = change.sqrt();
            biomass[i] *= if is_hunter[i] { slow_change } else { change };
        }
    }
    for (p, biomass) in populations.iter_mut().zip(biomass) {
        p.biomass = biomass;
    }
    (web, flows)
}

/// Tries a random number of mutants on every population.
#[expect(clippy::too_many_arguments)]
fn mutate(
    ctx: &Context,
    index: usize,
    out: &mut Cell,
    rate_of: &mut [Rates; SLOTS],
    web: &FoodWeb,
    media: u8,
    rng: &mut Rng,
    namings: &mut Vec<Naming>,
    rate: impl Fn(&Population) -> Rates,
) {
    // Generation time grows as M^1/4 / pace; its fourth root compresses the range.
    let mut means = [0.0f32; SLOTS];
    let mut total = 0.0;
    let pace = ctx.climate[index].pace.map(|p| p.sqrt().sqrt());
    let n = out.len();
    for i in 0..n {
        let p = &out.slots[i];
        means[i] = MUTANTS * pace[p.medium as usize] * exp10(-p.traits.log_mass * (1.0 / 16.0));
        total += means[i];
    }
    for _ in 0..rng.poisson(total) {
        let mut left = rng.uniform() * total;
        let mut parent = 0;
        while parent + 1 < n && left >= means[parent] {
            left -= means[parent];
            parent += 1;
        }
        let mut mutant = out.slots[parent];
        mutant.traits = ctx.scale.mutate(&mutant.traits, rng);
        let new_way_of_life = change_way_of_life(ctx, &mut mutant, media, rng);
        let r = rate(&mutant);
        let growth = web.growth(&r, mutant.energy);
        // A mutant that arises once can still die out by chance: with an advantage of s, a lineage
        // establishes itself with a probability of about s.
        let advantage = growth / max(web.growth(&rate_of[parent], out.slots[parent].energy), 1.0);
        if advantage <= 1.0 || rng.uniform() * advantage >= 2.0 * (advantage - 1.0) {
            continue;
        }
        let species = out.species[parent];
        if new_way_of_life {
            let share = out.slots[parent].biomass * FOUNDER_SHARE;
            mutant.biomass = max(share, 2.0 * ctx.conditions.min_flow / r.upkeep);
            // Names are handed out by slot, so slots must not move while any are waiting.
            if species != UNNAMED && out.len() < SLOTS {
                out.slots[parent].biomass -= share;
                let slot = out.push(UNNAMED, mutant);
                rate_of[slot] = r;
                namings.push(Naming {
                    cell: index as u32,
                    slot: slot as u8,
                    parent: species,
                    new_way_of_life,
                });
            }
        } else {
            out.slots[parent] = mutant;
            rate_of[parent] = r;
            if species != UNNAMED
                && ctx
                    .scale
                    .distance2(&mutant.traits, &ctx.origins[species as usize])
                    > 1.0
                && !namings
                    .iter()
                    .any(|w| w.cell == index as u32 && w.slot == parent as u8)
            {
                namings.push(Naming {
                    cell: index as u32,
                    slot: parent as u8,
                    parent: species,
                    new_way_of_life,
                });
            }
        }
    }
}

/// Rarely, a mutant changes its energy source or its medium.
fn change_way_of_life(ctx: &Context, mutant: &mut Population, media: u8, rng: &mut Rng) -> bool {
    let life = &ctx.preset.life;
    let mut roll = rng.uniform() as f64 + rng.uniform() as f64 / 16_777_216.0;
    for pathway in &life.pathways {
        roll -= pathway.chance as f64 * ctx.rarity;
        if roll < 0.0 {
            let changed = mutant.energy != pathway.energy;
            // Nothing in the air lives on light or chemicals.
            let fits = mutant.medium != Medium::Air || pathway.energy == Energy::Prey;
            mutant.energy = if fits { pathway.energy } else { mutant.energy };
            return changed && fits;
        }
    }
    if roll < life.medium_shift as f64 * ctx.rarity {
        let to = Medium::ALL[rng.below(Medium::COUNT as u32) as usize];
        let flier =
            to != Medium::Air || (mutant.energy == Energy::Prey && mutant.traits.log_mass > -7.0);
        if to != mutant.medium
            && media >> to as u8 & 1 == 1
            && ctx.conditions.open[to as usize]
            && flier
        {
            mutant.medium = to;
            return true;
        }
    }
    false
}
