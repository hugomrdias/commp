/**
 * CommP hashing API, shared by the entry points (index.js and
 * index.workerd.js), which each load the WASM their own way
 */

import {
  __wbg_get_memory as getWasmMemory,
  CommPHasher as WasmHasher,
  root_scratch as wasmRootScratch,
  scratch_capacity as wasmScratchCapacity,
  scratch_ptr as wasmScratchPtr,
} from './inline/commp_bg.js'
import { decode as varintDecode } from './varint.js'

/**
 * @typedef {import('./types.js').PieceDigest} PieceDigest
 * @typedef {import('./types.js').StreamingHasher} StreamingHasher
 */

/**
 * Cached pointer and capacity of the persistent WASM input scratch buffer.
 * Lazily initialized on first write/root so importing never touches WASM
 * (keeps CSP-blocked imports working until first use).
 */
let scratchOffset = 0
let scratchCap = 0

function ensureScratch() {
  if (scratchCap === 0) {
    scratchOffset = wasmScratchPtr()
    scratchCap = wasmScratchCapacity()
  }
}

/** Multihash code for fr32-sha2-256-trunc254-padded-binary-tree */
export const code = 0x1011

/** Multihash name */
export const name = /** @type {const} */ (
  'fr32-sha2-256-trunc254-padded-binary-tree'
)

/**
 * Streaming CommP hasher
 *
 * @example
 * ```ts twoslash
 * import { create } from '@hugomrdias/commp-wasm'
 *
 * const hasher = create()
 * hasher.write(new Uint8Array(1024).fill(0x42))
 * hasher.write(new Uint8Array(1024).fill(0x43))
 * const digest = hasher.digest()
 * console.log(digest.root) // 32-byte root hash
 * ```
 *
 * @implements {StreamingHasher}
 */
class Hasher {
  #inner = new WasmHasher()

  /**
   * Get the total number of bytes written
   *
   * @returns {bigint}
   */
  count() {
    return BigInt(this.#inner.count())
  }

  /**
   * Write bytes into the hasher
   *
   * @param {Uint8Array} bytes - Bytes to write
   * @returns {this}
   * @throws {RangeError} If the total would exceed `MAX_PAYLOAD_SIZE`; the
   * hasher is left unchanged
   */
  write(bytes) {
    if (bytes.length === 0) {
      return this
    }
    ensureScratch()
    if (bytes.length <= scratchCap) {
      getWasmMemory().set(bytes, scratchOffset)
      this.#inner.write_scratch(bytes.length)
      return this
    }
    // Rust checks each chunk; check the whole write first so a rejected write
    // never leaves earlier chunks applied
    if (this.count() + BigInt(bytes.length) > MAX_PAYLOAD_SIZE) {
      throw new RangeError(
        `Writing ${bytes.length} bytes exceeds max payload size of ${MAX_PAYLOAD_SIZE}`
      )
    }
    for (let offset = 0; offset < bytes.length; offset += scratchCap) {
      const chunk = bytes.subarray(offset, offset + scratchCap)
      getWasmMemory().set(chunk, scratchOffset)
      this.#inner.write_scratch(chunk.length)
    }
    return this
  }

  /**
   * Compute the digest
   *
   * @returns {PieceDigest}
   */
  digest() {
    // Format: code (varint) | size (varint) | padding (varint) | height | root
    const bytes = this.#inner.digest()
    const [, codeLength] = varintDecode(bytes, 0)
    const [, sizeLength] = varintDecode(bytes, codeLength)
    const digestStart = codeLength + sizeLength
    const [padding] = varintDecode(bytes, digestStart)

    const digest = bytes.subarray(digestStart)

    return {
      code,
      name,
      size: digest.byteLength,
      digest,
      bytes,
      height: bytes[bytes.length - ROOT_SIZE - HEIGHT_SIZE],
      root: bytes.slice(-ROOT_SIZE),
      padding,
    }
  }

  /**
   * Reset the hasher to initial state
   *
   * @returns {this}
   */
  reset() {
    this.#inner.reset()
    return this
  }

  /**
   * Dispose of resources
   */
  dispose() {
    this.#inner.free()
  }

  /**
   * Free WASM resources (alias for dispose)
   */
  free() {
    this.#inner.free()
  }
}

/**
 * Creates a new streaming CommP hasher
 *
 * @example
 * ```ts twoslash
 * import { create, digest } from '@hugomrdias/commp-wasm'
 *
 * // Streaming API
 * const hasher = create()
 * hasher.write(chunk1)
 * hasher.write(chunk2)
 * const result = hasher.digest()
 *
 * // One-shot API
 * const result2 = digest(fullData)
 * ```
 *
 * @returns {Hasher}
 */
export function create() {
  return new Hasher()
}

/**
 * Computes CommP digest of a complete payload (one-shot)
 *
 * @example
 * ```ts twoslash
 * import { digest } from '@hugomrdias/commp-wasm'
 *
 * const data = new Uint8Array(1024 * 1024).fill(0x42)
 * const result = digest(data)
 * console.log(result.root) // 32-byte piece commitment
 * ```
 *
 * @param {Uint8Array} payload - Data to compute CommP for
 * @returns {PieceDigest}
 */
export function digest(payload) {
  const hasher = create()
  try {
    return hasher.write(payload).digest()
  } finally {
    hasher.free()
  }
}

/**
 * Computes just the 32-byte root hash (faster, less allocations)
 *
 * @example
 * ```ts twoslash
 * import { root } from '@hugomrdias/commp-wasm'
 *
 * const data = new Uint8Array(1024 * 1024).fill(0x42)
 * const rootHash = root(data)
 * console.log(rootHash) // 32-byte Uint8Array
 * ```
 *
 * @param {Uint8Array} payload - Data to compute CommP for
 * @returns {Uint8Array}
 */
export function root(payload) {
  ensureScratch()
  if (payload.length <= scratchCap) {
    if (payload.length > 0) {
      getWasmMemory().set(payload, scratchOffset)
    }
    return wasmRootScratch(payload.length)
  }
  const hasher = new WasmHasher()
  try {
    for (let offset = 0; offset < payload.length; offset += scratchCap) {
      const chunk = payload.subarray(offset, offset + scratchCap)
      getWasmMemory().set(chunk, scratchOffset)
      hasher.write_scratch(chunk.length)
    }
    return hasher.root()
  } finally {
    hasher.free()
  }
}

// Re-export constants
export const NODE_SIZE = 32
export const IN_BYTES_PER_QUAD = 127

/**
 * The smallest payload accepted, in bytes. Payloads shorter than 127 bytes,
 * including empty ones, are zero-padded to 127 bytes, a 128 byte piece, as
 * FRC-0069 specifies.
 *
 * @deprecated Every payload size is accepted, so this is always 0.
 * @see https://github.com/filecoin-project/FIPs/blob/master/FRCs/frc-0069.md
 */
export const MIN_PAYLOAD_SIZE = 0

/**
 * Largest payload accepted, in bytes: 127 * 2^47 (~15.9 PiB)
 *
 * data-segment allows up to tree height 255, far beyond 64 bits. This is the
 * largest payload for which every derived size (padding, piece size) stays
 * below 2^53, so the digest fields are exact as JS numbers.
 */
export const MAX_PAYLOAD_SIZE = 127n << 47n
export const HEIGHT_SIZE = 1
export const ROOT_SIZE = 32
