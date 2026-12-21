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

  it('makes free()/dispose() idempotent and supports Symbol.dispose', () => {
    const hasher = Commp.create()
    hasher.write(payload(127))
    hasher.free()
    hasher.free()
    hasher.dispose()
    hasher[Symbol.dispose]()
    expect(() => hasher.digest()).toThrow(/disposed/)
  })

  it('calculate() handles Uint8Array, ReadableStream, and AsyncIterable', async () => {
    const data = payload(20_000)
    const expected = reference(data)

    expect((await Commp.calculate(data)).bytes).toEqual(expected.bytes)

    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(data.subarray(0, 7000))
        controller.enqueue(data.subarray(7000))
        controller.close()
      },
    })
    expect((await Commp.calculate(stream)).bytes).toEqual(expected.bytes)

    async function* iter() {
      await Promise.resolve()
      yield data.subarray(0, 5000)
      yield data.subarray(5000, 13_000)
      yield data.subarray(13_000)
    }
    expect((await Commp.calculate(iter())).bytes).toEqual(expected.bytes)
  })

  it('calculate() handles abort and source errors cleanly', async () => {
    const ac = new AbortController()
    const reason = new Error('workerd-abort')
    let pulls = 0
    const stream = new ReadableStream({
      pull(controller) {
        pulls++
        if (pulls === 1) {
          controller.enqueue(payload(4096))
          return
        }
        ac.abort(reason)
      },
    })
    await expect(
      Commp.calculate(stream, { signal: ac.signal })
    ).rejects.toThrow('workerd-abort')

    const boom = new Error('workerd-source-error')
    async function* failing() {
      await Promise.resolve()
      yield payload(1024)
      throw boom
    }
    await expect(Commp.calculate(failing())).rejects.toThrow(
      'workerd-source-error'
    )

    async function* badChunks() {
      await Promise.resolve()
      yield/** @type {Uint8Array} */ (/** @type {unknown} */ ('not-bytes'))
    }
    await expect(Commp.calculate(badChunks())).rejects.toThrow(TypeError)
  })

  it('transformStream() hashes passthrough, handles buffer reuse, cancel, and abort', async () => {
    const data = payload(32_768)
    const expected = reference(data)

    // Buffer-reusing producer
    const { transform, result } = Commp.transformStream()
    const writer = transform.writable.getWriter()
    const reader = transform.readable.getReader()
    const chunks = []
    const drain = (async () => {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(value.slice())
      }
    })()

    const shared = new Uint8Array(8192)
    for (let off = 0; off < data.length; off += shared.length) {
      shared.set(data.subarray(off, off + shared.length))
      await writer.write(shared)
      shared.fill(0xee)
    }
    await writer.close()
    await drain
    expect((await result).bytes).toEqual(expected.bytes)
    expect(chunks.reduce((acc, c) => acc + c.byteLength, 0)).toBe(data.length)

    // Downstream cancel
    const cancelled = Commp.transformStream()
    const cancelReason = new Error('workerd-cancel')
    await cancelled.transform.readable.getReader().cancel(cancelReason)
    await expect(cancelled.result).rejects.toThrow('workerd-cancel')

    // Upstream abort
    const aborted = Commp.transformStream()
    const abortReason = new Error('workerd-upstream-abort')
    await aborted.transform.writable.getWriter().abort(abortReason)
    await expect(aborted.result).rejects.toThrow('workerd-upstream-abort')
  })
})
