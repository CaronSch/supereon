//! Headless runner, used by agents and the gates.

use std::{path::PathBuf, process::ExitCode, time::Instant};

use clap::{Args, Parser, Subcommand};
use sim_core::{Grid, Preset, STEP_YEARS, World};

#[derive(Parser)]
#[command(about = "Runs evolution sandbox worlds without a browser")]
struct Cli {
    /// Worker threads; 0 uses all cores. Results do not depend on it.
    #[arg(long, global = true, default_value_t = 0)]
    threads: usize,
    #[command(subcommand)]
    command: Command,
}

#[derive(Args)]
struct WorldArgs {
    /// Name of a built-in preset, or a path to a preset file.
    #[arg(long, default_value = "earth")]
    preset: String,
    #[arg(long, default_value_t = 1)]
    seed: u64,
    /// Grid subdivision: 5 is 10,242 cells, 3 is 642.
    #[arg(long, default_value_t = 5)]
    level: u32,
}

#[derive(Subcommand)]
enum Command {
    /// Run a world and print its metrics. Fails if a number stops being finite or life dies out.
    Run {
        #[command(flatten)]
        world: WorldArgs,
        /// Million years to run.
        #[arg(long, default_value_t = 50.0)]
        myr: f64,
        /// Million years between reports; by default only the final state is reported.
        #[arg(long)]
        every: Option<f64>,
        /// One JSON object per line instead of a table.
        #[arg(long)]
        json: bool,
        /// Write a snapshot of the final state.
        #[arg(long)]
        save: Option<PathBuf>,
        /// Continue from a snapshot instead of starting a new world.
        #[arg(long)]
        load: Option<PathBuf>,
        /// Print the timeline at the end (table output only).
        #[arg(long)]
        events: bool,
    },
    /// Print the state hash after a number of steps.
    Hash {
        #[command(flatten)]
        world: WorldArgs,
        #[arg(long, default_value_t = 2000)]
        steps: u64,
    },
    /// Measure steps per second on a world that has had time to fill up.
    Bench {
        #[command(flatten)]
        world: WorldArgs,
        #[arg(long)]
        json: bool,
        /// Steps before the measurement starts.
        #[arg(long, default_value_t = 3000)]
        warmup: u64,
        #[arg(long, default_value_t = 1000)]
        steps: u64,
    },
    Presets,
}

type Result<T, E = Box<dyn std::error::Error + Send + Sync>> = std::result::Result<T, E>;

fn main() -> ExitCode {
    let cli = Cli::parse();
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(cli.threads)
        .build()
        .expect("the system can start threads");
    // Stepping from inside the pool saves waking it up for every step.
    match pool.install(|| run(cli.command)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("error: {error}");
            ExitCode::FAILURE
        }
    }
}

fn run(command: Command) -> Result<()> {
    match command {
        Command::Run {
            world,
            myr,
            every,
            json,
            save,
            load,
            events,
        } => {
            let mut world = match load {
                Some(path) => World::from_snapshot(&std::fs::read(path)?)?,
                None => create(&world)?,
            };
            let steps = to_steps(myr);
            let every = every.map_or(steps, to_steps).max(1);
            let start = Instant::now();
            for step in 1..=steps {
                world.step();
                if step % every == 0 || step == steps {
                    report(&world, json, step as f64 / start.elapsed().as_secs_f64())?;
                }
            }
            if events && !json {
                for event in world.events() {
                    println!("{:>9.3} Myr  {}", event.year as f64 / 1e6, event.text);
                }
            }
            if let Some(path) = save {
                std::fs::write(path, world.snapshot())?;
            }
        }
        Command::Hash { world, steps } => {
            let mut world = create(&world)?;
            (0..steps).for_each(|_| world.step());
            println!("{:016x}", world.state_hash());
        }
        Command::Bench {
            world,
            json,
            warmup,
            steps,
        } => {
            let mut world = create(&world)?;
            (0..warmup).for_each(|_| world.step());
            let start = Instant::now();
            (0..steps).for_each(|_| world.step());
            let rate = steps as f64 / start.elapsed().as_secs_f64();
            let threads = rayon::current_num_threads();
            if json {
                println!(
                    "{}",
                    serde_json::json!({ "stepsPerSecond": rate, "threads": threads })
                );
            } else {
                println!("{rate:.1} steps/s on {threads} threads");
            }
        }
        Command::Presets => {
            for preset in Preset::builtin() {
                println!("{:<16} {}", preset.id, preset.description);
            }
        }
    }
    Ok(())
}

fn to_steps(myr: f64) -> u64 {
    (myr * 1e6 / STEP_YEARS as f64).round() as u64
}

fn create(args: &WorldArgs) -> Result<World> {
    let preset = match Preset::find(&args.preset) {
        Some(preset) => preset,
        None => {
            let json = std::fs::read_to_string(&args.preset)
                .map_err(|e| format!("no preset `{}`: {e}", args.preset))?;
            Preset::from_json(&json)?
        }
    };
    if !Grid::LEVELS.contains(&args.level) {
        return Err(format!("--level must be in {:?}", Grid::LEVELS).into());
    }
    Ok(World::new(preset, args.seed, args.level))
}

fn report(world: &World, json: bool, steps_per_second: f64) -> Result<()> {
    let m = world.metrics();
    if json {
        let mut line = serde_json::to_value(&m)?;
        line["stepsPerSecond"] = steps_per_second.into();
        println!("{line}");
    } else {
        let gases = m
            .gases
            .each_ref()
            .map(|gas| format!("{} {:.2e}", gas.name, gas.bar))
            .join("  ");
        println!(
            "{:>7.1} Myr {:>5} species {:>5.1}/cell {:>4.0}% alive {:>8.2} Gt  {:>5.1} K  ice {:>3.0}%  {gases}  max 10^{:.1} kg  {:.0} steps/s",
            m.year as f64 / 1e6,
            m.living_species,
            m.mean_richness,
            m.occupied * 100.0,
            m.biomass,
            m.mean_temperature,
            m.ice_fraction * 100.0,
            m.max_log_mass,
            steps_per_second,
        );
    }
    let finite = m.biomass.is_finite()
        && m.mean_temperature.is_finite()
        && m.gases.iter().all(|g| g.bar.is_finite());
    if !finite {
        return Err(format!("a number is no longer finite in year {}", m.year).into());
    }
    if m.occupied == 0.0 {
        return Err(format!("life died out by year {}", m.year).into());
    }
    Ok(())
}
