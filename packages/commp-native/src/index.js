/**
 * Fast native CommP (Filecoin Piece Commitment) via Rust N-API with hardware
 * SHA-2, rayon parallel subtree reduction, non-blocking async APIs, and
 * automatic fallback to `@hugomrdias/commp-wasm` on unsupported platforms.
 *
 * @module @hugomrdias/commp-native
 */

import { loadNativeBinding } from './binding.cjs'
import {
  code,
  HEIGHT_SIZE,
  IN_BYTES_PER_QUAD,
  MAX_PAYLOAD_SIZE,
  MIN_PAYLOAD_SIZE,
  NODE_SIZE,
  name,
  ROOT_SIZE,
} from './constants.js'
import * as fallback from './fallback.js'

/**
 * @typedef {import('./types.js').PieceDigest} PieceDigest
 * @typedef {import('./types.js').StreamingHasher} StreamingHasher
 * @typedef {import('./types.js').RawDigest} RawDigest
 * @typedef {import('./types.js').NativeBinding} NativeBinding
 */

export {
  code,
  HEIGHT_SIZE,
  IN_BYTES_PER_QUAD,
  MAX_PAYLOAD_SIZE,
  MIN_PAYLOAD_SIZE,
  NODE_SIZE,
  name,
  ROOT_SIZE,
}

const MAX_PAYLOAD_PREFIX = 'ERR_COMMP_MAX_PAYLOAD: '

const nativeBinding = loadNativeBinding()

/** Whether the native Rust N-API addon is active */
export const isNative = nativeBinding !== null

/**
 * Convert a Rust `MaxPayloadError` sentinel into a JS `RangeError`
 *
 * @param {unknown} err
 * @returns {never}
 */
function rethrowMapped(err) {
  if (err instanceof Error && err.message.startsWith(MAX_PAYLOAD_PREFIX)) {
    throw new RangeError(err.message.slice(MAX_PAYLOAD_PREFIX.length))
  }
  throw err
}

/**
 * Build a `PieceDigest` from the single-buffer native `RawDigest`
 *
 * @param {RawDigest} raw
 * @returns {PieceDigest}
 */
function toPieceDigest(raw) {
  const { bytes, digestOffset, height, padding } = raw
  return {
    code,
    name,
    digest: bytes.subarray(digestOffset),
    bytes,
    height,
    root: bytes.slice(-ROOT_SIZE),
    padding,
  }
}

/**
 * Streaming CommP hasher backed by the native N-API addon
 *
 * @implements {StreamingHasher}
 */
class NativeStreamHasher {
  #inner

  /** @param {NativeBinding} binding */
  constructor(binding) {
    this.#inner = new binding.NativeHasher()
  }

  /**
   * Write bytes synchronously into the hasher
   *
   * @param {Uint8Array} bytes
   * @returns {this}
   */
  write(bytes) {
    if (bytes.length === 0) {
      return this
    }
    try {
      this.#inner.write(bytes)
    } catch (err) {
      rethrowMapped(err)
    }
    return this
  }

  /**
   * Write bytes asynchronously on the native worker pool without blocking the
   * JS event loop
   *
   * @param {Uint8Array} bytes
   * @returns {Promise<this>}
   */
  async writeAsync(bytes) {
    if (bytes.length === 0) {
      return this
    }
    try {
      await this.#inner.writeAsync(bytes)
    } catch (err) {
      rethrowMapped(err)
    }
    return this
  }

  /** @returns {bigint} */
  count() {
    return this.#inner.count()
  }

  /** @returns {PieceDigest} */
  digest() {
    return toPieceDigest(this.#inner.digest())
  }

  /** @returns {Promise<PieceDigest>} */
  async digestAsync() {
    return toPieceDigest(await this.#inner.digestAsync())
  }

  /** @returns {Uint8Array} */
  root() {
    return this.#inner.root()
  }

  /** @returns {Promise<Uint8Array>} */
  async rootAsync() {
    return await this.#inner.rootAsync()
  }

  /** @returns {this} */
  reset() {
    this.#inner.reset()
    return this
  }

  dispose() {
    this.#inner.free()
  }

  free() {
    this.#inner.free()
  }
}

/**
 * Active backend description (e.g. `"ARMv8 SHA2, 4 messages interleaved, 10 threads"`
 * or `"wasm simd128 (fallback)"`).
 *
 * @returns {string}
 */
export function backend() {
  return nativeBinding ? nativeBinding.backend() : fallback.backend()
}

/**
 * Create a streaming CommP hasher (native N-API or automatic WASM fallback)
 *
 * @returns {StreamingHasher}
 */
export function create() {
  return nativeBinding
    ? new NativeStreamHasher(nativeBinding)
    : fallback.create()
}

/**
 * Compute CommP digest synchronously (one-shot)
 *
 * @param {Uint8Array} payload
 * @returns {PieceDigest}
 */
export function digest(payload) {
  if (!nativeBinding) {
    return fallback.digest(payload)
  }
  try {
    return toPieceDigest(nativeBinding.digestSync(payload))
  } catch (err) {
    rethrowMapped(err)
  }
}

/**
 * Compute CommP digest asynchronously without blocking the JS event loop
 *
 * @param {Uint8Array} payload
 * @returns {Promise<PieceDigest>}
 */
export async function digestAsync(payload) {
  if (!nativeBinding) {
    return fallback.digestAsync(payload)
  }
  try {
    return toPieceDigest(await nativeBinding.digestAsync(payload))
  } catch (err) {
    rethrowMapped(err)
  }
}

/**
 * Compute just the 32-byte CommP root hash synchronously (one-shot)
 *
 * @param {Uint8Array} payload
 * @returns {Uint8Array}
 */
export function root(payload) {
  if (!nativeBinding) {
    return fallback.root(payload)
  }
  try {
    return nativeBinding.rootSync(payload)
  } catch (err) {
    rethrowMapped(err)
  }
}

/**
 * Compute just the 32-byte CommP root hash asynchronously without blocking the
 * JS event loop
 *
 * @param {Uint8Array} payload
 * @returns {Promise<Uint8Array>}
 */
export async function rootAsync(payload) {
  if (!nativeBinding) {
    return fallback.rootAsync(payload)
  }
  try {
    return await nativeBinding.rootAsync(payload)
  } catch (err) {
    rethrowMapped(err)
  }
}
