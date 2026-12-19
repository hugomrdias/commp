//! 8-lane (2x4 interleaved) SHA-256 for wasm32 SIMD
//!
//! sha2's `wasm32_simd128` backend only vectorizes the message schedule; the
//! rounds of each compression stay scalar. Every leaf and every node on a tree
//! level is independent, so here 8 messages are hashed at once across two
//! independent `v128` chains (4 `u32` lanes each) to keep wide SIMD pipelines
//! saturated despite SHA-256's serial round dependency chain.

use super::{IV, K, NODE_SIZE, PAD_KW};
use core::arch::wasm32::*;

/// Two independent 4-lane vectors processed in lockstep
#[derive(Clone, Copy)]
struct Pair(v128, v128);

impl Pair {
    #[inline(always)]
    fn splat(x: u32) -> Self {
        let v = u32x4_splat(x);
        Pair(v, v)
    }
    #[inline(always)]
    fn add(self, b: Self) -> Self {
        Pair(u32x4_add(self.0, b.0), u32x4_add(self.1, b.1))
    }
    #[inline(always)]
    fn add_splat(self, k: v128) -> Self {
        Pair(u32x4_add(self.0, k), u32x4_add(self.1, k))
    }
    #[inline(always)]
    fn xor(self, b: Self) -> Self {
        Pair(v128_xor(self.0, b.0), v128_xor(self.1, b.1))
    }
    #[inline(always)]
    fn and(self, b: Self) -> Self {
        Pair(v128_and(self.0, b.0), v128_and(self.1, b.1))
    }
    #[inline(always)]
    fn or(self, b: Self) -> Self {
        Pair(v128_or(self.0, b.0), v128_or(self.1, b.1))
    }
    #[inline(always)]
    fn shr(self, n: u32) -> Self {
        Pair(u32x4_shr(self.0, n), u32x4_shr(self.1, n))
    }
    #[inline(always)]
    fn rotr(self, n: u32) -> Self {
        Pair(rotr(self.0, n), rotr(self.1, n))
    }
}

/// wasm SIMD has no rotate instruction
#[inline(always)]
fn rotr(x: v128, n: u32) -> v128 {
    v128_or(u32x4_shr(x, n), u32x4_shl(x, 32 - n))
}

/// Swap the bytes of each `u32` lane (SHA-256 words are big-endian)
#[inline(always)]
fn bswap(x: v128) -> v128 {
    i8x16_shuffle::<3, 2, 1, 0, 7, 6, 5, 4, 11, 10, 9, 8, 15, 14, 13, 12>(x, x)
}

/// Transpose a 4x4 matrix of `u32`s held in 4 rows
#[inline(always)]
fn transpose(r0: v128, r1: v128, r2: v128, r3: v128) -> [v128; 4] {
    let t0 = u32x4_shuffle::<0, 4, 1, 5>(r0, r1);
    let t1 = u32x4_shuffle::<2, 6, 3, 7>(r0, r1);
    let t2 = u32x4_shuffle::<0, 4, 1, 5>(r2, r3);
    let t3 = u32x4_shuffle::<2, 6, 3, 7>(r2, r3);
    [
        u32x4_shuffle::<0, 1, 4, 5>(t0, t2),
        u32x4_shuffle::<2, 3, 6, 7>(t0, t2),
        u32x4_shuffle::<0, 1, 4, 5>(t1, t3),
        u32x4_shuffle::<2, 3, 6, 7>(t1, t3),
    ]
}

/// One SHA-256 round; callers rotate the variable names instead of
/// moving the state. `h + kw` and `ch` start in parallel with `s1`.
macro_rules! round {
    ($a:ident, $b:ident, $c:ident, $d:ident, $e:ident, $f:ident, $g:ident, $h:ident, $kw:expr) => {
        let h_kw = $h.add($kw);
        let ch = $g.xor($e.and($f.xor($g)));
        let s1 = $e.rotr(6).xor($e.rotr(11)).xor($e.rotr(25));
        let t1 = h_kw.add(ch).add(s1);
        let s0 = $a.rotr(2).xor($a.rotr(13)).xor($a.rotr(22));
        let maj = $b.and($c).or($a.and($b.or($c)));
        $d = $d.add(t1);
        $h = t1.add(s0.add(maj));
    };
}

/// Four rounds starting at `i`, rotating the names halfway around
macro_rules! rounds4 {
    ($s:ident, $i:expr, |$j:ident| $kw:expr) => {{
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = $s;
        let kw = |$j: usize| $kw;
        round!(a, b, c, d, e, f, g, h, kw($i));
        round!(h, a, b, c, d, e, f, g, kw($i + 1));
        round!(g, h, a, b, c, d, e, f, kw($i + 2));
        round!(f, g, h, a, b, c, d, e, kw($i + 3));
        $s = [e, f, g, h, a, b, c, d];
    }};
}

/// Add the input state back after 64 rounds
#[inline(always)]
fn finish(input: [Pair; 8], s: [Pair; 8]) -> [Pair; 8] {
    core::array::from_fn(|k| input[k].add(s[k]))
}

/// Compress either the message block (`w = Some`) or the constant padding
/// block (`w = None`), sharing one `rounds4!` body so the SIMD round logic is
/// only emitted once in the WASM binary.
#[inline(never)]
fn compress_block(state: [Pair; 8], mut w: Option<&mut [Pair; 16]>) -> [Pair; 8] {
    let mut s = state;
    for i in (0..64).step_by(4) {
        let kw: [Pair; 4] = if let Some(ref mut w) = w {
            if i >= 16 {
                for j in i..i + 4 {
                    let w15 = w[(j - 15) & 15];
                    let w2 = w[(j - 2) & 15];
                    let s0 = w15.rotr(7).xor(w15.rotr(18)).xor(w15.shr(3));
                    let s1 = w2.rotr(17).xor(w2.rotr(19)).xor(w2.shr(10));
                    w[j & 15] = w[j & 15].add(s0).add(w[(j - 7) & 15].add(s1));
                }
            }
            core::array::from_fn(|k| w[(i + k) & 15].add_splat(u32x4_splat(K[i + k])))
        } else {
            core::array::from_fn(|k| Pair::splat(PAD_KW[i + k]))
        };
        rounds4!(s, 0, |j| kw[j]);
    }
    finish(state, s)
}

#[inline(always)]
fn load_group4(msgs: &[[u8; 64]], g: usize) -> [v128; 4] {
    let [r0, r1, r2, r3] = core::array::from_fn(|m| unsafe {
        bswap(v128_load(msgs[m].as_ptr().add(16 * g) as *const v128))
    });
    transpose(r0, r1, r2, r3)
}

#[inline(always)]
fn store_group4(s: [v128; 8], out: &mut [core::mem::MaybeUninit<[u8; NODE_SIZE]>]) {
    let lo = transpose(s[0], s[1], s[2], s[3]);
    let hi = transpose(s[4], s[5], s[6], s[7]);
    for m in 0..4 {
        let ptr = out[m].as_mut_ptr() as *mut u8;
        unsafe {
            v128_store(ptr as *mut v128, bswap(lo[m]));
            v128_store(ptr.add(16) as *mut v128, bswap(hi[m]));
        }
    }
}

/// Hash 8 independent 64-byte messages into truncated nodes
#[inline(always)]
fn hash8(msgs: &[[u8; 64]; 8], out: &mut [core::mem::MaybeUninit<[u8; NODE_SIZE]>; 8]) {
    let mut w = [core::mem::MaybeUninit::<Pair>::uninit(); 16];
    for g in 0..4 {
        let a = load_group4(&msgs[..4], g);
        let b = load_group4(&msgs[4..], g);
        for k in 0..4 {
            w[4 * g + k].write(Pair(a[k], b[k]));
        }
    }
    // SAFETY: all 16 elements of `w` were initialized above
    let mut w: [Pair; 16] = unsafe { core::mem::transmute(w) };

    let mid = compress_block(IV.map(Pair::splat), Some(&mut w));
    let mut s = compress_block(mid, None);
    s[7] = s[7].and(Pair::splat(0xffff_ff3f));

    store_group4(core::array::from_fn(|k| s[k].0), &mut out[..4]);
    store_group4(core::array::from_fn(|k| s[k].1), &mut out[4..]);
}

/// Hash a single 64-byte message through the 8-lane kernel
#[inline(never)]
pub(super) fn hash_one(msg: &[u8; 64], out: &mut [u8; NODE_SIZE]) {
    let mut group: [[u8; 64]; 8] = unsafe { core::mem::zeroed() };
    let mut nodes = [core::mem::MaybeUninit::<[u8; NODE_SIZE]>::uninit(); 8];
    group[0] = *msg;
    hash_many(&group, &mut nodes);
    // SAFETY: `hash_many` initialized all 8 entries of `nodes`
    *out = unsafe { nodes[0].assume_init() };
}

/// Hash many 64-byte messages into truncated nodes, 8 at a time
pub fn hash_many(msgs: &[[u8; 64]], out: &mut [core::mem::MaybeUninit<[u8; NODE_SIZE]>]) {
    let (msg_groups, msg_rest) = msgs.as_chunks::<8>();
    let (out_groups, out_rest) = out[..msgs.len()].as_chunks_mut::<8>();
    for (m, o) in msg_groups.iter().zip(out_groups) {
        hash8(m, o);
    }
    if !msg_rest.is_empty() {
        let mut group: [[u8; 64]; 8] = unsafe { core::mem::zeroed() };
        let mut nodes = [core::mem::MaybeUninit::<[u8; NODE_SIZE]>::uninit(); 8];
        group[..msg_rest.len()].copy_from_slice(msg_rest);
        hash_many(&group, &mut nodes);
        out_rest.copy_from_slice(&nodes[..out_rest.len()]);
    }
}
