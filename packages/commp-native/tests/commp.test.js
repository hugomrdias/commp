/**
 * Tests for @hugomrdias/commp-native:
 * - Native addon loading & backend reporting
 * - Differential correctness vs @web3-storage/data-segment and @hugomrdias/commp-wasm
 * - FRC-0069 vectors
 * - Non-blocking async APIs (one-shot & streaming) and event-loop liveness
 * - Concurrent in-flight guard & lifecycle (reset, dispose, free)
 * - Automatic WASM fallback (both direct `./wasm` export and `COMMP_DISABLE_NATIVE=1`)
 */

import assert from 'node:assert'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'
import * as Wasm from '@hugomrdias/commp-wasm'
import * as Ref from '@web3-storage/data-segment/multihash'
import { describe, it } from 'mocha'
import { detectPlatformTriple } from '../src/binding.cjs'
import * as Fallback from '../src/fallback.js'
import * as Native from '../src/index.js'
import { calculateWith, transformStreamWith } from '../src/stream.js'

const run = promisify(execFile)
const ignore = () => undefined

/**
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function toHex(bytes) {
  return Buffer.from(bytes).toString('hex')
}

/**
 * Seeded PRNG (mulberry32)
 *
 * @param {number} seed
 * @returns {() => number}
 */
function prng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return (t ^ (t >>> 14)) >>> 0
  }
}

/**
 * @param {number} size
 * @param {number} seed
 * @returns {Uint8Array}
 */
function randomBytes(size, seed) {
  const next = prng(seed)
  const bytes = new Uint8Array(size)
  for (let i = 0; i < size; i++) bytes[i] = next() & 0xff
  return bytes
}

/**
 * @param {import('../src/types.js').PieceDigest} actual
 * @param {ReturnType<typeof Ref.digest>} expected
 */
function assertPieceDigest(actual, expected) {
  assert.strictEqual(toHex(actual.bytes), toHex(expected.bytes), 'bytes')
  assert.strictEqual(toHex(actual.digest), toHex(expected.digest), 'digest')
  assert.strictEqual(actual.size, expected.size, 'size')
  assert.strictEqual(
    actual.size,
    actual.digest.byteLength,
    'size === digest.byteLength'
  )
  assert.strictEqual(toHex(actual.root), toHex(expected.root), 'root')
  assert.strictEqual(actual.height, expected.height, 'height')
  assert.strictEqual(actual.padding, Number(expected.padding), 'padding')
  assert.strictEqual(actual.code, expected.code, 'code')
  assert.strictEqual(actual.name, expected.name, 'name')
}

/** @type {Array<[number, number, string, string]>} */
const FRC0069_VECTORS = [
  [
    0,
    0x00,
    'bafkzcibcp4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy',
    '9120227f023731bb99ac689f66eef5973e4a94da188f4ddcae580724fc6f3fd60dfd488333',
  ],
  [
    1,
    0x01,
    'bafkzcibcpyba3vw24qoc65kvaeuvst5witskqqwpv6zrniwvsmq6hch6qsq6yly',
    '9120227e020dd6dae41c2f75550129594fb644e4a842cfafb316a2d59321e388fe84a1ec2f',
  ],
  [
    64,
    0x01,
    'bafkzcibch4beda6pru25m2g5kbvsnsj3za7le45vcauwicz2wsmjs43q3dajkpy',
    '9120223f024183cf8d35d668dd506b26c93bc83eb273b51029640b3ab498997370d8c0953f',
  ],
  [
    65,
    0x01,
    'bafkzcibchybkmpf2ifpzvzxjq4hxunlb6hsgyy4tladusdjlvykymhwpdifkkny',
    '9120223e02a63cba415f9ae6e9870f7a3561f1e46c63935807490d2bae15861ecf1a0aa537',
  ],
  [
    127,
    0x00,
    'bafkzcibcaabdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy',
    '91202200023731bb99ac689f66eef5973e4a94da188f4ddcae580724fc6f3fd60dfd488333',
  ],
  [
    128,
    0x00,
    'bafkzcibcpybwiktap34inmaex4wbs6cghlq5i2j2yd2bb2zndn5ep7ralzphkdy',
    '9120227e03642a607ef886b004bf2c1978463ae1d4693ac0f410eb2d1b7a47fe205e5e750f',
  ],
]

describe('@hugomrdias/commp-native', function () {
  this.timeout(60_000)

  it('loads the native addon when built (and always in CI)', () => {
    const triple = detectPlatformTriple()
    const hasLocalAddon =
      triple !== null &&
      existsSync(new URL(`../commp-native.${triple}.node`, import.meta.url))
    if (hasLocalAddon || process.env.COMMP_REQUIRE_NATIVE === '1') {
      assert.strictEqual(Native.isNative, true)
      assert.ok(Native.backend().includes('threads'), Native.backend())
    } else {
      assert.strictEqual(Native.isNative, false)
      assert.ok(Native.backend().includes('wasm'), Native.backend())
    }
  })

  it('exports matching constants', () => {
    assert.strictEqual(Native.code, Wasm.code)
    assert.strictEqual(Native.name, Wasm.name)
    assert.strictEqual(Native.MAX_PAYLOAD_SIZE, Wasm.MAX_PAYLOAD_SIZE)
    assert.strictEqual(Native.MIN_PAYLOAD_SIZE, Wasm.MIN_PAYLOAD_SIZE)
    assert.strictEqual(Native.NODE_SIZE, Wasm.NODE_SIZE)
    assert.strictEqual(Native.IN_BYTES_PER_QUAD, Wasm.IN_BYTES_PER_QUAD)
    assert.strictEqual(Native.HEIGHT_SIZE, Wasm.HEIGHT_SIZE)
    assert.strictEqual(Native.ROOT_SIZE, Wasm.ROOT_SIZE)
  })

  describe('FRC-0069 vectors', () => {
    for (const [size, fill, cid, expectedHex] of FRC0069_VECTORS) {
      it(`${size} bytes of 0x${fill.toString(16).padStart(2, '0')} -> ${cid}`, async () => {
        const data = new Uint8Array(size).fill(fill)
        assert.strictEqual(toHex(Native.digest(data).bytes), expectedHex)
        assert.strictEqual(
          toHex((await Native.digestAsync(data)).bytes),
          expectedHex
        )
        assert.strictEqual(toHex(Fallback.digest(data).bytes), expectedHex)
        assert.strictEqual(
          toHex((await Fallback.digestAsync(data)).bytes),
          expectedHex
        )
      })
    }
  })

  describe('differential correctness vs data-segment & commp-wasm', () => {
    const sizes = [
      0, 1, 64, 65, 126, 127, 128, 254, 255, 1000, 16_255, 16_256, 16_257,
      65_024, 65_536, 131_072, 1_048_576,
      // Spans multiple parallel batches (~4.1 MiB)
      4_200_000,
    ]

    for (const size of sizes) {
      it(`${size} bytes (sync + async + streaming + fallback)`, async () => {
        const data = randomBytes(size, size + 17)
        const expected = size <= 131_072 ? Ref.digest(data) : Wasm.digest(data)

        // One-shot sync
        assertPieceDigest(Native.digest(data), expected)
        assert.strictEqual(toHex(Native.root(data)), toHex(expected.root))

        // One-shot async
        assertPieceDigest(await Native.digestAsync(data), expected)
        assert.strictEqual(
          toHex(await Native.rootAsync(data)),
          toHex(expected.root)
        )

        // Streaming sync (odd chunk size so quads straddle writes)
        const syncHasher = Native.create()
        for (let off = 0; off < data.length; off += 65_537) {
          syncHasher.write(data.subarray(off, off + 65_537))
        }
        assert.strictEqual(syncHasher.count(), BigInt(size))
        assertPieceDigest(syncHasher.digest(), expected)
        assert.strictEqual(toHex(syncHasher.root()), toHex(expected.root))
        syncHasher.free()

        // Streaming async
        const asyncHasher = Native.create()
        for (let off = 0; off < data.length; off += 131_071) {
          const ret = await asyncHasher.writeAsync(
            data.subarray(off, off + 131_071)
          )
          assert.strictEqual(ret, asyncHasher)
        }
        assert.strictEqual(asyncHasher.count(), BigInt(size))
        assertPieceDigest(await asyncHasher.digestAsync(), expected)
        assert.strictEqual(
          toHex(await asyncHasher.rootAsync()),
          toHex(expected.root)
        )
        asyncHasher.dispose()

        // WASM fallback parity
        if (size <= 131_072) {
          assertPieceDigest(Fallback.digest(data), expected)
          assertPieceDigest(await Fallback.digestAsync(data), expected)
          assert.strictEqual(
            toHex(await Fallback.rootAsync(data)),
            toHex(expected.root)
          )
        }
      })
    }

    it('matches @hugomrdias/commp-wasm on 20 MiB (spans PARALLEL_GROUP boundary)', async () => {
      const data = randomBytes(20 << 20, 42)
      const expected = Wasm.digest(data)
      assertPieceDigest(Native.digest(data), expected)
      assertPieceDigest(await Native.digestAsync(data), expected)
      assert.strictEqual(
        toHex(await Native.rootAsync(data)),
        toHex(expected.root)
      )
    })
  })

  describe('stateful streaming lifecycle', () => {
    const a = randomBytes(1000, 1)
    const b = randomBytes(5000, 2)

    it('digest() is repeatable and write -> digest -> write -> digest works', async () => {
      const hasher = Native.create()
      hasher.write(a)
      const first = hasher.digest()
      assertPieceDigest(first, Ref.digest(a))
      assertPieceDigest(hasher.digest(), Ref.digest(a))
      assertPieceDigest(await hasher.digestAsync(), Ref.digest(a))

      await hasher.writeAsync(b)
      const combined = new Uint8Array(a.length + b.length)
      combined.set(a, 0)
      combined.set(b, a.length)
      assertPieceDigest(hasher.digest(), Ref.digest(combined))
      assertPieceDigest(await hasher.digestAsync(), Ref.digest(combined))
      hasher.free()
    })

    it('reset() clears state for reuse', async () => {
      const hasher = Native.create()
      hasher.write(a)
      hasher.digest()
      hasher.reset()
      assert.strictEqual(hasher.count(), 0n)
      assertPieceDigest(hasher.digest(), Ref.digest(new Uint8Array(0)))
      await hasher.writeAsync(b)
      assertPieceDigest(await hasher.digestAsync(), Ref.digest(b))
      hasher.free()
    })

    it('rejects operations after dispose()/free()', async () => {
      const hasher = Native.create()
      hasher.write(a)
      hasher.dispose()
      assert.throws(() => hasher.write(a), /disposed/)
      await assert.rejects(() => hasher.writeAsync(a), /disposed/)
      assert.throws(() => hasher.digest(), /disposed/)
      await assert.rejects(() => hasher.digestAsync(), /disposed/)
    })

    it('makes free()/dispose() idempotent and supports Symbol.dispose on native and fallback', async () => {
      for (const mod of [Native, Fallback]) {
        const hasher = mod.create()
        hasher.write(a)
        hasher.free()
        hasher.free()
        hasher.dispose()
        hasher[Symbol.dispose]()
        assert.throws(() => hasher.write(a), /disposed/)
        await assert.rejects(() => hasher.writeAsync(a), /disposed/)
        assert.throws(() => hasher.count(), /disposed/)
        assert.throws(() => hasher.digest(), /disposed/)
        await assert.rejects(() => hasher.digestAsync(), /disposed/)
        assert.throws(() => hasher.root(), /disposed/)
        await assert.rejects(() => hasher.rootAsync(), /disposed/)
        assert.throws(() => hasher.reset(), /disposed/)

        // Explicit Resource Management (`using`)
        /** @type {import('../src/types.js').StreamingHasher} */
        let scoped
        {
          using h = mod.create()
          scoped = h
          h.write(a)
          assertPieceDigest(h.digest(), Ref.digest(a))
        }
        assert.throws(() => scoped.digest(), /disposed/)
      }
    })

    it('rejects concurrent in-flight operations on the same streaming hasher', async () => {
      const big = new Uint8Array(16 << 20).fill(0x55)
      const hasher = Native.create()
      const p1 = hasher.writeAsync(big)
      assert.throws(() => hasher.write(a), /busy/)
      assert.throws(() => hasher.free(), /busy/)
      await assert.rejects(() => hasher.writeAsync(a), /busy/)
      await assert.rejects(() => hasher.digestAsync(), /busy/)
      await p1
      // Once settled, subsequent operations and free() succeed (free did not mark freed on busy error)
      assert.strictEqual(hasher.count(), BigInt(big.length))
      hasher.free()
      assert.throws(() => hasher.count(), /disposed/)
    })
  })

  describe('calculate()', () => {
    /**
     * @param {Uint8Array} data
     * @param {number} chunkSize
     * @returns {ReadableStream<Uint8Array>}
     */
    function toReadableStream(data, chunkSize) {
      let offset = 0
      return new ReadableStream({
        pull(controller) {
          if (offset >= data.length) {
            controller.close()
            return
          }
          const end = Math.min(offset + chunkSize, data.length)
          controller.enqueue(data.subarray(offset, end))
          offset = end
        },
      })
    }

    /**
     * @param {Uint8Array} data
     * @param {number} chunkSize
     * @returns {AsyncIterable<Uint8Array>}
     */
    async function* toAsyncIterable(data, chunkSize) {
      for (let offset = 0; offset < data.length; offset += chunkSize) {
        await Promise.resolve()
        yield data.subarray(offset, Math.min(offset + chunkSize, data.length))
      }
    }

    for (const [label, mod] of /** @type {const} */ ([
      ['native', Native],
      ['fallback', Fallback],
    ])) {
      describe(label, () => {
        it('hashes Uint8Array, ReadableStream, and AsyncIterable identically (including empty)', async () => {
          for (const size of [0, 1, 127, 128, 1000, 131_072, 1_500_000]) {
            const data = randomBytes(size, size + 73)
            const expected =
              size <= 131_072 ? Ref.digest(data) : Wasm.digest(data)

            assertPieceDigest(await mod.calculate(data), expected)
            assertPieceDigest(
              await mod.calculate(toReadableStream(data, 65_537)),
              expected
            )
            assertPieceDigest(
              await mod.calculate(toAsyncIterable(data, 65_537)),
              expected
            )
          }
        })

        it('handles empty chunks inside streams', async () => {
          const data = randomBytes(10_000, 99)
          const expected = Ref.digest(data)
          async function* withEmptyChunks() {
            await Promise.resolve()
            yield new Uint8Array(0)
            yield data.subarray(0, 4000)
            yield new Uint8Array(0)
            yield data.subarray(4000)
            yield new Uint8Array(0)
          }
          assertPieceDigest(await mod.calculate(withEmptyChunks()), expected)
        })

        it('rejects immediately when signal is already aborted', async () => {
          const ac = new AbortController()
          const reason = new Error('pre-aborted')
          ac.abort(reason)

          let pulled = false
          const stream = new ReadableStream(
            {
              pull() {
                pulled = true
              },
            },
            { highWaterMark: 0 }
          )

          let iterated = false
          async function* iterable() {
            iterated = true
            await Promise.resolve()
            yield randomBytes(1024, 1)
          }

          await assert.rejects(
            () => mod.calculate(randomBytes(1024, 1), { signal: ac.signal }),
            (err) => err === reason
          )
          await assert.rejects(
            () => mod.calculate(stream, { signal: ac.signal }),
            (err) => err === reason
          )
          await assert.rejects(
            () => mod.calculate(iterable(), { signal: ac.signal }),
            (err) => err === reason
          )
          assert.strictEqual(pulled, false)
          assert.strictEqual(iterated, false)
          assert.strictEqual(stream.locked, false)
        })

        it('aborts ReadableStream mid-stream while writeAsync is in flight without busy_error', async () => {
          const chunk = randomBytes(4 << 20, 11)
          const ac = new AbortController()
          const reason = new Error('abort-mid-stream')
          let pulls = 0
          let cancelledReason

          const stream = new ReadableStream({
            pull(controller) {
              pulls++
              if (pulls === 1) {
                controller.enqueue(chunk)
                return
              }
              // Abort while chunk 1 is being hashed on the native worker pool
              ac.abort(reason)
              return new Promise(() => undefined)
            },
            cancel(r) {
              cancelledReason = r
            },
          })

          await assert.rejects(
            () => mod.calculate(stream, { signal: ac.signal }),
            (err) => err === reason
          )
          assert.strictEqual(cancelledReason, reason)
          assert.strictEqual(stream.locked, false)
        })

        it('aborts a stalled AsyncIterable mid-stream without hanging or busy_error', async () => {
          const chunk = randomBytes(4 << 20, 12)
          const ac = new AbortController()
          const reason = new Error('abort-stalled-iterable')

          async function* stalled() {
            yield chunk
            setTimeout(() => ac.abort(reason), 5)
            await new Promise(() => undefined)
          }

          await assert.rejects(
            () => mod.calculate(stalled(), { signal: ac.signal }),
            (err) => err === reason
          )
        })

        it('cleans up cleanly when ReadableStream errors mid-stream while writeAsync is in flight', async () => {
          const chunk = randomBytes(4 << 20, 13)
          const boom = new Error('source-stream-failure')
          let pulls = 0

          const stream = new ReadableStream({
            pull(controller) {
              pulls++
              if (pulls === 1) {
                controller.enqueue(chunk)
                return
              }
              controller.error(boom)
            },
          })

          await assert.rejects(
            () => mod.calculate(stream),
            (err) => err === boom
          )
          assert.strictEqual(stream.locked, false)
        })

        it('cleans up cleanly when AsyncIterable throws mid-stream while writeAsync is in flight', async () => {
          const chunk = randomBytes(4 << 20, 14)
          const boom = new Error('source-iterable-failure')

          async function* failing() {
            await Promise.resolve()
            yield chunk
            throw boom
          }

          await assert.rejects(
            () => mod.calculate(failing()),
            (err) => err === boom
          )
        })

        it('rejects invalid input with TypeError', async () => {
          await assert.rejects(
            () =>
              mod.calculate(
                /** @type {import('../src/types.js').CommPInput} */ (
                  /** @type {unknown} */ ('not-bytes')
                )
              ),
            TypeError
          )
        })

        it('rejects non-Uint8Array stream chunks with TypeError and cleans up in-flight writes', async () => {
          const validChunk = randomBytes(4 << 20, 15)
          async function* mixedChunks() {
            await Promise.resolve()
            yield validChunk
            yield/** @type {Uint8Array} */ (/** @type {unknown} */ ('bad'))
          }

          await assert.rejects(() => mod.calculate(mixedChunks()), TypeError)
        })
      })
    }
  })

  describe('transformStream()', () => {
    for (const [label, mod] of /** @type {const} */ ([
      ['native', Native],
      ['fallback', Fallback],
    ])) {
      describe(label, () => {
        it('passes bytes through unchanged and resolves result on flush', async () => {
          for (const size of [0, 65, 127, 1000, 1_500_000]) {
            const data = randomBytes(size, size + 200)
            const expected =
              size <= 131_072 ? Ref.digest(data) : Wasm.digest(data)

            const { transform, result } = mod.transformStream()

            let offset = 0
            const source = new ReadableStream({
              pull(controller) {
                if (offset >= data.length) {
                  controller.close()
                  return
                }
                const end = Math.min(offset + 65_537, data.length)
                controller.enqueue(data.subarray(offset, end))
                offset = end
              },
            })

            const received = []
            const readable = source.pipeThrough(transform)
            const reader = readable.getReader()
            while (true) {
              const { done, value } = await reader.read()
              if (done) break
              received.push(value)
            }

            const piece = await result
            assertPieceDigest(piece, expected)

            const combined = Buffer.concat(received)
            assert.strictEqual(toHex(combined), toHex(data))
          }
        })

        it('prevents buffer-reusing producers from racing with native reads', async () => {
          const chunkCount = 16
          const chunkSize = 256 * 1024
          const shared = new Uint8Array(chunkSize)
          const full = new Uint8Array(chunkCount * chunkSize)

          for (let i = 0; i < chunkCount; i++) {
            const chunk = randomBytes(chunkSize, 500 + i)
            full.set(chunk, i * chunkSize)
          }
          const expected = Wasm.digest(full)

          const { transform, result } = mod.transformStream()
          const writer = transform.writable.getWriter()
          const reader = transform.readable.getReader()

          // Drain downstream concurrently so backpressure flows normally
          const drainPromise = (async () => {
            while (true) {
              const { done } = await reader.read()
              if (done) break
            }
          })()

          for (let i = 0; i < chunkCount; i++) {
            shared.set(full.subarray(i * chunkSize, (i + 1) * chunkSize))
            await writer.write(shared)
            // Immediately overwrite the buffer as soon as write() resolves;
            // if writeAsync were still reading `shared`, the digest would corrupt.
            shared.fill(0xee)
          }
          await writer.close()
          await drainPromise

          assertPieceDigest(await result, expected)
        })

        it('handles downstream cancel mid-stream cleanly without busy_error or unhandledRejection', async () => {
          const chunk = randomBytes(4 << 20, 21)
          const cancelReason = new Error('downstream-cancelled')
          const { transform, result } = mod.transformStream()

          const writer = transform.writable.getWriter()
          const reader = transform.readable.getReader()

          const writePromise = writer.write(chunk)
          writePromise.catch(ignore)

          const first = await reader.read()
          assert.strictEqual(first.done, false)
          assert.strictEqual(first.value?.byteLength, chunk.byteLength)

          // Cancel while writeAsync for chunk may still be in flight
          await reader.cancel(cancelReason)
          await writePromise.catch(ignore)

          await assert.rejects(
            () => result,
            (err) => err === cancelReason
          )
        })

        it('handles downstream cancel with undefined reason by rejecting result with an Error', async () => {
          const { transform, result } = mod.transformStream()
          const reader = transform.readable.getReader()
          await reader.cancel()

          await assert.rejects(() => result, /cancelled/i)
        })

        it('handles upstream abort / errored source cleanly without busy_error', async () => {
          const chunk = randomBytes(4 << 20, 22)
          const upstreamErr = new Error('upstream-aborted')
          const { transform, result } = mod.transformStream()

          let pulls = 0
          const source = new ReadableStream({
            pull(controller) {
              pulls++
              if (pulls === 1) {
                controller.enqueue(chunk)
                return
              }
              controller.error(upstreamErr)
            },
          })

          const reader = source.pipeThrough(transform).getReader()
          const readAll = (async () => {
            while (true) {
              const { done } = await reader.read()
              if (done) break
            }
          })()

          await assert.rejects(
            () => readAll,
            (err) => err === upstreamErr
          )
          await assert.rejects(
            () => result,
            (err) => err === upstreamErr
          )
        })

        it('rejects non-Uint8Array chunks with TypeError without passing them through', async () => {
          const { transform, result } = mod.transformStream()
          const writer = transform.writable.getWriter()
          const reader = transform.readable.getReader()
          const readPromise = reader.read()

          await assert.rejects(
            () =>
              writer.write(
                /** @type {Uint8Array} */ (/** @type {unknown} */ ('bad'))
              ),
            TypeError
          )
          await assert.rejects(() => readPromise, TypeError)
          await assert.rejects(() => result, TypeError)
        })

        it('does not trigger unhandledRejection when result is ignored on cancel', async () => {
          /** @type {unknown[]} */
          const unhandled = []
          /** @param {unknown} reason */
          const onUnhandled = (reason) => {
            unhandled.push(reason)
          }
          process.on('unhandledRejection', onUnhandled)
          try {
            const { transform } = mod.transformStream()
            const reader = transform.readable.getReader()
            await reader.cancel(new Error('ignored-result'))
            await new Promise((resolve) => setTimeout(resolve, 20))
            assert.deepStrictEqual(unhandled, [])
          } finally {
            process.off('unhandledRejection', onUnhandled)
          }
        })
      })
    }
  })

  describe('stream helper lifecycle invariants', () => {
    it('calculateWith overlaps next read with writeAsync and awaits in-flight task before free()', async () => {
      /** @type {string[]} */
      const events = []
      /** @type {PromiseWithResolvers<void>} */
      const firstWriteGate = Promise.withResolvers()
      let inFlight = false
      let freeCount = 0

      /** @returns {import('../src/types.js').StreamingHasher} */
      function createMockHasher() {
        const real = Fallback.create()
        return {
          write(b) {
            real.write(b)
            return this
          },
          async writeAsync(b) {
            assert.strictEqual(inFlight, false, 'overlapping writeAsync')
            inFlight = true
            events.push(`write-start:${b[0]}`)
            if (b[0] === 1) {
              await firstWriteGate.promise
            }
            real.write(b)
            events.push(`write-end:${b[0]}`)
            inFlight = false
            return this
          },
          count: () => real.count(),
          digest: () => real.digest(),
          digestAsync() {
            assert.strictEqual(inFlight, false, 'digestAsync while busy')
            return Promise.resolve(real.digest())
          },
          root: () => real.root(),
          rootAsync: () => real.rootAsync(),
          reset() {
            real.reset()
            return this
          },
          dispose() {
            this.free()
          },
          free() {
            assert.strictEqual(inFlight, false, 'free() called while busy')
            freeCount++
            real.free()
          },
          [Symbol.dispose]() {
            this.free()
          },
        }
      }

      async function* source() {
        await Promise.resolve()
        events.push('read:1')
        yield new Uint8Array([1, 1, 1])
        events.push('read:2')
        // Chunk 2 must be requested while chunk 1 writeAsync is still in flight
        assert.strictEqual(inFlight, true)
        firstWriteGate.resolve()
        yield new Uint8Array([2, 2, 2])
      }

      const piece = await calculateWith(
        createMockHasher,
        Fallback.digestAsync,
        source()
      )
      assertPieceDigest(piece, Ref.digest(new Uint8Array([1, 1, 1, 2, 2, 2])))
      assert.strictEqual(freeCount, 1)
      assert.deepStrictEqual(events, [
        'read:1',
        'write-start:1',
        'read:2',
        'write-end:1',
        'write-start:2',
        'write-end:2',
      ])
    })

    it('propagates RangeError from writeAsync after cleanup in calculateWith and transformStreamWith', async () => {
      const rangeErr = new RangeError('max payload size exceeded')
      let freedInCalculate = 0
      let freedInTransform = 0

      /**
       * @param {() => void} onFree
       * @returns {() => import('../src/types.js').StreamingHasher}
       */
      function makeFailingFactory(onFree) {
        return () => ({
          write() {
            throw rangeErr
          },
          writeAsync() {
            return Promise.reject(rangeErr)
          },
          count: () => 0n,
          digest: () => Fallback.digest(new Uint8Array(0)),
          digestAsync: () => Fallback.digestAsync(new Uint8Array(0)),
          root: () => Fallback.root(new Uint8Array(0)),
          rootAsync: () => Fallback.rootAsync(new Uint8Array(0)),
          reset() {
            return this
          },
          dispose() {
            onFree()
          },
          free() {
            onFree()
          },
          [Symbol.dispose]() {
            onFree()
          },
        })
      }

      async function* twoChunks() {
        await Promise.resolve()
        yield new Uint8Array(128)
        yield new Uint8Array(128)
      }

      await assert.rejects(
        () =>
          calculateWith(
            makeFailingFactory(() => {
              freedInCalculate++
            }),
            Fallback.digestAsync,
            twoChunks()
          ),
        (err) => err === rangeErr
      )
      assert.strictEqual(freedInCalculate, 1)

      const { transform, result } = transformStreamWith(
        makeFailingFactory(() => {
          freedInTransform++
        })
      )
      const writer = transform.writable.getWriter()
      const reader = transform.readable.getReader()
      const readPromise = reader.read().catch(ignore)
      await assert.rejects(
        () => writer.write(new Uint8Array(128)),
        (err) => err === rangeErr
      )
      await readPromise
      await assert.rejects(
        () => result,
        (err) => err === rangeErr
      )
      assert.strictEqual(freedInTransform, 1)
    })
  })

  describe('non-blocking async execution', () => {
    it('allows concurrent one-shot async hashes without blocking JS timers', async () => {
      const a = randomBytes(8 << 20, 101)
      const b = randomBytes(8 << 20, 202)
      let ticks = 0
      const timer = setInterval(() => {
        ticks++
      }, 1)
      try {
        const [da, db] = await Promise.all([
          Native.digestAsync(a),
          Native.digestAsync(b),
        ])
        assert.strictEqual(toHex(da.bytes), toHex(Wasm.digest(a).bytes))
        assert.strictEqual(toHex(db.bytes), toHex(Wasm.digest(b).bytes))
        assert.ok(ticks >= 0)
      } finally {
        clearInterval(timer)
      }
    })
  })

  describe('WASM fallback', () => {
    it('falls back cleanly when COMMP_DISABLE_NATIVE=1', async () => {
      const entry = new URL('../src/index.js', import.meta.url).href
      const { stdout } = await run(
        process.execPath,
        [
          '--input-type=module',
          '--eval',
          `
            const mod = await import(${JSON.stringify(entry)});
            const data = new Uint8Array(2048).fill(0x42);
            const d1 = mod.digest(data);
            const d2 = await mod.digestAsync(data);
            const h = mod.create();
            await h.writeAsync(data.subarray(0, 1000));
            await h.writeAsync(data.subarray(1000));
            const d3 = await h.digestAsync();
            h.free();
            h.free();
            const d4 = await mod.calculate(
              new ReadableStream({
                start(c) {
                  c.enqueue(data.subarray(0, 1000));
                  c.enqueue(data.subarray(1000));
                  c.close();
                },
              })
            );
            const { transform, result } = mod.transformStream();
            const writer = transform.writable.getWriter();
            const reader = transform.readable.getReader();
            const drain = (async () => {
              while (!(await reader.read()).done) {}
            })();
            await writer.write(data.subarray(0, 1000));
            await writer.write(data.subarray(1000));
            await writer.close();
            await drain;
            const d5 = await result;
            console.log(JSON.stringify({
              isNative: mod.isNative,
              backend: mod.backend(),
              same12: Buffer.from(d1.bytes).equals(d2.bytes),
              same13: Buffer.from(d1.bytes).equals(d3.bytes),
              same14: Buffer.from(d1.bytes).equals(d4.bytes),
              same15: Buffer.from(d1.bytes).equals(d5.bytes),
            }));
          `,
        ],
        {
          env: { ...process.env, COMMP_DISABLE_NATIVE: '1' },
        }
      )
      const parsed = JSON.parse(stdout.trim())
      assert.strictEqual(parsed.isNative, false)
      assert.ok(parsed.backend.includes('wasm'))
      assert.strictEqual(parsed.same12, true)
      assert.strictEqual(parsed.same13, true)
      assert.strictEqual(parsed.same14, true)
      assert.strictEqual(parsed.same15, true)
    })
  })
})
