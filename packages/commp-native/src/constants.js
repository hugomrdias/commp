/**
 * CommP constants shared by native and WASM fallback entry points
 */

/** Multihash code for fr32-sha2-256-trunc254-padded-binary-tree */
export const code = 0x1011

/** Multihash name */
export const name = /** @type {const} */ (
  'fr32-sha2-256-trunc254-padded-binary-tree'
)

export const NODE_SIZE = 32
export const IN_BYTES_PER_QUAD = 127

/**
 * The smallest payload accepted, in bytes.
 *
 * @deprecated Every payload size is accepted, so this is always 0.
 * @see https://github.com/filecoin-project/FIPs/blob/master/FRCs/frc-0069.md
 */
export const MIN_PAYLOAD_SIZE = 0

/**
 * Largest payload accepted, in bytes: 127 * 2^47 (~15.9 PiB)
 */
export const MAX_PAYLOAD_SIZE = 127n << 47n
export const HEIGHT_SIZE = 1
export const ROOT_SIZE = 32
