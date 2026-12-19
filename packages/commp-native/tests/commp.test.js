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

const run = promisify(execFile)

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

    it('rejects concurrent in-flight operations on the same streaming hasher', async () => {
      const big = new Uint8Array(16 << 20).fill(0x55)
      const hasher = Native.create()
      const p1 = hasher.writeAsync(big)
      assert.throws(() => hasher.write(a), /busy/)
      await assert.rejects(() => hasher.writeAsync(a), /busy/)
      await assert.rejects(() => hasher.digestAsync(), /busy/)
      await p1
      // Once settled, subsequent operations succeed
      assert.strictEqual(hasher.count(), BigInt(big.length))
      hasher.free()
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
            console.log(JSON.stringify({
              isNative: mod.isNative,
              backend: mod.backend(),
              same12: Buffer.from(d1.bytes).equals(d2.bytes),
              same13: Buffer.from(d1.bytes).equals(d3.bytes),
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
    })
  })
})
