//! Random numbers: ChaCha8, with an independent stream per (step, cell).
//!
//! A cell needs a few dozen numbers per step. This produces one block of 16 at a time, where
//! `rand_chacha` always computes 64.

/// What a stream is used for, so that two uses in the same step never share numbers.
#[derive(Clone, Copy)]
pub enum Purpose {
    Terrain = 1,
    Founding = 2,
    Evolution = 3,
    Impact = 4,
    Eruption = 5,
}

pub struct Rng {
    key: [u32; 8],
    stream: u32,
    block: u64,
    words: [u32; 16],
    used: usize,
}

impl Rng {
    /// The base generator of a purpose; [`Rng::at`] derives the ones to draw from.
    pub fn new(seed: u64, purpose: Purpose) -> Self {
        let key = [
            seed as u32,
            (seed >> 32) as u32,
            purpose as u32,
            0,
            0,
            0,
            0,
            0,
        ];
        Self {
            key,
            stream: 0,
            block: 0,
            words: [0; 16],
            used: 16,
        }
    }

    /// The stream of one cell in one step.
    pub fn at(&self, step: u64, cell: u32) -> Self {
        Self {
            key: self.key,
            stream: cell,
            // 256 blocks per step and cell are far more than a cell can use.
            block: step << 8,
            words: [0; 16],
            used: 16,
        }
    }

    #[inline(always)]
    pub fn word(&mut self) -> u32 {
        if self.used == 16 {
            self.refill();
        }
        let word = self.words[self.used % 16];
        self.used += 1;
        word
    }

    #[inline(never)]
    fn refill(&mut self) {
        self.words = chacha8(&self.key, self.block, self.stream);
        self.block += 1;
        self.used = 0;
    }

    /// Uniform in [0, 1).
    #[inline]
    pub fn uniform(&mut self) -> f32 {
        (self.word() >> 8) as f32 * (1.0 / 16_777_216.0)
    }

    #[inline]
    pub fn below(&mut self, n: u32) -> u32 {
        ((self.word() as u64 * n as u64) >> 32) as u32
    }

    /// Standard normal, approximated by 24 coin flips plus a uniform fraction.
    #[inline]
    pub fn normal(&mut self) -> f32 {
        let word = self.word();
        let flips = (word & 0x00ff_ffff).count_ones() as f32;
        let fraction = (word >> 24) as f32 * (1.0 / 256.0) - 0.498;
        // Variance: 24 / 4 for the flips, 1 / 12 for the fraction.
        (flips - 12.0 + fraction) * 0.405_4
    }

    /// Poisson count for a small mean, by inversion.
    #[inline]
    pub fn poisson(&mut self, mean: f32) -> u32 {
        let mut left = self.uniform();
        let mut p = crate::math::exp2(-mean * std::f32::consts::LOG2_E);
        let mut count = 0;
        while left >= p && count < 32 {
            left -= p;
            count += 1;
            p *= mean / count as f32;
        }
        count
    }
}

type Row = [u32; 4];

/// One block of the ChaCha stream cipher with 8 rounds.
fn chacha8(key: &[u32; 8], block: u64, stream: u32) -> [u32; 16] {
    let start: [Row; 4] = [
        [0x6170_7865, 0x3320_646e, 0x7962_2d32, 0x6b20_6574],
        [key[0], key[1], key[2], key[3]],
        [key[4], key[5], key[6], key[7]],
        [block as u32, (block >> 32) as u32, stream, 0],
    ];
    let mut rows = start;
    for _ in 0..4 {
        mix_columns(&mut rows);
        // Turn the rows so that the diagonals become columns, and back.
        let [a, b, c, d] = rows;
        rows = [a, turn::<1>(b), turn::<2>(c), turn::<3>(d)];
        mix_columns(&mut rows);
        let [a, b, c, d] = rows;
        rows = [a, turn::<3>(b), turn::<2>(c), turn::<1>(d)];
    }
    std::array::from_fn(|i| rows[i / 4][i % 4].wrapping_add(start[i / 4][i % 4]))
}

#[inline(always)]
fn mix_columns([a, b, c, d]: &mut [Row; 4]) {
    for i in 0..4 {
        a[i] = a[i].wrapping_add(b[i]);
        d[i] = (d[i] ^ a[i]).rotate_left(16);
        c[i] = c[i].wrapping_add(d[i]);
        b[i] = (b[i] ^ c[i]).rotate_left(12);
        a[i] = a[i].wrapping_add(b[i]);
        d[i] = (d[i] ^ a[i]).rotate_left(8);
        c[i] = c[i].wrapping_add(d[i]);
        b[i] = (b[i] ^ c[i]).rotate_left(7);
    }
}

#[inline(always)]
fn turn<const BY: usize>(row: Row) -> Row {
    std::array::from_fn(|i| row[(i + BY) % 4])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_match_the_reference_implementation() {
        use rand_chacha::rand_core::{Rng as _, SeedableRng};
        let seed = 0x1234_5678_9abc_def0u64;
        let mut key = [0; 32];
        key[..8].copy_from_slice(&seed.to_le_bytes());
        key[8] = Purpose::Evolution as u8;
        let mut reference = rand_chacha::ChaCha8Rng::from_seed(key);
        reference.set_stream(77);
        reference.set_word_pos(5 << 12);
        let mut own = Rng::new(seed, Purpose::Evolution).at(5, 77);
        for _ in 0..40 {
            assert_eq!(own.word(), reference.next_u32());
        }
    }

    #[test]
    fn samplers_have_the_right_moments() {
        let mut rng = Rng::new(1, Purpose::Evolution).at(3, 7);
        let n = 100_000;
        let (mut sum, mut squares, mut events) = (0.0f64, 0.0f64, 0);
        for _ in 0..n {
            let x = rng.normal() as f64;
            sum += x;
            squares += x * x;
            events += rng.poisson(0.7);
        }
        assert!((sum / n as f64).abs() < 0.02);
        assert!((squares / n as f64 - 1.0).abs() < 0.02);
        assert!((events as f64 / n as f64 - 0.7).abs() < 0.02);
    }

    #[test]
    fn cells_and_steps_have_different_streams() {
        let base = Rng::new(1, Purpose::Evolution);
        let first = |step, cell| base.at(step, cell).word();
        assert_eq!(first(1, 1), first(1, 1));
        assert_ne!(first(1, 1), first(1, 2));
        assert_ne!(first(1, 1), first(2, 1));
    }
}
