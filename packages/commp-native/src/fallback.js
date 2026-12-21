/**
 * WASM fallback entry point for browsers, Cloudflare Workers, edge runtimes,
 * and platforms without a prebuilt native N-API binary.
 *
 * Contains no Node.js built-in imports so bundlers can target any JS runtime.
 */

import * as wasm from '@hugomrdias/commp-wasm'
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
import { calculateWith, transformStreamWith } from './stream.js'

/**
 * @typedef {import('./types.js').PieceDigest} PieceDigest
 * @typedef {import('./types.js').StreamingHasher} StreamingHasher
 * @typedef {import('./types.js').CommPInput} CommPInput
 * @typedef {import('./types.js').CalculateOptions} CalculateOptions
 * @typedef {import('./types.js').CommPTransformStream} CommPTransformStream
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

/** Whether the native N-API addon is active (`false` in the WASM fallback) */
export const isNative = false

/**
 * Active backend description
 *
 * @returns {string}
 */
export function backend() {
  return 'wasm simd128 (fallback)'
}

/**
 * Streaming hasher backed by `@hugomrdias/commp-wasm`
 *
 * @implements {StreamingHasher}
 */
class WasmFallbackHasher {
  #inner = wasm.create()
  #freed = false

  #assertNotFreed() {
    if (this.#freed) {
      throw new Error('CommPHasher has been disposed')
    }
  }

  /**
   * @param {Uint8Array} bytes
   * @returns {this}
   */
  write(bytes) {
    this.#assertNotFreed()
    this.#inner.write(bytes)
    return this
  }

  /**
   * @param {Uint8Array} bytes
   * @returns {Promise<this>}
   */
  writeAsync(bytes) {
    return Promise.resolve().then(() => {
      this.#assertNotFreed()
      this.#inner.write(bytes)
      return this
    })
  }

  /** @returns {bigint} */
  count() {
    this.#assertNotFreed()
    return this.#inner.count()
  }

  /** @returns {PieceDigest} */
  digest() {
    this.#assertNotFreed()
    return this.#inner.digest()
  }

  /** @returns {Promise<PieceDigest>} */
  digestAsync() {
    return Promise.resolve().then(() => {
      this.#assertNotFreed()
      return this.#inner.digest()
    })
  }

  /** @returns {Uint8Array} */
  root() {
    this.#assertNotFreed()
    return this.#inner.digest().root
  }

  /** @returns {Promise<Uint8Array>} */
  rootAsync() {
    return Promise.resolve().then(() => {
      this.#assertNotFreed()
      return this.#inner.digest().root
    })
  }

  /** @returns {this} */
  reset() {
    this.#assertNotFreed()
    this.#inner.reset()
    return this
  }

  dispose() {
    this.free()
  }

  free() {
    if (this.#freed) {
      return
    }
    this.#freed = true
    this.#inner.free()
  }

  [Symbol.dispose]() {
    this.free()
  }
}

/**
 * Create a streaming CommP hasher (WASM fallback)
 *
 * @returns {StreamingHasher}
 */
export function create() {
  return new WasmFallbackHasher()
}

/**
 * Compute CommP digest synchronously (WASM fallback)
 *
 * @param {Uint8Array} payload
 * @returns {PieceDigest}
 */
export function digest(payload) {
  return wasm.digest(payload)
}

/**
 * Compute CommP digest asynchronously (WASM fallback)
 *
 * @param {Uint8Array} payload
 * @returns {Promise<PieceDigest>}
 */
export function digestAsync(payload) {
  return Promise.resolve().then(() => wasm.digest(payload))
}

/**
 * Compute 32-byte CommP root synchronously (WASM fallback)
 *
 * @param {Uint8Array} payload
 * @returns {Uint8Array}
 */
export function root(payload) {
  return wasm.root(payload)
}

/**
 * Compute 32-byte CommP root asynchronously (WASM fallback)
 *
 * @param {Uint8Array} payload
 * @returns {Promise<Uint8Array>}
 */
export function rootAsync(payload) {
  return Promise.resolve().then(() => wasm.root(payload))
}

/**
 * Compute CommP digest from a `Uint8Array`, `ReadableStream<Uint8Array>`, or
 * `AsyncIterable<Uint8Array>` (WASM fallback).
 *
 * For parity with the native backend (which overlaps reading the next chunk
 * with in-place worker-pool hashing), async sources must not mutate or reuse a
 * yielded `Uint8Array` after the next chunk is requested.
 *
 * @param {CommPInput} input
 * @param {CalculateOptions} [options]
 * @returns {Promise<PieceDigest>}
 */
export function calculate(input, options) {
  return calculateWith(create, digestAsync, input, options)
}

/**
 * Create a pass-through `TransformStream<Uint8Array, Uint8Array>` paired with
 * a `result` promise that resolves to the `PieceDigest` when the stream
 * flushes (WASM fallback)
 *
 * @returns {CommPTransformStream}
 */
export function transformStream() {
  return transformStreamWith(create)
}
