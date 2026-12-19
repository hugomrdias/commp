//! Merkle tree: zero commitments, level reduction and the pending-subtree
//! stack

use crate::sha256::{hash_many, truncated_hash_64};
use crate::{BATCH_LEAVES, MAX_LEVEL, NODE_SIZE};

/// Pre-computed zero commitment nodes for each level (lazily initialized)
#[cfg(not(target_arch = "wasm32"))]
pub fn get_zero_comm(level: usize) -> [u8; NODE_SIZE] {
    static ZERO_COMMS: std::sync::OnceLock<[[u8; NODE_SIZE]; MAX_LEVEL]> =
        std::sync::OnceLock::new();

    ZERO_COMMS.get_or_init(compute_zero_comms)[level]
}

/// Pre-computed zero commitment nodes for each level (lazily initialized)
///
/// Uses a plain static + flag on single-threaded wasm32 to avoid pulling
/// `OnceCell`'s reentrancy panic path into the binary.
#[cfg(target_arch = "wasm32")]
pub fn get_zero_comm(level: usize) -> [u8; NODE_SIZE] {
    struct ZeroCommsCell(core::cell::UnsafeCell<(bool, [[u8; NODE_SIZE]; MAX_LEVEL])>);

    // SAFETY: without the `atomics` target feature wasm32 has no threads
    #[cfg(not(target_feature = "atomics"))]
    unsafe impl Sync for ZeroCommsCell {}

    static ZERO_COMMS: ZeroCommsCell = ZeroCommsCell(core::cell::UnsafeCell::new((
        false,
        [[0u8; NODE_SIZE]; MAX_LEVEL],
    )));

    // SAFETY: single-threaded wasm32; `compute_zero_comms` never recurses here
    let (init, comms) = unsafe { &mut *ZERO_COMMS.0.get() };
    if !*init {
        *comms = compute_zero_comms();
        *init = true;
    }
    comms[level]
}

#[inline(never)]
fn compute_zero_comms() -> [[u8; NODE_SIZE]; MAX_LEVEL] {
    let mut comms: [[u8; NODE_SIZE]; MAX_LEVEL] = unsafe { core::mem::zeroed() };
    let mut concat = [0u8; NODE_SIZE * 2];

    for i in 1..MAX_LEVEL {
        concat[..NODE_SIZE].copy_from_slice(&comms[i - 1]);
        concat[NODE_SIZE..].copy_from_slice(&comms[i - 1]);
        comms[i] = truncated_hash_64(&concat);
    }
    comms
}

/// View a slice of initialized `MaybeUninit<T>` values as `&[T]`
#[inline(always)]
unsafe fn assume_init_slice<T>(slice: &[core::mem::MaybeUninit<T>]) -> &[T] {
    core::slice::from_raw_parts(slice.as_ptr() as *const T, slice.len())
}

/// View a level of nodes as the 64-byte messages formed by adjacent pairs
#[inline(always)]
fn as_pairs(nodes: &[[u8; NODE_SIZE]]) -> &[[u8; 64]] {
    debug_assert!(nodes.len() % 2 == 0);
    // SAFETY: [[u8; 32]; 2] and [u8; 64] have the same size and alignment (1)
    unsafe { core::slice::from_raw_parts(nodes.as_ptr() as *const [u8; 64], nodes.len() / 2) }
}

/// Reduce `len` initialized nodes at tree `height` by `steps` levels, pairing
/// an odd trailing node with a zero commitment. The result is left initialized
/// at the start of `nodes`; returns the remaining count.
#[inline(never)]
pub fn reduce(
    nodes: &mut [core::mem::MaybeUninit<[u8; NODE_SIZE]>],
    mut len: usize,
    mut height: usize,
    steps: usize,
) -> usize {
    let mut alt = [core::mem::MaybeUninit::<[u8; NODE_SIZE]>::uninit(); BATCH_LEAVES / 2];
    let mut in_alt = false;
    for _ in 0..steps {
        let (src, dst) = if in_alt {
            (&mut alt[..], &mut nodes[..])
        } else {
            (&mut nodes[..], &mut alt[..])
        };
        if len % 2 == 1 {
            src[len].write(get_zero_comm(height));
            len += 1;
        }
        len /= 2;
        // SAFETY: `src[..len * 2]` is initialized (either from input/previous step or zero comm)
        hash_many(
            as_pairs(unsafe { assume_init_slice(&src[..len * 2]) }),
            &mut dst[..len],
        );
        in_alt = !in_alt;
        height += 1;
    }
    if in_alt {
        nodes[..len].copy_from_slice(&alt[..len]);
    }
    len
}

/// Compute parent node from two children using a pre-allocated buffer
#[inline(always)]
pub fn compute_node_into(
    left: &[u8; NODE_SIZE],
    right: &[u8; NODE_SIZE],
    concat: &mut [u8; 64],
) -> [u8; NODE_SIZE] {
    concat[..NODE_SIZE].copy_from_slice(left);
    concat[NODE_SIZE..].copy_from_slice(right);
    truncated_hash_64(concat)
}

/// Pending subtree roots, one per tree level, updated like a binary counter
///
/// Bit `k` of `count` is set when `nodes[k]` holds the root of a complete
/// subtree of `2^k` leaves that is still waiting for its right sibling. Memory
/// is O(log n) regardless of input size.
#[derive(Clone, Copy)]
pub struct Stack {
    /// `nodes[k]` is a pending node at tree level `k + 1`; initialized iff
    /// `(count >> k) & 1 == 1`
    nodes: [core::mem::MaybeUninit<[u8; NODE_SIZE]>; MAX_LEVEL],
    /// Number of leaves pushed so far
    pub count: u64,
}

impl Stack {
    pub fn new() -> Self {
        Stack {
            nodes: [core::mem::MaybeUninit::uninit(); MAX_LEVEL],
            count: 0,
        }
    }

    /// Push the root of a complete subtree of `2^level` leaves, merging
    /// completed subtrees upward. `count` must be a multiple of `2^level`.
    #[inline]
    pub fn push_at(&mut self, root: [u8; NODE_SIZE], mut level: usize, concat: &mut [u8; 64]) {
        debug_assert!(self.count % (1 << level) == 0);
        self.count += 1 << level;
        let mut node = root;
        while self.count >> level & 1 == 0 {
            // SAFETY: before incrementing `count`, bit `level` was 1 (it carried to 0),
            // so `self.nodes[level]` is initialized.
            node = compute_node_into(
                unsafe { self.nodes[level].assume_init_ref() },
                &node,
                concat,
            );
            level += 1;
        }
        self.nodes[level].write(node);
    }

    /// Fold pending nodes into the root, padding with zero commitments
    ///
    /// Our leaves hash 64-byte halves of a quad, so they are level 1 of the
    /// reference tree (level 0 is the raw 32-byte FR32 chunks). Requires at
    /// least two leaves. Returns (height, root).
    pub fn fold(&self) -> (u8, [u8; NODE_SIZE]) {
        let n = self.count;
        let top = (u64::BITS - 1 - n.leading_zeros()) as usize;
        if n.is_power_of_two() {
            // SAFETY: bit `top` of `n` is 1, so `self.nodes[top]` is initialized
            return ((top + 1) as u8, unsafe { self.nodes[top].assume_init() });
        }

        // Carry the right-most partial subtree up to the level of `top`,
        // pairing it with a pending left sibling or a zero commitment
        let mut concat = [0u8; 64];
        let lowest = n.trailing_zeros() as usize;
        // SAFETY: bit `lowest` of `n` is 1
        let mut acc = compute_node_into(
            unsafe { self.nodes[lowest].assume_init_ref() },
            &get_zero_comm(lowest + 1),
            &mut concat,
        );
        for (level, node) in self.nodes[..top].iter().enumerate().skip(lowest + 1) {
            acc = if n >> level & 1 == 1 {
                // SAFETY: bit `level` of `n` is 1
                compute_node_into(unsafe { node.assume_init_ref() }, &acc, &mut concat)
            } else {
                compute_node_into(&acc, &get_zero_comm(level + 1), &mut concat)
            };
        }

        // SAFETY: bit `top` of `n` is 1
        (
            (top + 2) as u8,
            compute_node_into(
                unsafe { self.nodes[top].assume_init_ref() },
                &acc,
                &mut concat,
            ),
        )
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use alloc::vec::Vec;

    /// Naive level-by-level tree over level-1 leaves, padding odd levels
    pub fn naive_tree(leaves: &[[u8; NODE_SIZE]]) -> (u8, [u8; NODE_SIZE]) {
        let mut concat = [0u8; 64];
        let mut current = leaves.to_vec();
        let mut height = 1u8;
        while current.len() > 1 {
            if current.len() % 2 == 1 {
                current.push(get_zero_comm(height as usize));
            }
            current = current
                .chunks(2)
                .map(|pair| compute_node_into(&pair[0], &pair[1], &mut concat))
                .collect();
            height += 1;
        }
        (height, current[0])
    }

    #[test]
    fn test_stack_matches_naive_tree() {
        let mut concat = [0u8; 64];
        let leaves: Vec<[u8; NODE_SIZE]> = (0..600u32)
            .map(|i| {
                let mut block = [0u8; 64];
                block[..4].copy_from_slice(&i.to_le_bytes());
                truncated_hash_64(&block)
            })
            .collect();

        let mut stack = Stack::new();
        for n in 1..=leaves.len() {
            stack.push_at(leaves[n - 1], 0, &mut concat);
            let (height, root) = stack.fold();
            if n == 1 {
                // A single leaf is its own root; never happens in practice
                assert_eq!((height, root), (1, leaves[0]));
                continue;
            }
            assert_eq!((height, root), naive_tree(&leaves[..n]), "{n} leaves");
        }
    }
}
