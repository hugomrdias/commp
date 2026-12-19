//! FR32 padding: 127 payload bytes (a quad) become 4 field elements of 254
//! bits, stored in 128 bytes

use crate::{IN_BYTES_PER_QUAD, OUT_BYTES_PER_QUAD};

/// Clears the top 2 bits of a little-endian `u64`, the last 2 bits of an Fr
const LIMB_MASK: u64 = u64::MAX >> 2;

/// FR32 pad a 127-byte quad into a 128-byte output buffer
///
/// FR32 inserts 2 zero bits every 254 bits (31.75 bytes): Fr element `k`
/// is the source shifted left by `2k` bits, its top 2 bits cleared.
///
/// On wasm32 with SIMD128, shifts all 8 `v128` chunks directly in registers
/// without intermediate stack arrays.
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(never)]
pub fn fr32_pad(source: &[u8], output: &mut [u8; OUT_BYTES_PER_QUAD]) {
    use core::arch::wasm32::*;

    let source: &[u8; IN_BYTES_PER_QUAD] = source[..IN_BYTES_PER_QUAD].try_into().unwrap();
    let src = source.as_ptr();
    let dst = output.as_mut_ptr();
    let mask_top2 = u64x2(u64::MAX, LIMB_MASK);
    let zero = u64x2_splat(0);

    #[inline(always)]
    fn shift_left(prev: v128, cur: v128, s: u32) -> v128 {
        let carry_src = u64x2_shuffle::<1, 2>(prev, cur);
        v128_or(i64x2_shl(cur, s), u64x2_shr(carry_src, 64 - s))
    }

    // SAFETY: `source` is 127 bytes (max read is 111 + 16 = 127), `output` is
    // 128 bytes; wasm32 v128 loads/stores have no alignment requirement.
    unsafe {
        let v0 = v128_load(src as *const v128);
        let v1 = v128_load(src.add(16) as *const v128);
        let v2 = v128_load(src.add(32) as *const v128);
        let v3 = v128_load(src.add(48) as *const v128);
        let v4 = v128_load(src.add(64) as *const v128);
        let v5 = v128_load(src.add(80) as *const v128);

        // Element 0 (shift 0)
        v128_store(dst as *mut v128, v0);
        v128_store(dst.add(16) as *mut v128, v128_and(v1, mask_top2));

        // Element 1 (shift 2)
        v128_store(dst.add(32) as *mut v128, shift_left(v1, v2, 2));
        v128_store(
            dst.add(48) as *mut v128,
            v128_and(shift_left(v2, v3, 2), mask_top2),
        );

        // Element 2 (shift 4)
        v128_store(dst.add(64) as *mut v128, shift_left(v3, v4, 4));
        v128_store(
            dst.add(80) as *mut v128,
            v128_and(shift_left(v4, v5, 4), mask_top2),
        );

        // Element 3 (shift 6 = load src[95..127] and shift right by 2; top 2 bits of byte 127 are 0)
        let r0 = v128_load(src.add(95) as *const v128);
        let r1 = v128_load(src.add(111) as *const v128);
        let r0_hi = u64x2_shuffle::<1, 2>(r0, r1);
        let r1_hi = u64x2_shuffle::<1, 2>(r1, zero);
        v128_store(
            dst.add(96) as *mut v128,
            v128_or(u64x2_shr(r0, 2), i64x2_shl(r0_hi, 62)),
        );
        v128_store(
            dst.add(112) as *mut v128,
            v128_or(u64x2_shr(r1, 2), i64x2_shl(r1_hi, 62)),
        );
    }
}

/// FR32 pad a 127-byte quad into a 128-byte output buffer
///
/// FR32 inserts 2 zero bits every 254 bits (31.75 bytes): Fr element `k`
/// is the source shifted left by `2k` bits, its top 2 bits cleared.
///
/// Works on the quad as 16 little-endian `u64`s, so each shift moves 64
/// bits at once and the carry from the byte below comes from the limb
/// below. ~7x faster than shifting byte by byte, and LLVM vectorizes it.
#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
#[inline(always)]
pub fn fr32_pad(source: &[u8], output: &mut [u8; OUT_BYTES_PER_QUAD]) {
    let source: &[u8; IN_BYTES_PER_QUAD] = source[..IN_BYTES_PER_QUAD].try_into().unwrap();
    // The 128th source byte is past the quad: zero, so the last output
    // byte is only the top 6 bits of source[126]
    let mut limbs = [0u64; 16];
    for (limb, bytes) in limbs.iter_mut().zip(source.as_chunks::<8>().0) {
        *limb = u64::from_le_bytes(*bytes);
    }
    let mut last = [0u8; 8];
    last[..7].copy_from_slice(&source[120..]);
    limbs[15] = u64::from_le_bytes(last);

    let mut out = [0u64; 16];
    out[..4].copy_from_slice(&limbs[..4]);
    out[3] &= LIMB_MASK;
    for k in 1..4 {
        let shift = 2 * k as u32;
        for i in 4 * k..4 * k + 4 {
            out[i] = (limbs[i] << shift) | (limbs[i - 1] >> (64 - shift));
        }
        out[4 * k + 3] &= LIMB_MASK;
    }

    for (bytes, limb) in output.as_chunks_mut::<8>().0.iter_mut().zip(out) {
        *bytes = limb.to_le_bytes();
    }
}

/// FR32 pad `out.len()` consecutive 127-byte quads from `input` into `out`
#[inline]
pub fn fr32_pad_chunks(input: &[u8], out: &mut [core::mem::MaybeUninit<[u8; OUT_BYTES_PER_QUAD]>]) {
    let quads = input.as_chunks::<IN_BYTES_PER_QUAD>().0;
    debug_assert_eq!(quads.len(), out.len());
    #[cfg(target_arch = "x86_64")]
    {
        if std::arch::is_x86_feature_detected!("avx2") {
            // SAFETY: AVX2 support checked above, and lengths match `out.len()`
            unsafe { fr32_pad_chunks_avx2(quads, out) };
            return;
        }
    }
    for (quad, dst) in quads.iter().zip(out.iter_mut()) {
        // SAFETY: `fr32_pad` writes all 128 bytes without reading `output`
        unsafe {
            fr32_pad(quad, &mut *dst.as_mut_ptr());
        }
    }
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2")]
unsafe fn fr32_pad_chunks_avx2(
    quads: &[[u8; IN_BYTES_PER_QUAD]],
    out: &mut [core::mem::MaybeUninit<[u8; OUT_BYTES_PER_QUAD]>],
) {
    use core::arch::x86_64::*;

    let mask_top2 = _mm256_set_epi64x(LIMB_MASK as i64, -1, -1, -1);
    let mask_q3_zero = _mm256_set_epi64x(0, -1, -1, -1);

    for (quad, dst_slot) in quads.iter().zip(out.iter_mut()) {
        let src = quad.as_ptr();
        let dst = dst_slot.as_mut_ptr() as *mut u8;

        // Element 0 (shift 0)
        let e0 = _mm256_and_si256(_mm256_loadu_si256(src as *const __m256i), mask_top2);
        _mm256_storeu_si256(dst as *mut __m256i, e0);

        // Element 1 (shift 2)
        let cur1 = _mm256_loadu_si256(src.add(32) as *const __m256i);
        let prev1 = _mm256_loadu_si256(src.add(24) as *const __m256i);
        let e1 = _mm256_or_si256(_mm256_slli_epi64::<2>(cur1), _mm256_srli_epi64::<62>(prev1));
        _mm256_storeu_si256(dst.add(32) as *mut __m256i, _mm256_and_si256(e1, mask_top2));

        // Element 2 (shift 4)
        let cur2 = _mm256_loadu_si256(src.add(64) as *const __m256i);
        let prev2 = _mm256_loadu_si256(src.add(56) as *const __m256i);
        let e2 = _mm256_or_si256(_mm256_slli_epi64::<4>(cur2), _mm256_srli_epi64::<60>(prev2));
        _mm256_storeu_si256(dst.add(64) as *mut __m256i, _mm256_and_si256(e2, mask_top2));

        // Element 3 (shift 6: reads bytes 95..127 and shifts right by 2; top 2 bits of byte 127 are 0)
        let r = _mm256_loadu_si256(src.add(95) as *const __m256i);
        let r_next = _mm256_and_si256(_mm256_permute4x64_epi64::<0x39>(r), mask_q3_zero);
        let e3 = _mm256_or_si256(_mm256_srli_epi64::<2>(r), _mm256_slli_epi64::<62>(r_next));
        _mm256_storeu_si256(dst.add(96) as *mut __m256i, e3);
    }
}

/// Zero padding needed to round a payload up to a power-of-two number of quads
///
/// Matches `Unpadded.toPadding` in data-segment and `unpaddedToPadding` in
/// synapse-core. Computed in `u64` so it can't overflow on wasm32.
#[inline]
pub fn zero_padding(payload_size: u64) -> u64 {
    let quads = payload_size
        .div_ceil(IN_BYTES_PER_QUAD as u64)
        .max(1)
        .next_power_of_two();
    quads * IN_BYTES_PER_QUAD as u64 - payload_size
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_fr32_pad() {
        let input = [0x42u8; IN_BYTES_PER_QUAD];
        let mut output = [0u8; OUT_BYTES_PER_QUAD];
        fr32_pad(&input, &mut output);

        assert_eq!(output.len(), 128);
        assert_eq!(output[31] & 0b11000000, 0);
        assert_eq!(output[63] & 0b11000000, 0);
        assert_eq!(output[95] & 0b11000000, 0);
    }

    /// The FR32 definition, shifting byte by byte
    fn fr32_pad_bytes(source: &[u8], output: &mut [u8; OUT_BYTES_PER_QUAD]) {
        output[..32].copy_from_slice(&source[..32]);
        output[31] &= 0b00111111;
        for i in 32..64 {
            output[i] = (source[i] << 2) | (source[i - 1] >> 6);
        }
        output[63] &= 0b00111111;
        for i in 64..96 {
            output[i] = (source[i] << 4) | (source[i - 1] >> 4);
        }
        output[95] &= 0b00111111;
        for i in 96..127 {
            output[i] = (source[i] << 6) | (source[i - 1] >> 2);
        }
        output[127] = source[126] >> 2;
    }

    #[test]
    fn test_fr32_pad_matches_bytes() {
        let mut state = 0x9e3779b97f4a7c15u64;
        let mut quads: Vec<[u8; IN_BYTES_PER_QUAD]> =
            vec![[0x00; IN_BYTES_PER_QUAD], [0xff; IN_BYTES_PER_QUAD]];
        for _ in 0..1000 {
            quads.push(core::array::from_fn(|_| {
                state ^= state << 13;
                state ^= state >> 7;
                state ^= state << 17;
                state as u8
            }));
        }
        // Each single set bit, to check every carry
        for bit in 0..IN_BYTES_PER_QUAD * 8 {
            let mut quad = [0u8; IN_BYTES_PER_QUAD];
            quad[bit / 8] = 1 << (bit % 8);
            quads.push(quad);
        }
        for quad in &quads {
            let (mut expected, mut actual) = ([0u8; OUT_BYTES_PER_QUAD], [0u8; OUT_BYTES_PER_QUAD]);
            fr32_pad_bytes(quad, &mut expected);
            fr32_pad(quad, &mut actual);
            assert_eq!(actual, expected);
        }

        let flat_in: Vec<u8> = quads.iter().flat_map(|q| q.iter().copied()).collect();
        let mut flat_out =
            vec![core::mem::MaybeUninit::<[u8; OUT_BYTES_PER_QUAD]>::uninit(); quads.len()];
        fr32_pad_chunks(&flat_in, &mut flat_out);
        for (quad, actual) in quads.iter().zip(flat_out.iter()) {
            let mut expected = [0u8; OUT_BYTES_PER_QUAD];
            fr32_pad_bytes(quad, &mut expected);
            // SAFETY: `fr32_pad_chunks` initialized every element
            assert_eq!(unsafe { actual.assume_init() }, expected);
        }
    }

    #[test]
    fn test_zero_padding() {
        assert_eq!(zero_padding(0), 127);
        assert_eq!(zero_padding(1), 126);
        assert_eq!(zero_padding(65), 62);
        assert_eq!(zero_padding(127), 0);
        assert_eq!(zero_padding(128), 126);
        assert_eq!(zero_padding(1024), 1008);
        assert_eq!(zero_padding(1024 * 1024), 1032192);
        // Overflowed usize on wasm32 before (#5)
        assert_eq!(zero_padding(33_292_288), 0);
        assert_eq!(zero_padding(33_292_289), 33_292_287);
        assert_eq!(zero_padding(40_000_000), 26_584_576);
        // Beyond 2^32
        assert_eq!(zero_padding(127 << 32), 0);
        assert_eq!(zero_padding((127 << 32) + 1), (127 << 32) - 1);
        assert_eq!(zero_padding(1 << 35), (127 << 29) - (1 << 35));
    }
}
