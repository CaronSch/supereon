//! Maths that gives the same bits on every target.
//!
//! `std`'s transcendental functions call the platform's library and `f32::min`/`max` may pick either
//! zero, so both are off limits in this crate. Plain arithmetic and `sqrt` are exact everywhere.

pub use libm::{acosf, asinf, atan2f, cos, exp, log, log10, log10f, pow, sin};

#[inline(always)]
pub fn min(a: f32, b: f32) -> f32 {
    if a < b { a } else { b }
}

#[inline(always)]
pub fn max(a: f32, b: f32) -> f32 {
    if a > b { a } else { b }
}

#[inline(always)]
pub fn clamp(x: f32, lo: f32, hi: f32) -> f32 {
    min(max(x, lo), hi)
}

#[inline(always)]
pub fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

pub fn smoothstep(lo: f32, hi: f32, x: f32) -> f32 {
    let t = clamp((x - lo) / (hi - lo), 0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

pub const LOG2_10: f32 = std::f32::consts::LOG2_10;

/// 2^x with a relative error below 1e-6. Branch-free, so loops over it vectorise.
#[inline(always)]
pub fn exp2(x: f32) -> f32 {
    // Adding and subtracting 1.5 * 2^23 rounds to the nearest integer.
    const ROUND: f32 = 12_582_912.0;
    let x = clamp(x, -126.0, 126.0);
    let whole = (x + ROUND) - ROUND;
    let t = (x - whole) * std::f32::consts::LN_2;
    let series = 1.0
        + t * (1.0
            + t * (0.5
                + t * (1.0 / 6.0 + t * (1.0 / 24.0 + t * (1.0 / 120.0 + t * (1.0 / 720.0))))));
    series * f32::from_bits(((whole as i32 + 127) as u32) << 23)
}

#[inline(always)]
pub fn exp10(x: f32) -> f32 {
    exp2(x * LOG2_10)
}

/// log2 of a positive number, within 0.01.
#[inline(always)]
pub fn rough_log2(x: f32) -> f32 {
    let bits = x.to_bits();
    let whole = (bits >> 23) as f32 - 127.0;
    let part = (bits & 0x7f_ffff) as f32 * (1.0 / 8_388_608.0);
    whole + part + 0.3466 * part * (1.0 - part)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exp2_is_accurate_over_its_range() {
        for i in -1000..1000 {
            let x = i as f32 * 0.1003;
            let exact = pow(2.0, x as f64);
            assert!(((exp2(x) as f64 - exact) / exact).abs() < 1e-6, "2^{x}");
        }
    }

    #[test]
    fn rough_log2_is_close_to_the_inverse() {
        for i in -1000..1000 {
            let x = i as f32 * 0.1003;
            assert!((rough_log2(exp2(x)) - x).abs() < 0.01, "{x}");
        }
    }
}
