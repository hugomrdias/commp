//! AVX-512: 16 lanes, with real rotates, `vpternlogd`, and 512-bit ZMM transposes

use super::avx2::bswap_mask;
use super::NODE_SIZE;
use core::arch::x86_64::*;

/// Transpose 8 ZMM registers holding two 8x8 blocks side-by-side (rows 0..8 and
/// rows 8..16 in the low/high 256-bit halves) into 8 ZMM words in lane order 0..15.
#[inline(always)]
unsafe fn transpose8_zmm(r: [__m512i; 8]) -> [__m512i; 8] {
    let t0 = _mm512_unpacklo_epi32(r[0], r[1]);
    let t1 = _mm512_unpackhi_epi32(r[0], r[1]);
    let t2 = _mm512_unpacklo_epi32(r[2], r[3]);
    let t3 = _mm512_unpackhi_epi32(r[2], r[3]);
    let t4 = _mm512_unpacklo_epi32(r[4], r[5]);
    let t5 = _mm512_unpackhi_epi32(r[4], r[5]);
    let t6 = _mm512_unpacklo_epi32(r[6], r[7]);
    let t7 = _mm512_unpackhi_epi32(r[6], r[7]);

    let u0 = _mm512_unpacklo_epi64(t0, t2);
    let u1 = _mm512_unpackhi_epi64(t0, t2);
    let u2 = _mm512_unpacklo_epi64(t1, t3);
    let u3 = _mm512_unpackhi_epi64(t1, t3);
    let u4 = _mm512_unpacklo_epi64(t4, t6);
    let u5 = _mm512_unpackhi_epi64(t4, t6);
    let u6 = _mm512_unpacklo_epi64(t5, t7);
    let u7 = _mm512_unpackhi_epi64(t5, t7);

    // Each `u[k]` (k < 4) holds 128-bit lanes [m0..3[k], m0..3[k+4], m4..7[k], m4..7[k+4]]
    // and `u[k + 4]` holds the matching lanes for m8..11 and m12..15.
    // `0x88` selects lanes (0, 2) from each -> natural order 0..15 for word k;
    // `0xdd` selects lanes (1, 3) from each -> natural order 0..15 for word k + 4.
    [
        _mm512_shuffle_i64x2::<0x88>(u0, u4),
        _mm512_shuffle_i64x2::<0x88>(u1, u5),
        _mm512_shuffle_i64x2::<0x88>(u2, u6),
        _mm512_shuffle_i64x2::<0x88>(u3, u7),
        _mm512_shuffle_i64x2::<0xdd>(u0, u4),
        _mm512_shuffle_i64x2::<0xdd>(u1, u5),
        _mm512_shuffle_i64x2::<0xdd>(u2, u6),
        _mm512_shuffle_i64x2::<0xdd>(u3, u7),
    ]
}

#[derive(Clone, Copy)]
pub struct Avx512(__m512i);

impl super::Vector for Avx512 {
    const LANES: usize = 16;
    const UNROLL: bool = true;
    #[inline(always)]
    unsafe fn splat(x: u32) -> Self {
        Avx512(_mm512_set1_epi32(x as i32))
    }
    #[inline(always)]
    unsafe fn load(src: *const u32) -> Self {
        Avx512(_mm512_loadu_si512(src as *const _))
    }
    #[inline(always)]
    unsafe fn store(self, dst: *mut u32) {
        _mm512_storeu_si512(dst as *mut _, self.0)
    }
    #[inline(always)]
    unsafe fn add(self, b: Self) -> Self {
        Avx512(_mm512_add_epi32(self.0, b.0))
    }
    #[inline(always)]
    unsafe fn xor(self, b: Self) -> Self {
        Avx512(_mm512_xor_si512(self.0, b.0))
    }
    #[inline(always)]
    unsafe fn and(self, b: Self) -> Self {
        Avx512(_mm512_and_si512(self.0, b.0))
    }
    #[inline(always)]
    unsafe fn or(self, b: Self) -> Self {
        Avx512(_mm512_or_si512(self.0, b.0))
    }
    #[inline(always)]
    unsafe fn shr<const N: i32>(self) -> Self {
        match N {
            3 => Avx512(_mm512_srli_epi32::<3>(self.0)),
            10 => Avx512(_mm512_srli_epi32::<10>(self.0)),
            _ => Avx512(_mm512_srl_epi32(self.0, _mm_cvtsi32_si128(N))),
        }
    }
    /// A real rotate: 1 instruction
    #[inline(always)]
    unsafe fn rotr<const R: i32, const L: i32>(self) -> Self {
        Avx512(_mm512_ror_epi32::<R>(self.0))
    }
    // `vpternlogd` evaluates any 3-input bitwise function; the
    // immediate is its truth table over (a, b, c) = (0xf0, 0xcc, 0xaa)
    #[inline(always)]
    unsafe fn xor3(a: Self, b: Self, c: Self) -> Self {
        Avx512(_mm512_ternarylogic_epi32::<0x96>(a.0, b.0, c.0))
    }
    #[inline(always)]
    unsafe fn ch(e: Self, f: Self, g: Self) -> Self {
        Avx512(_mm512_ternarylogic_epi32::<0xca>(e.0, f.0, g.0))
    }
    #[inline(always)]
    unsafe fn maj(a: Self, b: Self, c: Self) -> Self {
        Avx512(_mm512_ternarylogic_epi32::<0xe8>(a.0, b.0, c.0))
    }
    /// Load and transpose 16 messages in pure 512-bit ZMM registers
    #[inline(always)]
    unsafe fn load_messages(msgs: &[[u8; 64]]) -> [Self; 16] {
        let mask = bswap_mask();
        let mut w = [Avx512(_mm512_setzero_si512()); 16];
        for half in 0..2 {
            let off = 32 * half;
            let mut rows = [_mm512_setzero_si512(); 8];
            for m in 0..4 {
                let lo0 = _mm256_shuffle_epi8(
                    _mm256_loadu_si256(msgs[m].as_ptr().add(off) as *const __m256i),
                    mask,
                );
                let hi0 = _mm256_shuffle_epi8(
                    _mm256_loadu_si256(msgs[m + 4].as_ptr().add(off) as *const __m256i),
                    mask,
                );
                rows[m] = _mm512_inserti64x4::<1>(_mm512_castsi256_si512(lo0), hi0);

                let lo1 = _mm256_shuffle_epi8(
                    _mm256_loadu_si256(msgs[m + 8].as_ptr().add(off) as *const __m256i),
                    mask,
                );
                let hi1 = _mm256_shuffle_epi8(
                    _mm256_loadu_si256(msgs[m + 12].as_ptr().add(off) as *const __m256i),
                    mask,
                );
                rows[m + 4] = _mm512_inserti64x4::<1>(_mm512_castsi256_si512(lo1), hi1);
            }
            let transposed = transpose8_zmm(rows);
            for j in 0..8 {
                w[8 * half + j] = Avx512(transposed[j]);
            }
        }
        w
    }
    /// Transpose and store 16 nodes using 512-bit ZMM registers
    #[inline(always)]
    unsafe fn store_nodes(s: [Self; 8], out: &mut [core::mem::MaybeUninit<[u8; NODE_SIZE]>]) {
        let mask = bswap_mask();
        let t0 = _mm512_unpacklo_epi32(s[0].0, s[1].0);
        let t1 = _mm512_unpackhi_epi32(s[0].0, s[1].0);
        let t2 = _mm512_unpacklo_epi32(s[2].0, s[3].0);
        let t3 = _mm512_unpackhi_epi32(s[2].0, s[3].0);
        let t4 = _mm512_unpacklo_epi32(s[4].0, s[5].0);
        let t5 = _mm512_unpackhi_epi32(s[4].0, s[5].0);
        let t6 = _mm512_unpacklo_epi32(s[6].0, s[7].0);
        let t7 = _mm512_unpackhi_epi32(s[6].0, s[7].0);

        let u = [
            _mm512_unpacklo_epi64(t0, t2),
            _mm512_unpackhi_epi64(t0, t2),
            _mm512_unpacklo_epi64(t1, t3),
            _mm512_unpackhi_epi64(t1, t3),
            _mm512_unpacklo_epi64(t4, t6),
            _mm512_unpackhi_epi64(t4, t6),
            _mm512_unpacklo_epi64(t5, t7),
            _mm512_unpackhi_epi64(t5, t7),
        ];

        for k in 0..4 {
            // u[k]     = [m_k.lo, m_{k+4}.lo, m_{k+8}.lo, m_{k+12}.lo]
            // u[k + 4] = [m_k.hi, m_{k+4}.hi, m_{k+8}.hi, m_{k+12}.hi]
            let lo = _mm512_shuffle_i64x2::<0x44>(u[k], u[k + 4]);
            let hi = _mm512_shuffle_i64x2::<0xee>(u[k], u[k + 4]);
            let lo = _mm512_shuffle_i64x2::<0xd8>(lo, lo);
            let hi = _mm512_shuffle_i64x2::<0xd8>(hi, hi);

            _mm256_storeu_si256(
                out[k].as_mut_ptr() as *mut __m256i,
                _mm256_shuffle_epi8(_mm512_castsi512_si256(lo), mask),
            );
            _mm256_storeu_si256(
                out[k + 4].as_mut_ptr() as *mut __m256i,
                _mm256_shuffle_epi8(_mm512_extracti64x4_epi64::<1>(lo), mask),
            );
            _mm256_storeu_si256(
                out[k + 8].as_mut_ptr() as *mut __m256i,
                _mm256_shuffle_epi8(_mm512_castsi512_si256(hi), mask),
            );
            _mm256_storeu_si256(
                out[k + 12].as_mut_ptr() as *mut __m256i,
                _mm256_shuffle_epi8(_mm512_extracti64x4_epi64::<1>(hi), mask),
            );
        }
    }
}
