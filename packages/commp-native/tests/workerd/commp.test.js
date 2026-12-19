/**
 * workerd (Cloudflare Workers) tests for @hugomrdias/commp-native
 *
 * Verifies that the `workerd` export condition resolves to the zero-Node
 * `@hugomrdias/commp-wasm` fallback (which in turn loads the precompiled `.wasm`
 * module) with full sync and async API parity.
 */

import * as Commp from '@hugomrdias/commp-native'
import * as Ref from '@web3-storage/data-segment/multihash'
import { describe, expect, it } from 'vitest'

const SIZES = [65, 127, 1000, (1 << 20) + 1]

/**
 * @param {number} size
 */
function payload(size) {
  const bytes = new Uint8Array(size)
  for (let i = 0; i < size; i++) {
    bytes[i] = (i * 31 + 7) & 0xff
  }
  return bytes
}

/**
 * @param {Uint8Array} data
 */
function reference(data) {
  const hasher = Ref.create()
  hasher.write(data)
  return hasher.digest()
}

describe('workerd', () => {
  it('resolves to the WASM fallback without Node built-ins', () => {
    expect(Commp.isNative).toBe(false)
    expect(Commp.backend()).toContain('wasm')
  })

  for (const size of SIZES) {
    it(`matches data-segment for ${size} bytes (sync + async + streaming)`, async () => {
      const data = payload(size)
      const expected = reference(data)
      const expectedRoot = expected.digest.subarray(-32)

      expect(Commp.root(data)).toEqual(expectedRoot)
      expect(await Commp.rootAsync(data)).toEqual(expectedRoot)
      expect(Commp.digest(data).bytes).toEqual(expected.bytes)
      expect((await Commp.digestAsync(data)).bytes).toEqual(expected.bytes)

      const hasher = Commp.create()
      await hasher.writeAsync(data.subarray(0, Math.floor(size / 2)))
      await hasher.writeAsync(data.subarray(Math.floor(size / 2)))
      expect((await hasher.digestAsync()).bytes).toEqual(expected.bytes)
      hasher.free()
    })
  }

  it('hashes after a dynamic import', async () => {
    const { isNative, rootAsync } = await import('@hugomrdias/commp-native')
    expect(isNative).toBe(false)
    const data = payload(127)
    expect(await rootAsync(data)).toEqual(reference(data).digest.subarray(-32))
  })
})
