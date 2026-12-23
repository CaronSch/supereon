//! One step of one cell: arrivals, balance of the food web, colonists, mutation.
//!
//! Every population's upkeep falls with body mass as M^-1/4, and its appetite has the same factor,
//! so what matters is the ratio of gain to loss: above 1 a population grows, below 1 it shrinks,
//! and the balance is where it is 1.
//!
//! Warmth speeds up all of life's rates alike. The food web therefore works with *activity*, which
//! is biomass times the local pace of life: the same activity eats the same amount per year in a
//! cold world as in a warm one, but takes more biomass there.

use crate::{
    cause::{Cause, Prime, Primes, Strain},
    climate::{Air, CellClimate},
    grid::Grid,
    math::{clamp, exp2, exp10, lerp, log10f, max, min, rough_log2, smoothstep},
    population::{
        Arrivals, Cell, Energy, Handle, Medium, Population, SLOTS, TraitScale, Traits, UNNAMED,
    },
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
const PREY: usize = 2 * BINS;
const FOODS: usize = RESOURCES + PREY;

/// Fixed number of damped iterations towards balance per step.
const ITERATIONS: usize = 4;

/// Upkeep of a 1 kg producer per year, at the common reference temperature.
const UPKEEP: f32 = 0.05;
/// Upkeep relative to a chemical or light user of the same mass.
const UPKEEP_FACTOR: [f32; Energy::COUNT] = [1.0, 1.0, 1.0, 3.0];
/// Share of what is eaten that becomes biomass, and how much must be eaten for one unit of it.
const YIELD: [f32; Energy::COUNT] = [0.5, 0.5, 0.5, 0.25];
const FOOD_PER_GAIN: [f32; Energy::COUNT] = [2.0, 2.0, 2.0, 4.0];
/// Upkeep relative to life in liquid.
const MEDIUM_FACTOR: [f32; Medium::COUNT] = [1.0, 1.15, 1.4];
/// How easily predators get hold of a population. Taking to the air is an escape from most.
const EXPOSURE: [f32; Medium::COUNT] = [1.0, 1.0, 0.25];

/// Prey is half used up at this multiple of a typical producer stock.
const PREY_HALF: f32 = 0.12;

/// A population that shrinks dies out locally when its yearly energy use falls below this share of
/// the best possible production.
const MIN_FLOW: f32 = 4e-4;
/// Below this share of [`MIN_FLOW`], even a growing population dies out.
const TOO_FEW: f32 = 1e-4;
/// Share of the parent's biomass that founds a species with a new way of life.
const FOUNDER_SHARE: f32 = 0.02;

/// Mean number of mutants per step for a population with a generation time of a year.
const MUTANTS: f32 = 0.01;
/// Chance per cell and step that colonists arrive from anywhere on the planet. They are so few that
/// they are not taken off the population they come from.
const RAFTING: f32 = 2e-4;

/// Steps between looks at how populations are doing compared with their best.
const LOOK_STEPS: u64 = 20;

/// Everything a cell step reads besides the cells themselves.
pub struct Context<'a> {
    pub grid: &'a Grid,
    pub terrain: &'a Derived,
    pub climate: &'a [CellClimate],
    pub conditions: Conditions,
    pub scale: &'a TraitScale,
    pub preset: &'a Preset,
    /// Traits each living species started with, by handle.
    pub origins: &'a [Traits],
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
    /// Share of each producer budget per size class.
    spectrum: [f32; RESOURCES],
    /// Square of the prey activity at which predators find half of what they want.
    prey_half2: [f32; PREY],
    /// Years in which prey of a size class uses up its own weight.
    turnover: [f32; PREY],
    /// [`MIN_FLOW`] in kg C/m²/yr.
    min_flow: f32,
    /// Cost of a wide thermal niche per K.
    niche_cost: f32,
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
        let turnover: [f32; PREY] =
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
            niche_cost: 1.0 / (30.0 * preset.solvent.degree()),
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

/// Per-population rates that stay fixed while the food web is balanced, per unit of activity.
#[derive(Clone, Copy, Default)]
struct Rates {
    upkeep: f32,
    /// Food taken when it is plentiful.
    appetite: f32,
    /// Activity per unit of biomass.
    pace: f32,
    exposure: f32,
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
            (self.size as usize).min(PREY - 2),
        )
    }

    /// Yearly energy use of a population with this biomass, in kg C/m².
    #[inline(always)]
    fn flow(&self, biomass: f32) -> f32 {
        biomass * self.pace * self.upkeep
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
fn rates(p: &Population, world: &Conditions, climate: &CellClimate, on_land: bool) -> Rates {
    let (t, e, m) = (&p.traits, p.energy as usize, p.medium as usize);
    let base = upkeep_by_mass(t.log_mass) * UPKEEP_FACTOR[e];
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
        / ((1.0 + t.temp_tolerance * world.niche_cost) * (1.0 + 0.2 * t.chem_tolerance));
    let appetite = base * world.gain[e] * performance * FOOD_PER_GAIN[e];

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
        pace: climate.pace[m],
        exposure: EXPOSURE[m],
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
    /// Loss to predators per unit of exposed activity.
    hunted: [f32; PREY],
    /// Exposed activity.
    stock: [f32; PREY],
}

impl FoodWeb {
    const EMPTY: Self = Self {
        served: [0.0; FOODS],
        hunted: [0.0; PREY],
        stock: [0.0; PREY],
    };

    #[inline(always)]
    fn served(&self, r: &Rates) -> f32 {
        let (i, _) = r.classes();
        lerp(self.served[i], self.served[i + 1], r.food_split)
    }

    #[inline(always)]
    fn hunted(&self, r: &Rates) -> f32 {
        let (_, i) = r.classes();
        lerp(self.hunted[i], self.hunted[i + 1], r.size_split) * r.exposure
    }

    /// Gain over loss.
    #[inline(always)]
    fn growth(&self, r: &Rates, energy: Energy) -> f32 {
        r.appetite * YIELD[energy as usize] * self.served(r) / (r.upkeep + self.hunted(r))
    }
}

/// What holds a population back. Its own traits do too, but they hardly ever make things worse.
fn strain(
    p: &Population,
    r: &Rates,
    world: &Conditions,
    climate: &CellClimate,
    web: &FoodWeb,
) -> Strain {
    let (t, e, m) = (&p.traits, p.energy as usize, p.medium as usize);
    // Keeps logarithms finite.
    let halvings = |share: f32| -rough_log2(share + 1e-30);
    let (food, _) = r.classes();
    let hungry = halvings(web.served(r));
    let (little_light, scarce_prey) = if food < RESOURCES {
        (halvings(climate.supply[food / BINS]), 0.0)
    } else {
        // What predators would find if they were not in each other's way.
        let found = |i: usize| {
            let prey2 = web.stock[i] * web.stock[i];
            prey2 / (prey2 + world.prey_half2[i] + 1e-20)
        };
        let i = food - RESOURCES;
        (0.0, halvings(lerp(found(i), found(i + 1), r.food_split)))
    };
    let off = (climate.felt[m] - t.temp_optimum) / t.temp_tolerance;
    let poisoned = 5.0 * max(world.oxidant - t.chem_tolerance, 0.0);
    let breathless = 3.0 * max(t.log_mass - world.mass_cap[m][e], 0.0);
    Strain {
        parts: [
            hungry - little_light - scarce_prey,
            scarce_prey,
            little_light,
            off * off,
            rough_log2(1.0 + web.hunted(r) / r.upkeep),
            halvings(world.gain[e]) + poisoned * poisoned + breathless,
        ],
        too_warm: off > 0.0,
    }
}

/// Yearly carbon flows of a cell in kg C/m².
#[derive(Clone, Copy, Debug, Default)]
pub struct Flows {
    /// Carbon fixed, by producer type.
    pub fixed: [f32; 3],
    /// Carbon that leaves living things: upkeep, and what predators eat but cannot use.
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

/// What the world has to know about its cells' species after a step.
#[derive(Default)]
pub struct Changes {
    pub namings: Vec<Naming>,
    /// Populations that died out.
    pub losses: Vec<(Handle, Cause)>,
}

/// `slot_of` maps every living species' handle to 0; it is scratch space and is left as found.
pub fn step_cell(
    ctx: &Context,
    index: usize,
    old: &[Cell],
    out: &mut Cell,
    primes: &mut Primes,
    slot_of: &mut [u8],
    changes: &mut Changes,
) -> Flows {
    let world = &ctx.conditions;
    let climate = &ctx.climate[index];
    let media = ctx.terrain.media[index];
    let on_land = media >> Medium::Land as u8 & 1 == 1;
    let rate = |p: &Population| rates(p, world, climate, on_land);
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
    // Cell and slot in one word.
    let mut newcomers = [0u32; 2 * SLOTS];
    let mut newcomer_count = 0;
    for cell in [Some(ring[turn]), raft].into_iter().flatten() {
        let from = &old[cell as usize];
        for j in 0..from.len() {
            let fits = media >> from.slots[j].medium as u8 & 1 == 1;
            if fits && slot_of[from.species[j] as usize] == 0 {
                newcomers[newcomer_count] = cell * SLOTS as u32 + j as u32;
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
    let mut web = FoodWeb::EMPTY;
    let flows = balance(world, &supply, &mut out.slots[..n], &rate_of[..n], &mut web);
    let strain = |p: &Population, r: &Rates| strain(p, r, world, climate, &web);

    // A small population lasts as long as it grows, unless too few individuals are left.
    let too_few = world.min_flow * TOO_FEW;
    let look = ctx.step.is_multiple_of(LOOK_STEPS);
    let mut i = 0;
    while i < out.len() {
        let flow = rate_of[i].flow(out.slots[i].biomass);
        let shrinks = || web.growth(&rate_of[i], out.slots[i].energy) <= 1.0;
        if flow < too_few || (flow < world.min_flow && shrinks()) {
            let cause = primes[i].cause(&strain(&out.slots[i], &rate_of[i]));
            changes.losses.extend(cause.map(|c| (out.species[i], c)));
            rate_of[i] = rate_of[out.len() - 1];
            primes[i] = primes[out.len() - 1];
            out.remove(i);
        } else {
            if look {
                primes[i].look(flow, || strain(&out.slots[i], &rate_of[i]));
            }
            i += 1;
        }
    }

    // Newcomers settle if they would grow here.
    for &newcomer in &newcomers[..newcomer_count] {
        let from = &old[newcomer as usize / SLOTS];
        let slot = newcomer as usize % SLOTS;
        let mut settler = from.slots[slot];
        // Exactly what the neighbour sent this step. What no cell takes in dies on the way.
        settler.biomass = from.emigrants[slot];
        let r = rate(&settler);
        let flow = r.flow(settler.biomass);
        if flow >= too_few
            && web.growth(&r, settler.energy) > 1.0
            && out.find(from.species[slot]).is_none()
        {
            let evicted = make_room(out, &mut rate_of, primes, flow);
            changes
                .losses
                .extend(evicted.map(|species| (species, Cause::Outcompeted)));
            if out.len() < SLOTS {
                let at = out.push(from.species[slot], settler);
                rate_of[at] = r;
                primes[at] = Prime::new(flow, &strain(&settler, &r));
            }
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
        &mut changes.namings,
        rate,
        |slot, p, r| primes[slot] = Prime::new(r.flow(p.biomass), &strain(p, r)),
    );

    for i in 0..out.len() {
        out.emigrants[i] = out.slots[i].emigrants();
    }
    flows
}

/// Removes the weakest population of a full cell, and returns its species, if it uses less energy
/// than a newcomer would.
fn make_room(
    out: &mut Cell,
    rate_of: &mut [Rates; SLOTS],
    primes: &mut Primes,
    newcomer: f32,
) -> Option<Handle> {
    if out.len() < SLOTS {
        return None;
    }
    let flow = |i: usize| rate_of[i].flow(out.slots[i].biomass);
    let mut weakest = 0;
    for i in 1..SLOTS {
        if flow(i) < flow(weakest) {
            weakest = i;
        }
    }
    if flow(weakest) >= newcomer {
        return None;
    }
    let species = out.species[weakest];
    rate_of[weakest] = rate_of[SLOTS - 1];
    primes[weakest] = primes[SLOTS - 1];
    out.remove(weakest);
    Some(species)
}

/// Moves the populations towards the level at which every one gains what it loses, and fills in
/// the food web of the last iteration.
#[inline(always)]
fn balance(
    world: &Conditions,
    supply: &[f32; RESOURCES],
    populations: &mut [Population],
    rates: &[Rates],
    web: &mut FoodWeb,
) -> Flows {
    // One array per quantity, so that the arithmetic vectorises.
    let mut activity = [0.0f32; SLOTS];
    let mut appetite = [0.0f32; SLOTS];
    let mut yields = [0.0f32; SLOTS];
    let mut upkeep = [1.0f32; SLOTS];
    let mut is_hunter = [false; SLOTS];
    for (i, (p, r)) in populations.iter().zip(rates).enumerate() {
        activity[i] = p.biomass * r.pace;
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
        let mut stock = [0.0f32; PREY];
        for (i, r) in rates.iter().enumerate() {
            let (food, size) = r.classes();
            let demand = appetite[i] * activity[i];
            wanted[food] += demand * (1.0 - r.food_split);
            wanted[food + 1] += demand * r.food_split;
            let exposed = activity[i] * r.exposure;
            stock[size] += exposed * (1.0 - r.size_split);
            stock[size + 1] += exposed * r.size_split;
        }
        // A fixed budget is shared by everyone who wants it.
        for i in 0..RESOURCES {
            web.served[i] = supply[i] / (supply[i] + wanted[i] + 1e-12);
        }
        // Rare prey is hard to find, and hungry predators get in each other's way.
        for i in 0..PREY {
            let (prey, demand) = (stock[i], wanted[RESOURCES + i]);
            let crowding = prey * demand * world.turnover[i];
            let per_prey = prey / (prey * prey + world.prey_half2[i] + crowding + 1e-20);
            web.served[RESOURCES + i] = prey * per_prey;
            web.hunted[i] = demand * per_prey;
        }
        for (i, r) in rates.iter().enumerate() {
            served[i] = web.served(r);
            hunted[i] = web.hunted(r);
        }
        if iteration == ITERATIONS - 1 {
            web.stock = stock;
            for (i, p) in populations.iter().enumerate() {
                let eaten = appetite[i] * activity[i] * served[i];
                flows.lost += upkeep[i] * activity[i];
                if is_hunter[i] {
                    flows.lost += eaten * (1.0 - yields[i]);
                } else {
                    flows.fixed[p.energy as usize] += eaten * yields[i];
                }
            }
        }
        for i in 0..SLOTS {
            let growth = appetite[i] * yields[i] * served[i] / (upkeep[i] + hunted[i]);
            let change = clamp(growth, 1.0 / 16.0, 16.0).sqrt();
            // Predators react more slowly than their prey, which keeps the two from oscillating.
            let slow_change = change.sqrt();
            activity[i] *= if is_hunter[i] { slow_change } else { change };
        }
    }
    for (i, (p, r)) in populations.iter_mut().zip(rates).enumerate() {
        p.biomass = activity[i] / r.pace;
    }
    flows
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
    mut note_founder: impl FnMut(usize, &Population, &Rates),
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
        // establishes itself with a probability of about 2s.
        let resident = web.growth(&rate_of[parent], out.slots[parent].energy);
        let advantage = growth / max(resident, 1.0);
        if advantage <= 1.0 || rng.uniform() * advantage >= 2.0 * (advantage - 1.0) {
            continue;
        }
        let species = out.species[parent];
        // Names are handed out by slot, so slots must not move while any are waiting.
        if new_way_of_life {
            if out.len() < SLOTS {
                mutant.biomass *= FOUNDER_SHARE;
                out.slots[parent].biomass -= mutant.biomass;
                let slot = out.push(UNNAMED, mutant);
                note_founder(slot, &mutant, &r);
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
            if ctx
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
            // Nothing in the air lives on light or chemicals.
            let fits = mutant.medium != Medium::Air || pathway.energy == Energy::Prey;
            if !fits || mutant.energy == pathway.energy {
                return false;
            }
            mutant.energy = pathway.energy;
            return true;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn food_per_gain_is_the_inverse_of_yield() {
        for (yields, food) in YIELD.iter().zip(FOOD_PER_GAIN) {
            assert_eq!(yields * food, 1.0);
        }
    }

    /// Two producers and a predator that eats both.
    fn small_web() -> (Conditions, Vec<Population>, Vec<Rates>, [f32; RESOURCES]) {
        let preset = Preset::find("earth").unwrap();
        let air = Air {
            oxidant: 0.21,
            carbon: 3e-4,
            reduced: 0.0,
        };
        let world = Conditions::new(&preset, &air);
        let climate = CellClimate {
            felt: [288.0; Medium::COUNT],
            pace: [0.5; Medium::COUNT],
            ..Default::default()
        };
        let population = |energy, log_mass| Population {
            traits: Traits {
                log_mass,
                prey_ratio: 2.5,
                temp_optimum: 288.0,
                temp_tolerance: 10.0,
                chem_tolerance: 1.0,
                dispersal: -3.0,
                ..Default::default()
            },
            biomass: 1e-3,
            energy,
            medium: Medium::Water,
        };
        let populations = vec![
            population(Energy::OxygenicLight, -14.0),
            population(Energy::OxygenicLight, -12.5),
            population(Energy::Prey, -11.0),
        ];
        let rates = populations
            .iter()
            .map(|p| rates(p, &world, &climate, false))
            .collect();
        let supply = std::array::from_fn(|i| world.spectrum[i]);
        (world, populations, rates, supply)
    }

    #[test]
    fn food_web_settles_and_every_flow_adds_up() {
        let (world, mut populations, rates, supply) = small_web();
        let mut web = FoodWeb::EMPTY;
        let mut flows = Flows::default();
        for _ in 0..200 {
            flows = balance(&world, &supply, &mut populations, &rates, &mut web);
        }
        for (p, r) in populations.iter().zip(&rates) {
            assert!(
                (web.growth(r, p.energy) - 1.0).abs() < 1e-3,
                "{p:?} is not in balance"
            );
        }
        let activity = |i: usize| populations[i].biomass * rates[i].pace;
        let eaten = rates[2].appetite * activity(2) * web.served(&rates[2]);
        let killed: f32 = (0..3).map(|i| activity(i) * web.hunted(&rates[i])).sum();
        assert!(
            eaten > 0.0 && (killed / eaten - 1.0).abs() < 1e-3,
            "eaten {eaten}, killed {killed}"
        );
        // In balance, everything that is fixed is lost again.
        assert!(
            (flows.lost / flows.fixed.iter().sum::<f32>() - 1.0).abs() < 1e-3,
            "{flows:?}"
        );
    }

    #[test]
    fn slow_worlds_hold_more_biomass_for_the_same_food() {
        let (world, mut fast, mut rates, supply) = small_web();
        let mut slow = fast.clone();
        let mut web = FoodWeb::EMPTY;
        for _ in 0..200 {
            balance(&world, &supply, &mut fast, &rates, &mut web);
        }
        rates.iter_mut().for_each(|r| r.pace *= 0.01);
        for _ in 0..200 {
            balance(&world, &supply, &mut slow, &rates, &mut web);
        }
        for (fast, slow) in fast.iter().zip(&slow) {
            assert!((slow.biomass / fast.biomass / 100.0 - 1.0).abs() < 0.01);
        }
    }

    #[test]
    fn a_population_dies_of_what_got_worse() {
        let (world, mut populations, rates_of, supply) = small_web();
        for _ in 0..200 {
            let mut web = FoodWeb::EMPTY;
            balance(&world, &supply, &mut populations, &rates_of, &mut web);
        }
        let climate = CellClimate {
            felt: [288.0; Medium::COUNT],
            pace: [0.5; Medium::COUNT],
            supply: [1.0; 3],
            ..Default::default()
        };
        let strain_on =
            |i: usize, world: &Conditions, climate: &CellClimate, populations: &[Population]| {
                let mut populations = populations.to_vec();
                let rates: Vec<Rates> = populations
                    .iter()
                    .map(|p| rates(p, world, climate, false))
                    .collect();
                let supply = std::array::from_fn(|i| climate.supply[i / BINS] * world.spectrum[i]);
                let mut web = FoodWeb::EMPTY;
                balance(world, &supply, &mut populations, &rates, &mut web);
                strain(&populations[i], &rates[i], world, climate, &web)
            };
        let [producer, predator] =
            [0, 2].map(|i| Prime::new(1.0, &strain_on(i, &world, &climate, &populations)));

        for (kelvin, cause) in [(265.0, Cause::Cold), (311.0, Cause::Heat)] {
            let climate = CellClimate {
                felt: [kelvin; Medium::COUNT],
                ..climate
            };
            let now = strain_on(0, &world, &climate, &populations);
            assert_eq!(producer.cause(&now), Some(cause));
        }

        let dim = CellClimate {
            supply: [0.1; 3],
            ..climate
        };
        let now = strain_on(0, &world, &dim, &populations);
        assert_eq!(producer.cause(&now), Some(Cause::LittleLight));

        let stale = Conditions::new(
            &Preset::find("earth").unwrap(),
            &Air {
                oxidant: 0.21,
                carbon: 1e-6,
                reduced: 0.0,
            },
        );
        let now = strain_on(0, &stale, &climate, &populations);
        assert_eq!(producer.cause(&now), Some(Cause::Air));

        let mut rivals = populations.clone();
        rivals.push(populations[0]);
        rivals[3].biomass *= 20.0;
        let now = strain_on(0, &world, &climate, &rivals);
        assert_eq!(producer.cause(&now), Some(Cause::Outcompeted));

        let mut hunters = populations.clone();
        hunters[2].biomass *= 50.0;
        let now = strain_on(0, &world, &climate, &hunters);
        assert_eq!(producer.cause(&now), Some(Cause::Eaten));

        let mut barren = populations.clone();
        barren[0].biomass *= 1e-3;
        barren[1].biomass *= 1e-3;
        let now = strain_on(2, &world, &climate, &barren);
        assert_eq!(predator.cause(&now), Some(Cause::ScarcePrey));
    }
}
