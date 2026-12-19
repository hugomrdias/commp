/* tslint:disable */
/* eslint-disable */

/**
 * Streaming CommP hasher with O(log n) memory
 */
export class CommPHasher {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Get bytes written count
     */
    count(): bigint;
    /**
     * Get the full multihash-encoded digest
     *
     * Returns: [code (varint 0x1011), size (varint), padding (varint), height (u8), root (32 bytes)]
     */
    digest(): Uint8Array;
    /**
     * Get the tree height
     */
    height(): number;
    /**
     * Create a new hasher
     */
    constructor();
    /**
     * Reset the hasher for reuse
     */
    reset(): void;
    /**
     * Get just the 32-byte CommP root hash
     */
    root(): Uint8Array;
    /**
     * Write bytes into the hasher
     *
     * Throws a `RangeError` (without changing the hasher) if the total would
     * exceed `MAX_PAYLOAD_SIZE`.
     */
    write(bytes: Uint8Array | number[]): void;
    /**
     * Write `len` bytes from the shared WASM input scratch buffer
     */
    write_scratch(len: number): void;
}

/**
 * One-shot digest: returns full multihash-encoded CommP
 *
 * Format: [code (varint 0x1011), size (varint), padding (varint), height (u8), root (32 bytes)]
 *
 * Use this when you need the complete Filecoin piece commitment with metadata.
 * The multihash code 0x1011 identifies this as "fr32-sha256-trunc254-padded-binary-tree".
 */
export function digest(data: Uint8Array | number[]): Uint8Array;

/**
 * One-shot root: returns just the 32-byte CommP root hash
 *
 * Use this when you only need the raw hash without multihash encoding.
 * This is the Merkle root of the FR32-padded, SHA256-hashed binary tree.
 */
export function root(data: Uint8Array | number[]): Uint8Array;

/**
 * One-shot root reading `len` bytes from the shared scratch buffer
 */
export function root_scratch(len: number): Uint8Array;

/**
 * Capacity in bytes of the shared input scratch buffer
 */
export function scratch_capacity(): number;

/**
 * Lazily allocate and return the linear-memory pointer of the shared input scratch buffer
 */
export function scratch_ptr(): number;

export function __wbg_set_wasm(val: WebAssembly.Exports): void;
export function __wbg_get_memory(): Uint8Array;
