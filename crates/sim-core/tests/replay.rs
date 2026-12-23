//! The guarantees that rewind and the gates rely on.

use sim_core::{Action, Cause, Preset, SnapshotError, World};

fn earth(seed: u64) -> World {
    World::new(Preset::find("earth").unwrap(), seed, 2)
}

fn run(world: &mut World, steps: usize) {
    (0..steps).for_each(|_| world.step());
}

/// Every species on record and why it died out.
fn fates(world: &World) -> Vec<(u32, Option<Cause>)> {
    let tree = world.species_tree();
    tree.iter().map(|s| (s.id, s.cause)).collect()
}

#[test]
fn result_does_not_depend_on_the_thread_count() {
    let hash = |threads| {
        let pool = rayon::ThreadPoolBuilder::new()
            .num_threads(threads)
            .build()
            .unwrap();
        pool.install(|| {
            let mut world = earth(7);
            run(&mut world, 1500);
            (world.state_hash(), world.metrics().extinctions)
        })
    };
    assert_eq!(hash(1), hash(8));
}

#[test]
fn seeds_make_different_worlds() {
    let (mut a, mut b) = (earth(1), earth(2));
    run(&mut a, 100);
    run(&mut b, 100);
    assert_ne!(a.state_hash(), b.state_hash());
}

#[test]
fn a_loaded_snapshot_continues_exactly_like_the_original() {
    let mut original = earth(3);
    run(&mut original, 1234);
    let mut loaded = World::from_snapshot(&original.snapshot()).unwrap();
    assert_eq!(loaded.state_hash(), original.state_hash());
    run(&mut original, 1500);
    run(&mut loaded, 1500);
    assert_eq!(loaded.state_hash(), original.state_hash());
    assert_eq!(loaded.events().len(), original.events().len());
    assert_eq!(fates(&loaded), fates(&original));
    let extinctions = original.metrics().extinctions;
    assert_eq!(loaded.metrics().extinctions, extinctions);
    assert!(extinctions.iter().sum::<u32>() > 0);
}

#[test]
fn replaying_the_action_log_repeats_history() {
    let mut original = earth(4);
    run(&mut original, 200);
    let snapshot = original.snapshot();
    run(&mut original, 100);
    original.act(Action::Asteroid {
        cell: 5,
        diameter_km: 12.0,
    });
    run(&mut original, 300);

    let mut replayed = World::from_snapshot(&snapshot).unwrap();
    replayed.replay_actions(original.actions());
    run(&mut replayed, 400);
    assert_eq!(replayed.state_hash(), original.state_hash());
    assert_eq!(fates(&replayed), fates(&original));

    let mut quiet = World::from_snapshot(&snapshot).unwrap();
    run(&mut quiet, 400);
    assert_ne!(
        quiet.state_hash(),
        original.state_hash(),
        "the asteroid must matter"
    );
}

#[test]
fn a_new_action_in_the_past_replaces_the_later_ones() {
    let mut world = earth(5);
    run(&mut world, 10);
    let snapshot = world.snapshot();
    run(&mut world, 10);
    world.act(Action::Asteroid {
        cell: 1,
        diameter_km: 5.0,
    });
    let log = world.actions().to_vec();

    let mut past = World::from_snapshot(&snapshot).unwrap();
    past.replay_actions(&log);
    past.act(Action::Asteroid {
        cell: 2,
        diameter_km: 5.0,
    });
    assert_eq!(past.actions().len(), 1);
    assert_eq!(past.actions()[0].year, 10_000);
}

#[test]
fn snapshots_from_builds_with_fewer_fields_load() {
    let mut world = earth(6);
    run(&mut world, 50);
    let bytes = world.snapshot();
    // Pretend an older build wrote it, by renaming a header field and an array it did not know.
    let length = u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;
    let header = std::str::from_utf8(&bytes[12..12 + length]).unwrap();
    let old = header
        .replace("\"dimming\"", "\"dimness\"")
        .replace("\"declines\"", "\"declined\"")
        .replace("\"extinctions\"", "\"extinctionz\"")
        .replace("\"cause\"", "\"cough\"")
        .replace("[\"primeFlow\"", "[\"primeFlux\"")
        .replace("[\"hue\"", "[\"hux\"");
    assert_ne!(old, header);
    let old = [&bytes[..12], old.as_bytes(), &bytes[12 + length..]].concat();
    let mut loaded = World::from_snapshot(&old).unwrap();
    run(&mut loaded, 50);
    assert!(loaded.metrics().living_species > 0);
}

#[test]
fn damaged_snapshots_are_refused() {
    let bytes = earth(8).snapshot();
    assert_eq!(
        World::from_snapshot(b"hello").err(),
        Some(SnapshotError::NotASnapshot)
    );
    assert_eq!(
        World::from_snapshot(&bytes[..bytes.len() - 1]).err(),
        Some(SnapshotError::Truncated)
    );
}

#[test]
fn every_preset_keeps_life_going_with_finite_numbers() {
    for preset in Preset::builtin() {
        let id = preset.id.clone();
        let mut world = World::new(preset, 1, 2);
        run(&mut world, 1500);
        let metrics = world.metrics();
        assert!(metrics.living_species > 0, "{id}: life died out");
        assert!(
            metrics.biomass.is_finite() && metrics.mean_temperature.is_finite(),
            "{id}: not finite"
        );
        assert!(
            metrics
                .gases
                .iter()
                .all(|gas| gas.bar.is_finite() && gas.bar >= 0.0),
            "{id}: gases"
        );
    }
}
