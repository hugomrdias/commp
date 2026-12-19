//! Streaming CommP hasher

use crate::fr32::{fr32_pad, fr32_pad_chunks, zero_padding};
use crate::multihash::encode_digest;
use crate::sha256::hash_many;
use crate::tree::{reduce, Stack};
use crate::{
    BATCH_LEAVES, BATCH_LEVEL, BATCH_QUADS, IN_BYTES_PER_QUAD, MAX_PAYLOAD_SIZE, NODE_SIZE,
    OUT_BYTES_PER_QUAD,
};
#[cfg(any(test, not(target_arch = "wasm32")))]
use alloc::string::String;
use alloc::vec::Vec;
use core::mem::MaybeUninit;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

/// Payload bytes in a full batch
const BATCH_BYTES: usize = BATCH_QUADS * IN_BYTES_PER_QUAD;

/// Quads padded and hashed together in the L1-hot fused path (16 quads = 32 leaves)
const SUB_QUADS: usize = 16;

/// Input bytes per sub-batch
const SUB_BYTES: usize = SUB_QUADS * IN_BYTES_PER_QUAD;

/// Leaves per sub-batch (2 per quad)
const SUB_LEAVES: usize = SUB_QUADS * 2;

/// Number of full batches combined into one macro-batch (reduces SIMD tail overhead 8x)
const MACRO_BATCHES: usize = 8;

/// Payload bytes in a macro-batch
const MACRO_BYTES: usize = MACRO_BATCHES * BATCH_BYTES;

/// Stack slot of a macro-batch's subtree root (`MACRO_BATCHES * BATCH_LEAVES = 2^MACRO_LEVEL`)
const MACRO_LEVEL: usize = BATCH_LEVEL + 3;

/// Smallest run of full batches in one `write()` worth spreading over threads
#[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
const PARALLEL_MIN_BATCHES: usize = 4;

/// Most batches hashed in parallel at once (~16 MiB of payload), so the roots
/// waiting to be folded in order take a fixed 32 KiB whatever the write size
#[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
const PARALLEL_GROUP: usize = 1024;

/// Error returned when a write would exceed [`MAX_PAYLOAD_SIZE`]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MaxPayloadError {
    pub attempted: usize,
}

impl MaxPayloadError {
    /// Human-readable message matching `@web3-storage/data-segment`
    #[cfg(not(target_arch = "wasm32"))]
    pub fn message(&self) -> String {
        max_payload_message(self.attempted)
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl core::fmt::Display for MaxPayloadError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str(&self.message())
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl std::error::Error for MaxPayloadError {}

/// Decomposed CommP digest fields returned by [`CommPHasher::digest_parts`]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DigestParts {
    /// Full multihash-encoded bytes: `[code, size, padding, height, root]`
    pub bytes: Vec<u8>,
    /// Zero-padding bytes added to reach the next power-of-two piece size
    pub padding: u64,
    /// Tree height (`log2(piece_size / 32)`)
    pub height: u8,
    /// 32-byte Merkle root
    pub root: [u8; NODE_SIZE],
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
extern "C" {
    /// JS `RangeError`, thrown when a write would exceed `MAX_PAYLOAD_SIZE`
    #[wasm_bindgen(js_name = RangeError)]
    type RangeError;

    #[wasm_bindgen(constructor, js_class = "RangeError")]
    fn new(message: &str) -> RangeError;
}

/// Whether writing `len` more bytes would exceed `MAX_PAYLOAD_SIZE`
#[inline]
fn exceeds_max_payload(bytes_written: u64, len: usize) -> bool {
    bytes_written.saturating_add(len as u64) > MAX_PAYLOAD_SIZE
}

/// Format error message into a fixed stack buffer without `core::fmt` or heap allocation
fn format_max_payload(len: usize, buf: &mut [u8; 80]) -> &str {
    fn push_bytes(buf: &mut [u8; 80], pos: &mut usize, src: &[u8]) {
        buf[*pos..*pos + src.len()].copy_from_slice(src);
        *pos += src.len();
    }
    fn push_decimal(buf: &mut [u8; 80], pos: &mut usize, mut n: u64) {
        let mut digits = [0u8; 20];
        let mut i = digits.len();
        loop {
            i -= 1;
            digits[i] = b'0' + (n % 10) as u8;
            n /= 10;
            if n == 0 {
                break;
            }
        }
        push_bytes(buf, pos, &digits[i..]);
    }

    let mut pos = 0;
    push_bytes(buf, &mut pos, b"Writing ");
    push_decimal(buf, &mut pos, len as u64);
    push_bytes(buf, &mut pos, b" bytes exceeds max payload size of ");
    push_decimal(buf, &mut pos, MAX_PAYLOAD_SIZE);
    // SAFETY: only ASCII bytes were written above
    unsafe { core::str::from_utf8_unchecked(&buf[..pos]) }
}

/// Error message matching data-segment's
#[cfg(any(test, not(target_arch = "wasm32")))]
fn max_payload_message(len: usize) -> String {
    let mut buf = [0u8; 80];
    String::from(format_max_payload(len, &mut buf))
}

/// View a slice of initialized `MaybeUninit<T>` values as `&[T]`
#[inline(always)]
unsafe fn assume_init_slice<T>(slice: &[MaybeUninit<T>]) -> &[T] {
    core::slice::from_raw_parts(slice.as_ptr() as *const T, slice.len())
}

/// Hash one full batch of raw input bytes into 16 level-5 nodes (all full SIMD lanes)
#[inline(never)]
fn hash_batch_to_level5(input: &[u8], out: &mut [MaybeUninit<[u8; NODE_SIZE]>; 16]) {
    debug_assert_eq!(input.len(), BATCH_BYTES);
    let mut pad = [MaybeUninit::<[u8; OUT_BYTES_PER_QUAD]>::uninit(); SUB_QUADS];
    let mut nodes = [MaybeUninit::<[u8; NODE_SIZE]>::uninit(); BATCH_LEAVES];
    for (k, chunk) in input.chunks_exact(SUB_BYTES).enumerate() {
        fr32_pad_chunks(chunk, &mut pad);
        // SAFETY: `fr32_pad_chunks` initialized all `SUB_QUADS` entries of `pad`
        hash_many(
            as_messages(unsafe { assume_init_slice(&pad) }),
            &mut nodes[k * SUB_LEAVES..(k + 1) * SUB_LEAVES],
        );
    }
    // 256 -> 128 -> 64 -> 32 -> 16 (every step is a multiple of 16)
    let remaining = reduce(&mut nodes, BATCH_LEAVES, 1, 4);
    debug_assert_eq!(remaining, 16);
    out.copy_from_slice(&nodes[..16]);
}

/// Root of the subtree over one full batch of raw input bytes (fused FR32 + hashing)
#[inline(never)]
fn hash_batch_root(input: &[u8]) -> [u8; NODE_SIZE] {
    let mut l5 = [MaybeUninit::<[u8; NODE_SIZE]>::uninit(); 16];
    hash_batch_to_level5(input, &mut l5);
    reduce(&mut l5, 16, 5, 4);
    // SAFETY: `reduce` leaves the root initialized at index 0
    unsafe { l5[0].assume_init() }
}

/// Root of the subtree over `MACRO_BATCHES` full batches of raw input bytes
#[inline(never)]
fn hash_macro_batch(input: &[u8]) -> [u8; NODE_SIZE] {
    debug_assert_eq!(input.len(), MACRO_BYTES);
    let mut l5 = [MaybeUninit::<[u8; NODE_SIZE]>::uninit(); MACRO_BATCHES * 16];
    for (b, chunk) in input.chunks_exact(BATCH_BYTES).enumerate() {
        let slot: &mut [MaybeUninit<[u8; NODE_SIZE]>; 16] =
            (&mut l5[b * 16..(b + 1) * 16]).try_into().unwrap();
        hash_batch_to_level5(chunk, slot);
    }
    // 128 -> 64 -> 32 -> 16 -> 8 -> 4 -> 2 -> 1 (single SIMD tail per 2048 leaves)
    reduce(&mut l5, MACRO_BATCHES * 16, 5, 7);
    // SAFETY: `reduce` leaves the root initialized at index 0
    unsafe { l5[0].assume_init() }
}

/// Root of the subtree over one full batch of FR32-padded quads
#[inline(always)]
fn batch_root(quads: &[[u8; OUT_BYTES_PER_QUAD]]) -> [u8; NODE_SIZE] {
    debug_assert_eq!(quads.len(), BATCH_QUADS);
    let mut nodes = [MaybeUninit::<[u8; NODE_SIZE]>::uninit(); BATCH_LEAVES];
    hash_many(as_messages(quads), &mut nodes);
    reduce(&mut nodes, BATCH_LEAVES, 1, BATCH_LEVEL);
    // SAFETY: `reduce` leaves the root initialized at index 0
    unsafe { nodes[0].assume_init() }
}

/// View FR32-padded quads as their 64-byte halves (one message per leaf)
#[inline(always)]
fn as_messages(quads: &[[u8; OUT_BYTES_PER_QUAD]]) -> &[[u8; 64]] {
    // SAFETY: [u8; 128] and [[u8; 64]; 2] have the same size and alignment (1)
    unsafe { core::slice::from_raw_parts(quads.as_ptr() as *const [u8; 64], quads.len() * 2) }
}

/// Streaming CommP hasher with O(log n) memory
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct CommPHasher {
    /// Buffer for accumulating partial quads
    buffer: [u8; IN_BYTES_PER_QUAD],
    /// Current offset into buffer
    offset: usize,
    /// Total bytes written
    bytes_written: u64,
    /// FR32-padded quads waiting to be hashed as one batch. Allocated to
    /// `BATCH_QUADS` on the first full quad, so small inputs and new hashers
    /// stay cheap.
    batch: Vec<[u8; OUT_BYTES_PER_QUAD]>,
    /// Number of valid quads currently in `batch`
    batch_len: usize,
    /// Pending tree nodes; full batches enter at `BATCH_LEVEL`
    stack: Stack,
    /// Reusable buffer for hashing node pairs
    concat_buffer: [u8; 64],
}

impl CommPHasher {
    /// Create a new hasher
    fn new_inner() -> Self {
        CommPHasher {
            buffer: [0u8; IN_BYTES_PER_QUAD],
            offset: 0,
            bytes_written: 0,
            batch: Vec::new(),
            batch_len: 0,
            stack: Stack::new(),
            concat_buffer: [0u8; 64],
        }
    }

    /// Ensure the reusable batch buffer is allocated
    #[inline]
    fn ensure_batch(&mut self) {
        if self.batch.is_empty() {
            self.batch.resize(BATCH_QUADS, [0u8; OUT_BYTES_PER_QUAD]);
        }
    }

    /// FR32 pad a full quad into the batch, flushing it when full
    #[inline]
    fn push_quad(&mut self, quad: &[u8]) {
        self.ensure_batch();
        fr32_pad(quad, &mut self.batch[self.batch_len]);
        self.batch_len += 1;
        if self.batch_len == BATCH_QUADS {
            self.flush_batch();
        }
    }

    /// Hash a full batch into one subtree root and push it onto the stack
    fn flush_batch(&mut self) {
        let root = batch_root(&self.batch);
        self.stack
            .push_at(root, BATCH_LEVEL, &mut self.concat_buffer);
        self.batch_len = 0;
    }

    /// Hash up to `PARALLEL_GROUP` full batches at the start of `input` on
    /// all cores and push their roots in order; returns the bytes consumed
    #[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
    fn push_batches_parallel(&mut self, input: &[u8]) -> usize {
        use rayon::prelude::*;

        debug_assert_eq!(self.batch_len, 0);
        let min_macro_bytes = MACRO_BYTES * rayon::current_num_threads().max(4);
        let mut input = input;
        let mut consumed = 0;

        // If misaligned to `MACRO_LEVEL` and enough input remains for parallel
        // macro-batches afterward, hash just enough single batches (1..7) to
        // reach alignment so the macro-batch path below runs for the rest of
        // the write.
        let rem_batches = ((self.stack.count >> BATCH_LEVEL) as usize) & (MACRO_BATCHES - 1);
        if rem_batches != 0 {
            let align = MACRO_BATCHES - rem_batches;
            if input.len() >= align * BATCH_BYTES + min_macro_bytes {
                if align >= PARALLEL_MIN_BATCHES {
                    let mut roots = [MaybeUninit::<[u8; NODE_SIZE]>::uninit(); MACRO_BATCHES];
                    roots[..align]
                        .par_iter_mut()
                        .zip(input[..align * BATCH_BYTES].par_chunks_exact(BATCH_BYTES))
                        .for_each(|(root, batch)| {
                            root.write(hash_batch_root(batch));
                        });
                    for root in &roots[..align] {
                        // SAFETY: every slot in `roots[..align]` was written above
                        self.stack.push_at(
                            unsafe { root.assume_init() },
                            BATCH_LEVEL,
                            &mut self.concat_buffer,
                        );
                    }
                } else {
                    for batch in input[..align * BATCH_BYTES].chunks_exact(BATCH_BYTES) {
                        let root = hash_batch_root(batch);
                        self.stack
                            .push_at(root, BATCH_LEVEL, &mut self.concat_buffer);
                    }
                }
                consumed = align * BATCH_BYTES;
                input = &input[consumed..];
            }
        }

        // When aligned to `MACRO_LEVEL` and large enough, hash macro-batches
        // (130 KiB each) to cut both rayon scheduling overhead and SIMD tail
        // waste by 8x.
        if (self.stack.count & ((1u64 << MACRO_LEVEL) - 1)) == 0 && input.len() >= min_macro_bytes {
            let max_macros = PARALLEL_GROUP / MACRO_BATCHES;
            let count = (input.len() / MACRO_BYTES).min(max_macros);
            let mut roots =
                [MaybeUninit::<[u8; NODE_SIZE]>::uninit(); PARALLEL_GROUP / MACRO_BATCHES];
            roots[..count]
                .par_iter_mut()
                .zip(input[..count * MACRO_BYTES].par_chunks_exact(MACRO_BYTES))
                .for_each(|(root, chunk)| {
                    root.write(hash_macro_batch(chunk));
                });
            for root in &roots[..count] {
                // SAFETY: every slot in `roots[..count]` was written above
                self.stack.push_at(
                    unsafe { root.assume_init() },
                    MACRO_LEVEL,
                    &mut self.concat_buffer,
                );
            }
            return consumed + count * MACRO_BYTES;
        }

        let count = (input.len() / BATCH_BYTES).min(PARALLEL_GROUP);
        let mut roots = [MaybeUninit::<[u8; NODE_SIZE]>::uninit(); PARALLEL_GROUP];
        roots[..count]
            .par_iter_mut()
            .zip(input[..count * BATCH_BYTES].par_chunks_exact(BATCH_BYTES))
            .for_each(|(root, batch)| {
                root.write(hash_batch_root(batch));
            });
        for root in &roots[..count] {
            // SAFETY: every slot in `roots[..count]` was written above
            self.stack.push_at(
                unsafe { root.assume_init() },
                BATCH_LEVEL,
                &mut self.concat_buffer,
            );
        }
        consumed + count * BATCH_BYTES
    }

    /// Core write implementation shared by native and wasm32 entry points
    fn write_inner(&mut self, bytes: &[u8]) -> Result<(), MaxPayloadError> {
        let len = bytes.len();
        if exceeds_max_payload(self.bytes_written, len) {
            return Err(MaxPayloadError { attempted: len });
        }
        if len == 0 {
            return Ok(());
        }

        self.bytes_written += len as u64;

        // Fast path: if we can't complete a quad, just buffer
        if self.offset + len < IN_BYTES_PER_QUAD {
            self.buffer[self.offset..self.offset + len].copy_from_slice(bytes);
            self.offset += len;
            return Ok(());
        }

        let mut read_pos = 0;

        // Complete the buffered quad if we have partial data
        if self.offset > 0 {
            let bytes_needed = IN_BYTES_PER_QUAD - self.offset;
            self.buffer[self.offset..].copy_from_slice(&bytes[..bytes_needed]);
            read_pos = bytes_needed;

            let buffer = self.buffer;
            self.push_quad(&buffer);
            self.offset = 0;
        }

        // Process full quads directly from input
        while read_pos + IN_BYTES_PER_QUAD <= len {
            #[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
            if self.batch_len == 0 && len - read_pos >= PARALLEL_MIN_BATCHES * BATCH_BYTES {
                read_pos += self.push_batches_parallel(&bytes[read_pos..]);
                continue;
            }
            if self.batch_len == 0
                && (self.stack.count & ((1u64 << MACRO_LEVEL) - 1)) == 0
                && len - read_pos >= MACRO_BYTES
            {
                let root = hash_macro_batch(&bytes[read_pos..read_pos + MACRO_BYTES]);
                self.stack
                    .push_at(root, MACRO_LEVEL, &mut self.concat_buffer);
                read_pos += MACRO_BYTES;
                continue;
            }
            if self.batch_len == 0 && len - read_pos >= BATCH_BYTES {
                let root = hash_batch_root(&bytes[read_pos..read_pos + BATCH_BYTES]);
                self.stack
                    .push_at(root, BATCH_LEVEL, &mut self.concat_buffer);
                read_pos += BATCH_BYTES;
                continue;
            }
            self.push_quad(&bytes[read_pos..read_pos + IN_BYTES_PER_QUAD]);
            read_pos += IN_BYTES_PER_QUAD;
        }

        // Buffer remaining bytes
        let remaining = len - read_pos;
        if remaining > 0 {
            self.buffer[..remaining].copy_from_slice(&bytes[read_pos..]);
            self.offset = remaining;
        }
        Ok(())
    }

    /// Build final tree and return (height, root)
    ///
    /// Works on copies, so it does not modify the hasher and can be called
    /// repeatedly and interleaved with `write()`.
    fn build(&self) -> (u8, [u8; NODE_SIZE]) {
        // Leaves of the partial batch, plus the buffered partial quad (or an
        // all-zero quad for empty input). The batch is never full at rest, so
        // everything fits in one batch.
        let mut nodes = [MaybeUninit::<[u8; NODE_SIZE]>::uninit(); BATCH_LEAVES];
        let mut len = self.batch_len * 2;
        hash_many(
            as_messages(&self.batch[..self.batch_len]),
            &mut nodes[..len],
        );
        if self.offset > 0 || self.bytes_written == 0 {
            let mut buffer = self.buffer;
            buffer[self.offset..].fill(0);
            let mut tail = [MaybeUninit::<[u8; OUT_BYTES_PER_QUAD]>::uninit(); 1];
            // SAFETY: `fr32_pad` writes all 128 bytes without reading `output`
            unsafe {
                fr32_pad(&buffer, &mut *tail[0].as_mut_ptr());
                hash_many(
                    as_messages(assume_init_slice(&tail)),
                    &mut nodes[len..len + 2],
                );
            }
            len += 2;
        }

        // Small input: the whole tree is this partial batch. Our leaves hash
        // 64-byte halves of a quad, so they are level 1 of the reference tree
        // (level 0 is the raw 32-byte FR32 chunks).
        if self.stack.count == 0 {
            let steps = len.next_power_of_two().trailing_zeros() as usize;
            reduce(&mut nodes, len, 1, steps);
            // SAFETY: `reduce` leaves the root initialized at index 0
            return ((steps + 1) as u8, unsafe { nodes[0].assume_init() });
        }

        // Pad the partial batch with zero leaves to a full batch. Since the
        // stack already holds at least one batch, this doesn't change the
        // padded tree size, so folding gives the same root and height.
        let mut stack = self.stack;
        if len > 0 {
            let mut concat = [0u8; 64];
            reduce(&mut nodes, len, 1, BATCH_LEVEL);
            // SAFETY: `reduce` leaves the root initialized at index 0
            stack.push_at(unsafe { nodes[0].assume_init() }, BATCH_LEVEL, &mut concat);
        }
        stack.fold()
    }

    fn reset_inner(&mut self) {
        self.buffer.fill(0);
        self.offset = 0;
        self.bytes_written = 0;
        self.batch_len = 0;
        self.stack.count = 0;
    }
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
impl CommPHasher {
    /// Create a new hasher
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self::new_inner()
    }

    /// Write bytes into the hasher
    ///
    /// Throws a `RangeError` (without changing the hasher) if the total would
    /// exceed `MAX_PAYLOAD_SIZE`.
    pub fn write(&mut self, bytes: &[u8]) -> Result<(), JsValue> {
        self.write_inner(bytes).map_err(|e| {
            let mut buf = [0u8; 80];
            RangeError::new(format_max_payload(e.attempted, &mut buf)).into()
        })
    }

    /// Write `len` bytes from the shared WASM input scratch buffer
    pub fn write_scratch(&mut self, len: usize) -> Result<(), JsValue> {
        if len == 0 {
            return Ok(());
        }
        self.write(crate::scratch::slice(len))
    }

    /// Get the full multihash-encoded digest
    ///
    /// Returns: [code (varint 0x1011), size (varint), padding (varint), height (u8), root (32 bytes)]
    pub fn digest(&self) -> Vec<u8> {
        let (height, root) = self.build();
        encode_digest(zero_padding(self.bytes_written), height, &root)
    }

    /// Get just the 32-byte CommP root hash
    pub fn root(&self) -> Vec<u8> {
        let (_, root) = self.build();
        root.to_vec()
    }

    /// Get the tree height
    pub fn height(&self) -> u8 {
        let (height, _) = self.build();
        height
    }

    /// Get bytes written count
    pub fn count(&self) -> u64 {
        self.bytes_written
    }

    /// Reset the hasher for reuse
    pub fn reset(&mut self) {
        self.reset_inner();
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl CommPHasher {
    /// Create a new hasher
    pub fn new() -> Self {
        Self::new_inner()
    }

    /// Write bytes into the hasher
    ///
    /// Returns `Err(MaxPayloadError)` (without changing the hasher) if the
    /// total would exceed `MAX_PAYLOAD_SIZE`.
    pub fn write(&mut self, bytes: &[u8]) -> Result<(), MaxPayloadError> {
        self.write_inner(bytes)
    }

    /// Get the full multihash-encoded digest
    pub fn digest(&self) -> Vec<u8> {
        let (height, root) = self.build();
        encode_digest(zero_padding(self.bytes_written), height, &root)
    }

    /// Get the full multihash bytes together with decoded padding, height, and root
    pub fn digest_parts(&self) -> DigestParts {
        let (height, root) = self.build();
        let padding = zero_padding(self.bytes_written);
        let bytes = encode_digest(padding, height, &root);
        DigestParts {
            bytes,
            padding,
            height,
            root,
        }
    }

    /// Get just the 32-byte CommP root hash
    pub fn root(&self) -> Vec<u8> {
        let (_, root) = self.build();
        root.to_vec()
    }

    /// Get the 32-byte CommP root hash as a fixed-size array
    pub fn root_array(&self) -> [u8; NODE_SIZE] {
        let (_, root) = self.build();
        root
    }

    /// Get the tree height
    pub fn height(&self) -> u8 {
        let (height, _) = self.build();
        height
    }

    /// Get bytes written count
    pub fn count(&self) -> u64 {
        self.bytes_written
    }

    /// Reset the hasher for reuse
    pub fn reset(&mut self) {
        self.reset_inner();
    }
}

impl Default for CommPHasher {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sha256::truncated_hash_64;
    use crate::tree::tests::naive_tree;

    #[test]
    fn test_hasher_basic() {
        let mut hasher = CommPHasher::new();
        hasher.write(&[0x42u8; 127]).unwrap();
        let root = hasher.root();
        assert_eq!(root.len(), 32);
    }

    #[test]
    fn test_height() {
        // One quad is 4 FR32 chunks: height 2 (#2)
        let mut hasher = CommPHasher::new();
        assert_eq!(hasher.height(), 2);
        hasher.write(&[0x42u8; 127]).unwrap();
        assert_eq!(hasher.height(), 2);
        hasher.write(&[0x42u8; 1]).unwrap();
        assert_eq!(hasher.height(), 3);
    }

    #[test]
    fn test_empty_digest() {
        // padding 127, height 2 (#4)
        let digest = CommPHasher::new().digest();
        assert_eq!(&digest[..5], &[0x91, 0x20, 0x22, 0x7f, 0x02]);
    }

    /// Naive CommP: FR32 pad every quad, hash each half, then naive tree
    fn naive_commp(data: &[u8]) -> (u8, [u8; NODE_SIZE]) {
        let mut padded_input = data.to_vec();
        let quads = data.len().div_ceil(IN_BYTES_PER_QUAD).max(1);
        padded_input.resize(quads * IN_BYTES_PER_QUAD, 0);
        let mut leaves = Vec::new();
        for quad in padded_input.chunks(IN_BYTES_PER_QUAD) {
            let mut out = [0u8; OUT_BYTES_PER_QUAD];
            fr32_pad(quad, &mut out);
            leaves.push(truncated_hash_64(out[..64].try_into().unwrap()));
            leaves.push(truncated_hash_64(out[64..].try_into().unwrap()));
        }
        naive_tree(&leaves)
    }

    #[test]
    fn test_batches_match_naive() {
        let batch_bytes = BATCH_QUADS * IN_BYTES_PER_QUAD;
        let data: Vec<u8> = (0..batch_bytes * 5 + 1000)
            .map(|i| (i * 7 + i / 251) as u8)
            .collect();
        let mut sizes = vec![0, 1, 127, 128, 254, 255];
        for k in 1..=5 {
            for delta in [-128isize, -127, -1, 0, 1, 127, 128] {
                sizes.push((batch_bytes * k).checked_add_signed(delta).unwrap());
            }
        }
        sizes.extend([batch_bytes * 2 + batch_bytes / 2, batch_bytes * 3 + 777]);

        for size in sizes {
            let mut hasher = CommPHasher::new();
            // Odd chunk size so quads straddle writes and batches
            for chunk in data[..size].chunks(1000) {
                hasher.write(chunk).unwrap();
            }
            assert_eq!(hasher.build(), naive_commp(&data[..size]), "{size} bytes");
        }
    }

    #[test]
    fn test_large_writes_match_naive() {
        // Large writes take the `parallel` path when it is enabled, starting
        // after any partial quad or batch left by the first write
        let batch_bytes = BATCH_QUADS * IN_BYTES_PER_QUAD;
        let data: Vec<u8> = (0..batch_bytes * 13 + 500)
            .map(|i| (i * 13 + i / 509) as u8)
            .collect();
        for size in [batch_bytes * 4, batch_bytes * 9 + 1, data.len()] {
            let expected = naive_commp(&data[..size]);
            for first in [
                0,
                1,
                127,
                128,
                batch_bytes / 2 + 3,
                batch_bytes,
                batch_bytes + 127,
            ] {
                let mut hasher = CommPHasher::new();
                hasher.write(&data[..first]).unwrap();
                hasher.write(&data[first..size]).unwrap();
                assert_eq!(
                    hasher.build(),
                    expected,
                    "{size} bytes, first write {first}"
                );
            }
        }
    }

    #[test]
    fn test_write_spanning_parallel_groups() {
        // With `parallel`, one write of more than `PARALLEL_GROUP` batches is
        // hashed in several groups; compare with small writes, which never are
        let batch_bytes = BATCH_QUADS * IN_BYTES_PER_QUAD;
        let data: Vec<u8> = (0..batch_bytes * (1024 + 37) + 99)
            .map(|i| (i * 7 + i / 1021) as u8)
            .collect();
        let mut expected = CommPHasher::new();
        for chunk in data.chunks(1000) {
            expected.write(chunk).unwrap();
        }
        for first in [0, 1, batch_bytes + 5] {
            let mut hasher = CommPHasher::new();
            hasher.write(&data[..first]).unwrap();
            hasher.write(&data[first..]).unwrap();
            assert_eq!(hasher.build(), expected.build(), "first write {first}");
        }
    }

    #[test]
    fn test_max_payload_size() {
        // Padding and piece size stay exact as JS numbers
        assert_eq!(MAX_PAYLOAD_SIZE, 17_873_661_021_126_656);
        assert_eq!(zero_padding(MAX_PAYLOAD_SIZE), 0);
        assert!(zero_padding(MAX_PAYLOAD_SIZE / 2 + 1) < 1 << 53);

        assert!(!exceeds_max_payload(0, 0));
        assert!(!exceeds_max_payload(MAX_PAYLOAD_SIZE - 10, 10));
        assert!(exceeds_max_payload(MAX_PAYLOAD_SIZE - 10, 11));
        assert!(exceeds_max_payload(MAX_PAYLOAD_SIZE, 1));
        assert!(!exceeds_max_payload(MAX_PAYLOAD_SIZE, 0));
        assert!(exceeds_max_payload(u64::MAX, usize::MAX));

        for len in [0, 1, 9, 10, 11, 12345, usize::MAX] {
            assert_eq!(
                max_payload_message(len),
                format!("Writing {len} bytes exceeds max payload size of {MAX_PAYLOAD_SIZE}")
            );
        }
    }

    #[test]
    fn test_build_is_repeatable() {
        let mut hasher = CommPHasher::new();
        hasher.write(&[0x42u8; 1000]).unwrap();
        let first = hasher.digest();
        assert_eq!(hasher.digest(), first);
        assert_eq!(hasher.root(), first[first.len() - 32..]);
        assert_eq!(hasher.height(), first[first.len() - 33]);

        // Writing after digest matches a single write
        hasher.write(&[0x43u8; 1000]).unwrap();
        let mut expected = CommPHasher::new();
        expected.write(&[0x42u8; 1000]).unwrap();
        expected.write(&[0x43u8; 1000]).unwrap();
        assert_eq!(hasher.digest(), expected.digest());
    }

    #[test]
    fn test_reset() {
        // Ported from go-fil-commp-hashhash's Reset tests
        let empty = CommPHasher::new().digest();

        // Before any write, and after an empty write
        let mut hasher = CommPHasher::new();
        hasher.reset();
        hasher.write(&[]).unwrap();
        hasher.reset();
        assert_eq!(hasher.digest(), empty);

        // After a write that only fills the quad buffer, repeatedly
        hasher.write(&[0x42]).unwrap();
        hasher.reset();
        hasher.reset();
        hasher.reset();
        assert_eq!(hasher.count(), 0);
        assert_eq!(hasher.digest(), empty);

        // After a full batch and a partial quad, then reused
        let data: Vec<u8> = (0..BATCH_QUADS * IN_BYTES_PER_QUAD * 2 + 64)
            .map(|i| i as u8)
            .collect();
        hasher.write(&data).unwrap();
        let _ = hasher.digest();
        hasher.reset();
        assert_eq!(hasher.digest(), empty);

        let data2: Vec<u8> = (0..127).map(|i| i as u8).collect();
        hasher.write(&data2).unwrap();
        let mut fresh = CommPHasher::new();
        fresh.write(&data2).unwrap();
        assert_eq!(hasher.digest(), fresh.digest());
        assert_eq!(32u64 << hasher.height(), 128);
    }

    #[test]
    fn test_misaligned_macro_batch_recovery() {
        let chunk = 2 * 1024 * 1024;
        // Case 1: first 2 MiB write leaves 1 batch mod 8 plus 128 B; flushing
        // at the start of the second write yields 2 mod 8 (align = 6 >= 4).
        let total1 = chunk * 2;
        let data1: Vec<u8> = (0..total1)
            .map(|i: usize| (i.wrapping_mul(31) >> 3) as u8)
            .collect();
        let mut oneshot1 = CommPHasher::new();
        oneshot1.write(&data1).unwrap();
        let mut streamed1 = CommPHasher::new();
        streamed1.write(&data1[..chunk]).unwrap();
        streamed1.write(&data1[chunk..]).unwrap();
        assert_eq!(streamed1.digest(), oneshot1.digest());

        // Case 2: first write leaves 5 batches plus 128 B; flushing at the
        // start of the second write yields 6 mod 8 (align = 2 < 4).
        let split2 = 5 * BATCH_BYTES + 128;
        let total2 = split2 + chunk;
        let data2: Vec<u8> = (0..total2)
            .map(|i: usize| (i.wrapping_mul(17) >> 2) as u8)
            .collect();
        let mut oneshot2 = CommPHasher::new();
        oneshot2.write(&data2).unwrap();
        let mut streamed2 = CommPHasher::new();
        streamed2.write(&data2[..split2]).unwrap();
        streamed2.write(&data2[split2..]).unwrap();
        assert_eq!(streamed2.digest(), oneshot2.digest());
    }
}
