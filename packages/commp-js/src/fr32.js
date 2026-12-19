/**
 * Optimized FR32 padding with fused SHA256 hashing
 *
 * FR32 padding adds 2 bits of padding per 254 bits of data, expanding
 * 127 bytes (quad) to 128 bytes. This module fuses the padding operation
 * with immediate SHA256 hashing to avoid intermediate allocations.
 *
 * @module
 */

import {
  IN_BYTES_PER_QUAD,
  NODE_SIZE,
  OUT_BYTES_PER_QUAD,
} from './constants.js'
import { truncatedHashInto } from './hash.js'

/**
 * Reusable buffer for FR32 padded output (128 bytes)
 * @type {Uint8Array}
 */
const FR32_BUFFER = new Uint8Array(OUT_BYTES_PER_QUAD)

/**
 * FR32 pads a 127-byte quad into the provided 128-byte output buffer
 *
 * FR32 encoding inserts 2 zero bits every 254 bits (31.75 bytes).
 * Each 127-byte input becomes 128 bytes with 4 zero-bit insertions.
 *
 * @param {Uint8Array} source - Source data (at least 127 bytes from offset)
 * @param {number} offset - Offset into source to read from
 * @param {Uint8Array} output - 128-byte output buffer
 */
export function fr32PadInto(source, offset, output) {
  // First 31 bytes + 6 bits are taken as-is
  for (let i = 0; i < 32; i++) {
    output[i] = source[offset + i]
  }
  // First 2-bit shim: clear top 2 bits
  output[31] &= 0b00111111

  // Second Fr: shift by 2 bits, combine with previous byte's top 6 bits
  let prev = source[offset + 31]
  for (let i = 32; i < 64; i++) {
    const cur = source[offset + i]
    output[i] = (cur << 2) | (prev >>> 6)
    prev = cur
  }
  output[63] &= 0b00111111

  // Third Fr: shift by 4 bits
  for (let i = 64; i < 96; i++) {
    const cur = source[offset + i]
    output[i] = (cur << 4) | (prev >>> 4)
    prev = cur
  }
  output[95] &= 0b00111111

  // Fourth Fr: shift by 6 bits
  for (let i = 96; i < 127; i++) {
    const cur = source[offset + i]
    output[i] = (cur << 6) | (prev >>> 2)
    prev = cur
  }
  // Last byte: just the top 6 bits of byte 126
  output[127] = prev >>> 2
}

/**
 * Reads a 127-byte quad, FR32 pads it, and hashes each 64-byte half into a
 * leaf, without allocating
 *
 * @example
 * ```ts twoslash
 * import { readQuad } from './fr32.js'
 *
 * const data = new Uint8Array(127).fill(0x42)
 * const leaves = new Uint8Array(64) // 2 x 32-byte nodes
 * readQuad(data, 0, leaves, 0)
 * // leaves now contains 2 truncated SHA256 hashes
 * ```
 *
 * @param {Uint8Array} source - Source data containing the quad
 * @param {number} sourceOffset - Offset into source where quad starts
 * @param {Uint8Array} leaves - Output buffer for the 2 leaf nodes
 * @param {number} leafOffset - Byte offset into leaves buffer where to write
 */
export function readQuad(source, sourceOffset, leaves, leafOffset) {
  fr32PadInto(source, sourceOffset, FR32_BUFFER)
  truncatedHashInto(FR32_BUFFER, 0, leaves, leafOffset)
  truncatedHashInto(FR32_BUFFER, 64, leaves, leafOffset + NODE_SIZE)
}

/**
 * Calculate the zero padding needed to round a payload up to a power-of-two
 * number of quads (minimum one quad)
 *
 * Matches `Unpadded.toPadding` in @web3-storage/data-segment.
 *
 * @param {bigint} payloadSize - Original payload size in bytes
 * @returns {number} - Zero padding in bytes
 */
export function toPadding(payloadSize) {
  const size = BigInt(IN_BYTES_PER_QUAD)
  let quads = 1n
  while (quads * size < payloadSize) quads *= 2n
  return Number(quads * size - payloadSize)
}
