//! Why populations and species die out. All of this watches the simulation and never influences it.
//!
//! Each population remembers how strained it was at its best. When it dies out, the cause is
//! whatever has become worse the most since then. A species' cause is the one behind most of the
//! range it lost and never regained.

use serde::{Deserialize, Deserializer, Serialize};
use serde_repr::{Deserialize_repr, Serialize_repr};

use crate::population::SLOTS;

/// Snapshots store the numbers and lists by number, so only ever append.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize_repr, Deserialize_repr)]
#[repr(u8)]
pub enum Cause {
    /// Others took its food or its place.
    Outcompeted = 0,
    /// Its prey became rare.
    ScarcePrey = 1,
    /// Less light, less rain on land, or ice on the sea.
    LittleLight = 2,
    Cold = 3,
    Heat = 4,
    Eaten = 5,
    /// Too much oxidant, or too little of it or of the carbon gas.
    Air = 6,
    Asteroid = 7,
    /// Its last populations changed so much that they count as another species.
    Evolved = 8,
}

impl Cause {
    pub const COUNT: usize = 9;
    pub const ALL: [Self; Self::COUNT] = [
        Self::Outcompeted,
        Self::ScarcePrey,
        Self::LittleLight,
        Self::Cold,
        Self::Heat,
        Self::Eaten,
        Self::Air,
        Self::Asteroid,
        Self::Evolved,
    ];
}

/// What holds a population back, in powers of two: one more halves its growth.
#[derive(Clone, Copy, Debug)]
pub struct Strain {
    /// Competition, scarce prey, little light, temperature, predators and air.
    pub parts: [f32; Strain::PARTS],
    pub too_warm: bool,
}

impl Strain {
    const PARTS: usize = 6;
    /// Lowest value of each part that [`Prime`] can hold.
    const LOW: [f32; Self::PARTS] = [-12.0, 0.0, -6.0, 0.0, 0.0, -4.0];
    /// Steps per power of two in [`Prime`], which leaves room for 16 powers.
    const FINENESS: f32 = 16.0;
}

/// One for each slot of a cell. They stay in place instead of being copied from step to step like
/// the cells, so whoever moves a population moves its prime too.
pub type Primes = [Prime; SLOTS];

/// How a population was doing at its best.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Prime {
    /// Its energy use then, as the upper bits of an `f32`: close to a logarithm in steps of 1/256.
    /// 0 for a population that nobody has looked at yet.
    flow: u16,
    strain: [u8; Strain::PARTS],
}

impl Prime {
    /// Taken off `flow` at every look, so that a lasting change becomes the new normal. The best
    /// fades by half in 32 looks.
    const FADE: u16 = 8;

    fn level(flow: f32) -> u16 {
        (flow.to_bits() >> 15) as u16
    }

    pub fn new(flow: f32, strain: &Strain) -> Self {
        Self {
            flow: Self::level(flow),
            // Casts saturate.
            strain: std::array::from_fn(|i| {
                ((strain.parts[i] - Strain::LOW[i]) * Strain::FINENESS + 0.5) as u8
            }),
        }
    }

    /// Compares the population with its best, which it may have reached now.
    #[inline(always)]
    pub fn look(&mut self, flow: f32, strain: impl FnOnce() -> Strain) {
        self.flow = self.flow.saturating_sub(Self::FADE);
        if Self::level(flow) >= self.flow {
            *self = Self::new(flow, &strain());
        }
    }

    /// Why the population dies under this strain, unless it is not known how it did before.
    pub fn cause(&self, now: &Strain) -> Option<Cause> {
        if self.flow == 0 {
            return None;
        }
        let worse =
            |i: usize| now.parts[i] - (Strain::LOW[i] + self.strain[i] as f32 / Strain::FINENESS);
        let mut worst = 0;
        for i in 1..Strain::PARTS {
            if worse(i) > worse(worst) {
                worst = i;
            }
        }
        Some(match worst {
            0 => Cause::Outcompeted,
            1 => Cause::ScarcePrey,
            2 => Cause::LittleLight,
            3 if now.too_warm => Cause::Heat,
            3 => Cause::Cold,
            4 => Cause::Eaten,
            _ => Cause::Air,
        })
    }

    /// For snapshots.
    pub fn to_words(self) -> [u32; 2] {
        let [low, high] = self.flow.to_le_bytes();
        let [a, b, c, d, e, f] = self.strain;
        [[low, high, a, b], [c, d, e, f]].map(u32::from_le_bytes)
    }

    pub fn from_words(words: [u32; 2]) -> Self {
        let [[low, high, a, b], [c, d, e, f]] = words.map(u32::to_le_bytes);
        Self {
            flow: u16::from_le_bytes([low, high]),
            strain: [a, b, c, d, e, f],
        }
    }
}

/// The range a living species has lost, by cause.
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Decline {
    /// Populations lost since the last census.
    #[serde(deserialize_with = "padded")]
    losses: [u32; Cause::COUNT],
    /// Cells lost and not regained. Older losses count for less.
    #[serde(deserialize_with = "padded")]
    missing: [f32; Cause::COUNT],
}

impl Decline {
    /// Share of old losses that still counts at the next census: half after 690,000 years.
    const KEPT: f32 = 0.99;

    pub fn lose(&mut self, cause: Cause) {
        self.losses[cause as usize] += 1;
    }

    /// Closes the books on the time since the last census. Populations at the edge of a range come
    /// and go all the time, so only what the range lost on balance counts.
    pub fn census(&mut self, before: u32, now: u32) {
        let lost = before as f32 - now as f32;
        let missing: f32 = self.missing.iter().sum();
        let kept = if lost < 0.0 && missing > 0.0 {
            crate::math::max(1.0 + lost / missing, 0.0)
        } else {
            1.0
        };
        let losses: u32 = self.losses.iter().sum();
        let share = crate::math::max(lost, 0.0) / losses.max(1) as f32;
        for (missing, &losses) in self.missing.iter_mut().zip(&self.losses) {
            *missing = *missing * kept * Self::KEPT + losses as f32 * share;
        }
        self.losses = [0; Cause::COUNT];
    }

    /// The cause behind most of the missing range.
    pub fn cause(&self) -> Option<Cause> {
        let mut most = 0;
        for i in 1..Cause::COUNT {
            if self.missing[i] > self.missing[most] {
                most = i;
            }
        }
        (self.missing[most] > 0.0).then_some(Cause::ALL[most])
    }
}

/// Reads a list by cause that may come from a build that knew fewer causes.
pub fn padded<'de, D, T>(deserializer: D) -> Result<[T; Cause::COUNT], D::Error>
where
    D: Deserializer<'de>,
    T: Copy + Default + Deserialize<'de>,
{
    let list = Vec::<T>::deserialize(deserializer)?;
    Ok(std::array::from_fn(|i| {
        list.get(i).copied().unwrap_or_default()
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_prime_survives_a_snapshot_and_fades() {
        let strain = Strain {
            parts: [-11.0, 0.5, 9.0, 15.0, 3.0, -2.6],
            too_warm: false,
        };
        let mut prime = Prime::new(1e-3, &strain);
        assert_eq!(Prime::from_words(prime.to_words()), prime);

        prime.look(0.9e-3, || panic!("this is not a new best"));
        for _ in 0..100 {
            prime.look(0.4e-3, || strain);
        }
        assert_eq!(prime.flow, Prime::level(0.4e-3), "the old best has faded");
    }

    #[test]
    fn numbers_match_the_list() {
        for (i, cause) in Cause::ALL.into_iter().enumerate() {
            assert_eq!(cause as usize, i);
        }
    }

    #[test]
    fn only_range_that_stays_lost_counts() {
        let mut decline = Decline::default();
        // The cold takes and gives back the same edge for a million years.
        for _ in 0..50 {
            (0..30).for_each(|_| decline.lose(Cause::Cold));
            decline.census(500, 470);
            decline.census(470, 500);
        }
        assert_eq!(decline.cause(), None);

        // Then a competitor takes over, while the edge still comes and goes.
        for left in (0..500).rev().step_by(50) {
            (0..60).for_each(|_| decline.lose(Cause::Outcompeted));
            (0..10).for_each(|_| decline.lose(Cause::Cold));
            decline.census(left + 1, left.saturating_sub(49));
        }
        assert_eq!(decline.cause(), Some(Cause::Outcompeted));
    }

    #[test]
    fn a_sudden_end_outweighs_an_old_decline() {
        let mut decline = Decline::default();
        decline.lose(Cause::Outcompeted);
        decline.census(1000, 500);
        for _ in 0..200 {
            decline.census(500, 500);
        }
        decline.lose(Cause::Asteroid);
        decline.census(500, 0);
        assert_eq!(decline.cause(), Some(Cause::Asteroid));
    }
}
