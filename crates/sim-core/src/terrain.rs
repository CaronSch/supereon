//! Terrain, generated once per world and stored with it.

use crate::{
    grid::Grid,
    math::{clamp, exp2, max, min, smoothstep},
    population::Medium,
    preset::Preset,
    rng::{Purpose, Rng},
};

pub struct Terrain {
    /// Metres above sea level.
    pub elevation: Vec<f32>,
    /// Fertility of the ground or water, about 0.2 to 1.
    pub nutrients: Vec<f32>,
    /// Chemical energy relative to the planet's mean.
    pub vents: Vec<f32>,
    /// Derived from `elevation`; not saved.
    pub derived: Derived,
}

#[derive(Default)]
pub struct Derived {
    /// Share of the cell covered by liquid: all of the sea, and lakes and rivers on land.
    pub liquid_share: Vec<f32>,
    /// Moisture that reaches the cell from the sea, 0..1.
    pub moisture: Vec<f32>,
    /// Bit per [`Medium`] that can live in the cell.
    pub media: Vec<u8>,
    /// Neighbours that allow each medium.
    pub open: Vec<[u8; Medium::COUNT]>,
}

impl Terrain {
    pub fn new(grid: &Grid, preset: &Preset, seed: u64) -> Self {
        let mut rng = Rng::new(seed, Purpose::Terrain).at(0, 0);
        let continents = Noise::new(&mut rng);
        let ridges = Noise::new(&mut rng);
        let soil = Noise::new(&mut rng);
        let heat = Noise::new(&mut rng);

        let raw: Vec<f32> = grid
            .positions
            .iter()
            .map(|&p| {
                let base = continents.fractal(p, 1.6, 5);
                let ridge = 1.0 - 2.0 * ridges.fractal(p, 2.4, 4).abs();
                base + 0.35 * ridge * smoothstep(-0.1, 0.4, base)
            })
            .collect();
        let mut sorted = raw.clone();
        sorted.sort_by(f32::total_cmp);
        let sea = sorted
            [((sorted.len() - 1) as f32 * clamp(preset.planet.liquid_fraction, 0.0, 1.0)) as usize];
        let (low, high) = (sorted[0], sorted[sorted.len() - 1]);
        let relief = preset.planet.relief_m;
        let elevation: Vec<f32> = raw
            .iter()
            .map(|&x| {
                if x > sea {
                    let t = (x - sea) / max(high - sea, 1e-3);
                    max(relief * t * t, 1.0)
                } else {
                    // Shelves near the coast, then a steep drop.
                    let t = (sea - x) / max(sea - low, 1e-3);
                    -relief * smoothstep(0.0, 0.8, t) - 1.0
                }
            })
            .collect();

        let nutrients = grid
            .positions
            .iter()
            .zip(&elevation)
            .map(|(&p, &height)| {
                let shelf = smoothstep(-2500.0, -100.0, height) * 0.4;
                clamp(
                    0.55 + 0.5 * soil.fractal(p, 3.0, 3)
                        + if height < 0.0 { shelf - 0.15 } else { 0.0 },
                    0.2,
                    1.0,
                )
            })
            .collect();
        let vents = grid
            .positions
            .iter()
            .map(|&p| exp2(4.0 * heat.fractal(p, 4.0, 3)))
            .collect();
        let derived = Derived::new(grid, &elevation);
        Self {
            elevation,
            nutrients,
            vents,
            derived,
        }
    }
}

impl Derived {
    pub fn new(grid: &Grid, elevation: &[f32]) -> Self {
        // Kilometre-scale distances from the coast, by breadth-first search.
        let cell_km = 7000.0 / (1u32 << grid.level) as f32;
        let mut hops = vec![u32::MAX; grid.len()];
        let mut front: Vec<usize> = (0..grid.len()).filter(|&c| elevation[c] < 0.0).collect();
        for &c in &front {
            hops[c] = 0;
        }
        let mut distance = 0;
        while !front.is_empty() {
            distance += 1;
            let mut next = vec![];
            for &c in &front {
                for n in grid.around(c) {
                    if hops[n] == u32::MAX {
                        hops[n] = distance;
                        next.push(n);
                    }
                }
            }
            front = next;
        }
        let moisture: Vec<f32> = hops
            .iter()
            .map(|&h| 0.15 + 0.85 * exp2(-(min(h as f32, 1000.0) * cell_km) / 1500.0))
            .collect();
        let liquid_share: Vec<f32> = elevation
            .iter()
            .zip(&moisture)
            .map(|(&height, &moisture)| {
                if height < 0.0 {
                    1.0
                } else {
                    // Lowlands near the sea have lakes, rivers and deltas.
                    0.15 * moisture * smoothstep(1500.0, 100.0, height)
                }
            })
            .collect();
        let media: Vec<u8> = elevation
            .iter()
            .zip(&liquid_share)
            .map(|(&height, &liquid)| {
                let mut mask = 1 << Medium::Air as u8;
                if liquid > 0.01 {
                    mask |= 1 << Medium::Water as u8;
                }
                if height >= 0.0 {
                    mask |= 1 << Medium::Land as u8;
                }
                mask
            })
            .collect();
        let open = (0..grid.len())
            .map(|c| {
                let mut counts = [0; Medium::COUNT];
                for n in grid.around(c) {
                    for (medium, count) in counts.iter_mut().enumerate() {
                        *count += media[n] >> medium & 1;
                    }
                }
                counts
            })
            .collect();
        Self {
            liquid_share,
            moisture,
            media,
            open,
        }
    }
}

/// Gradient noise on a hashed 3-D lattice.
struct Noise {
    permutation: [u8; 256],
    offset: [f32; 3],
}

impl Noise {
    fn new(rng: &mut Rng) -> Self {
        let mut permutation: [u8; 256] = std::array::from_fn(|i| i as u8);
        for i in (1..256).rev() {
            permutation.swap(i, rng.below(i as u32 + 1) as usize);
        }
        Self {
            permutation,
            offset: std::array::from_fn(|_| rng.uniform() * 64.0),
        }
    }

    fn fractal(&self, p: [f32; 3], frequency: f32, octaves: u32) -> f32 {
        let (mut sum, mut amplitude, mut frequency, mut total) = (0.0, 1.0, frequency, 0.0);
        for _ in 0..octaves {
            sum += amplitude * self.at(p.map(|x| x * frequency));
            total += amplitude;
            amplitude *= 0.5;
            frequency *= 2.0;
        }
        1.6 * sum / total
    }

    fn at(&self, p: [f32; 3]) -> f32 {
        let p: [f32; 3] = std::array::from_fn(|i| p[i] + self.offset[i]);
        let cell = p.map(|x| x.floor());
        let f: [f32; 3] = std::array::from_fn(|i| p[i] - cell[i]);
        let ease = f.map(|t| t * t * t * (t * (t * 6.0 - 15.0) + 10.0));
        let mut sum = 0.0;
        for corner in 0..8 {
            let d: [usize; 3] = [corner & 1, corner >> 1 & 1, corner >> 2 & 1];
            let mut hash = 0u8;
            let mut weight = 1.0;
            for i in 0..3 {
                let lattice = cell[i] as i32 + d[i] as i32;
                hash = self.permutation[((hash as i32 + lattice) & 255) as usize];
                weight *= if d[i] == 1 { ease[i] } else { 1.0 - ease[i] };
            }
            // One of the twelve cube-edge directions.
            let [x, y, z]: [f32; 3] = std::array::from_fn(|i| f[i] - d[i] as f32);
            let (u, v) = match hash % 12 {
                0..4 => (x, y),
                4..8 => (x, z),
                _ => (y, z),
            };
            sum +=
                weight * (if hash & 1 == 0 { u } else { -u } + if hash & 2 == 0 { v } else { -v });
        }
        sum
    }
}
