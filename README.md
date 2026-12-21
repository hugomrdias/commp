# commp

Fast CommP (Filecoin Piece Commitment) implementations in Rust (Native N-API and WASM) and pure JavaScript.

- **Native N-API** (`@hugomrdias/commp-native`): **~184x faster** than the original JavaScript implementation at 1 MiB in Node (**~3.8 GiB/s**) and up to **~5.1–5.3 GiB/s** on larger payloads (16–256 MiB) on Apple M1 Pro, using hardware SHA-2 (ARMv8 SHA2, AVX-512, SHA-NI, AVX2, NEON), `rayon` multi-core subtree reduction, non-blocking async APIs, and automatic fallback to `@hugomrdias/commp-wasm` in browsers, Cloudflare Workers, or unsupported platforms.
- **Rust WASM** (`@hugomrdias/commp-wasm`): **~12x faster** in Node (**~250 MiB/s**) and **~15–44x faster** in browsers (**~230–252 MiB/s**), hashing 8 SHA-256 messages at once with 2×4 interleaved SIMD128, v128 FR32 padding, a persistent scratch buffer, and a **22.9 KiB** inline base64 binary for zero-config synchronous usage.
- **Pure JS** (`@hugomrdias/commp-js`): zero-dependency, no-WASM fallback streaming with O(log n) memory.

## Packages

| Package | Runtime | Highlights |
| --- | --- | --- |
| [`@hugomrdias/commp-native`](packages/commp-native/README.md) | Node.js, Bun (+ automatic WASM fallback everywhere else) | Prebuilt N-API addons for 7 targets, hardware SHA-2, `rayon` parallelism, sync & non-blocking async APIs, `bun build --compile` support |
| [`@hugomrdias/commp-wasm`](packages/commp-wasm/README.md) | Node.js, browsers, Deno, Bun, Cloudflare Workers | 8-lane SIMD128 SHA-256, v128 FR32, 22.9 KiB inline base64 WASM (zero async init) + precompiled `workerd` entry |
| [`@hugomrdias/commp-js`](packages/commp-js/README.md) | Any JS runtime | Pure JavaScript, zero dependencies, no WebAssembly |

## Benchmarks

### Node

Node 26, Apple M1 Pro (10 threads, ARMv8 SHA2), 1 MiB (`pnpm bench`):

| Implementation | MiB/s | Speedup |
| --- | --- | --- |
| Original JS (`@web3-storage/data-segment`) | 21.0 | 1.00x |
| Pure JS (`@hugomrdias/commp-js`) | 47.8 | 2.28x |
| Rust WASM (`@hugomrdias/commp-wasm`, inline) | 250.3 | 11.94x |
| **Rust Native N-API (`@hugomrdias/commp-native`, async)** | **3,371.3** | **160.8x** |
| **Rust Native N-API (`@hugomrdias/commp-native`, sync)** | **3,767.8** | **179.8x** |
| **Rust Native N-API (`@hugomrdias/commp-native`, one-shot)** | **3,856.8** | **184.0x** |

On larger payloads where `rayon` amortizes thread dispatch across all cores, `@hugomrdias/commp-native` reaches **~5,244 MiB/s (5.12 GiB/s)** sync at 16–32 MiB and up to **~5,442 MiB/s (5.31 GiB/s)** async at 256 MiB.

### Browsers

Apple M1 Pro, 1 MiB streaming, via [playwright-test](https://github.com/hugomrdias/playwright-test) (`pnpm bench:browser --browser <name>`):

| Implementation | Chromium 159 | Firefox 159 | WebKit (Safari 27.2) |
| --- | --- | --- | --- |
| Original JS (`@web3-storage/data-segment`) | 7.8 | 5.2 | 17.0 |
| Pure JS (`@hugomrdias/commp-js`) | 47.6 | 43.7 | 40.7 |
| **Rust WASM (inline, streaming)** | **244.2** | **222.0** | **248.8** |
| **Rust WASM (inline, one-shot)** | **248.5** | **230.1** | **252.0** |
| WASM speedup vs original | 31.9x | 44.4x | 14.8x |

### Native and Go

[compare/](compare/README.md) checks the native Rust and WASM builds against
[go-fil-commp-hashhash](https://github.com/filecoin-project/go-fil-commp-hashhash)
for correctness, speed and memory. It runs with SHA extensions on and off, and
writes one results file per machine (`pnpm compare`).

## Quick Start

### Native (with automatic WASM fallback)

```javascript
import {
  backend,
  create,
  digest,
  digestAsync,
  isNative,
  root,
  rootAsync,
} from '@hugomrdias/commp-native'

// Non-blocking one-shot (runs off the JS event loop with rayon parallelism)
const data = new Uint8Array(1024 * 1024).fill(0x42)
const result = await digestAsync(data)
const rootHash = await rootAsync(data)

// Synchronous one-shot (zero-copy borrow of Uint8Array / Buffer)
const syncResult = digest(data)
const syncRoot = root(data)

// Streaming (sync or async)
const hasher = create()
await hasher.writeAsync(chunk1)
await hasher.writeAsync(chunk2)
const streamResult = await hasher.digestAsync()
hasher.free() // Free native/WASM memory when done

console.log(isNative, backend())
```

### WASM (zero-config, no native addons)

```javascript
// Just import and use - no async init needed!
import { create, root, digest } from '@hugomrdias/commp-wasm'

// One-shot API - just get the 32-byte root
const data = new Uint8Array(1024 * 1024).fill(0x42)
const rootHash = root(data) // 32-byte Uint8Array

// Streaming API - for large files or chunked data
const hasher = create()
hasher.write(chunk1)
hasher.write(chunk2)
const result = hasher.digest()
console.log(result.root) // 32-byte root hash
console.log(result.height) // tree height
console.log(result.padding) // zero-padding added
hasher.free() // Free WASM memory when done
```

## Project Structure

A pnpm workspace orchestrated with [Turborepo](https://turborepo.com), released with [release-please](https://github.com/googleapis/release-please).

```text
commp/
├── packages/
│   ├── commp-native/                # @hugomrdias/commp-native - Native N-API + WASM fallback
│   │   ├── src/
│   │   │   ├── index.js             # Node.js / Bun entry (loads .node addon or falls back)
│   │   │   ├── binding.cjs          # Static CJS loader (supports bun build --compile)
│   │   │   └── fallback.js          # Browser / workerd / edge entry (pure WASM, no Node built-ins)
│   │   ├── scripts/
│   │   │   ├── build-native.js      # Builds local or cross-target .node addon
│   │   │   ├── stage-platform-packages.js # Stages optional per-platform npm packages
│   │   │   └── targets.js           # Supported N-API target matrix
│   │   └── tests/                   # Native, fallback, differential and workerd tests
│   ├── commp-wasm/                  # @hugomrdias/commp-wasm - Rust WASM package
│   │   ├── src/
│   │   │   ├── index.js             # Main entry point
│   │   │   ├── index.workerd.js     # Cloudflare Workers entry (imports the .wasm)
│   │   │   ├── api.js               # Hashing API shared by both entries
│   │   │   └── inline/              # Inline base64 WASM (generated, committed)
│   │   ├── scripts/
│   │   │   └── build-inline-wasm.js # Converts WASM to inline base64
│   │   └── tests/                   # Vector, FRC-0069, differential and workerd tests
│   ├── commp-js/                    # @hugomrdias/commp-js - Pure JS package
│   │   ├── src/
│   │   └── tests/
│   └── bench/                       # Benchmarks (private, not published)
├── rs/
│   ├── commp/                       # Shared Rust core crate (WASM + native)
│   │   ├── Cargo.toml
│   │   ├── src/
│   │   │   ├── lib.rs               # Crate setup, constants, scratch buffer, one-shot API
│   │   │   ├── hasher.rs            # Streaming CommPHasher
│   │   │   ├── fr32.rs              # FR32 padding (v128 on wasm32, AVX2 on x86_64, 64-bit limb shifts elsewhere)
│   │   │   ├── tree.rs              # Zero commitments, subtree stack, rayon reduction
│   │   │   ├── multihash.rs         # Digest encoding
│   │   │   └── sha256/              # Multi-message SHA-256 backends (ARMv8, x86, WASM 8-lane)
│   │   └── tests/                   # go-fil-commp-hashhash and FRC-0069 known-answer tests
│   └── commp-native/                # Rust N-API crate (wraps rs/commp with parallel feature)
├── compare/                         # Rust/WASM vs go-fil-commp-hashhash comparison
└── .github/
    ├── release-please-config.json
    └── release-please-manifest.json
```

## Prerequisites

- [Node.js](https://nodejs.org/) >= 24
- [pnpm](https://pnpm.io/) >= 12
- To rebuild the native addon or WASM: [Rust](https://rustup.rs/) (pinned via `rust-toolchain.toml` to `1.100.0`), plus [wasm-pack](https://rustwasm.github.io/wasm-pack/installer/) and [binaryen](https://github.com/WebAssembly/binaryen) (`wasm-opt`) for WASM

```bash
# Install Node.js dependencies
pnpm install

# Only needed to rebuild native or WASM artifacts
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
cargo install wasm-pack
```

## Building

### Native addon

Prebuilt `.node` binaries are published to npm as optional platform packages for `darwin-arm64`, `darwin-x64`, `linux-x64-gnu` (glibc ≥ 2.17), `linux-arm64-gnu` (glibc ≥ 2.17), `linux-x64-musl`, `linux-arm64-musl`, and `win32-x64-msvc`. To build the native addon locally from source:

```bash
pnpm build:native
```

### Inline WASM

The inline WASM in `packages/commp-wasm/src/inline` is committed, so `@hugomrdias/commp-wasm` works straight from source. After changing `rs/commp`, rebuild it and commit the result (CI fails if it is stale):

```bash
pnpm build:wasm
```

This runs `wasm-pack` on `rs/commp` and then embeds the binary as a base64 string for synchronous loading (no async init, works everywhere). It also writes the raw `.wasm` and a Cloudflare Workers entry that imports it:

```text
WASM binary size: 23488 bytes
Base64 size: 31320 chars
Created: packages/commp-wasm/src/inline/commp_bg.wasm.js
Created: packages/commp-wasm/src/inline/commp_bg.js
Created: packages/commp-wasm/src/inline/commp.js
Created: packages/commp-wasm/src/inline/commp_bg.wasm
Created: packages/commp-wasm/src/inline/commp.workerd.js
```

## Usage

Both `@hugomrdias/commp-native` and `@hugomrdias/commp-wasm` work in Node.js, browsers, Deno, Bun and Cloudflare Workers with no async init required:

- `@hugomrdias/commp-native` loads the platform `.node` addon in Node.js and Bun (including `bun build --compile` standalone executables), and resolves straight to its zero-Node-built-in WASM fallback in browsers, Cloudflare Workers (`workerd`), and edge runtimes (`edge-light`), or on platforms without a prebuilt binary. Set `COMMP_DISABLE_NATIVE=1` to force the WASM fallback, or `COMMP_DEBUG=1` to log addon load errors.
- `@hugomrdias/commp-wasm` uses inline base64 WASM everywhere and switches automatically to a precompiled `.wasm` import under the `workerd` export condition.

```javascript
import { create, root, digest } from '@hugomrdias/commp-wasm'

// One-shot: just get the 32-byte root
const data = new Uint8Array(1024 * 1024)
const rootHash = root(data)

// One-shot: get full multihash digest (with metadata)
const result = digest(data)
console.log(result.root) // 32-byte root hash
console.log(result.height) // tree height
console.log(result.padding) // zero-padding added

// Streaming: for large files
const hasher = create()
for (const chunk of chunks) {
  hasher.write(chunk)
}
const streamResult = hasher.digest()
hasher.free()
```

## API Reference

All three packages share the same `PieceDigest` shape and synchronous API (`create`, `digest`, `MAX_PAYLOAD_SIZE`); `@hugomrdias/commp-native` and `@hugomrdias/commp-wasm` also export `root` and `hasher.free()`, and `@hugomrdias/commp-native` adds non-blocking async variants and backend introspection.

### `root(data: Uint8Array): Uint8Array`

Returns the raw **32-byte CommP root hash** (Merkle root of the FR32-padded tree).

Use when you only need the hash itself, e.g., for comparisons or storage.

### `digest(data: Uint8Array): PieceDigest`

Returns a `PieceDigest` object with:

| Field     | Type         | Description                                                  |
| --------- | ------------ | ------------------------------------------------------------ |
| `code`    | `number`     | `0x1011` - multihash identifier                              |
| `name`    | `string`     | `"fr32-sha2-256-trunc254-padded-binary-tree"`                |
| `size`    | `number`     | Byte length of `digest` (`multiformats` `MultihashDigest`)   |
| `bytes`   | `Uint8Array` | Full multihash-encoded digest                                |
| `digest`  | `Uint8Array` | Digest payload (padding + height + root)                     |
| `root`    | `Uint8Array` | 32-byte Merkle root                                          |
| `height`  | `number`     | Tree height (log₂ of piece size ÷ 32)                        |
| `padding` | `number`     | Zero-padding bytes added                                     |

### `create(): Hasher`

Creates a streaming hasher for processing data in chunks.

#### Hasher methods

- `write(data: Uint8Array): this` - Write data chunk. Throws a `RangeError`, leaving the hasher unchanged, if the total would exceed `MAX_PAYLOAD_SIZE`
- `digest(): PieceDigest` - Get full digest result
- `count(): bigint` - Get bytes written
- `reset(): this` - Reset hasher state
- `free(): void` (alias `dispose()`) - Free native/WASM memory (call when done; `commp-js` exposes `dispose()`)

### Additional `@hugomrdias/commp-native` APIs

- `calculate(input: Uint8Array | ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>, options?: { signal?: AbortSignal }): Promise<PieceDigest>` - Non-blocking CommP helper that uses `digestAsync` for `Uint8Array`, overlaps reading chunks from async sources with `hasher.writeAsync` (yielded chunks must not be mutated after the next chunk is requested), and awaits any in-flight native task before freeing the hasher on error or abort
- `transformStream(): { transform: TransformStream<Uint8Array, Uint8Array>, result: Promise<PieceDigest> }` - Pass-through `TransformStream` that overlaps downstream I/O with native SHA-2 while awaiting each chunk write before returning from `transform`, resolving `result` on flush and cleaning up on cancel/abort
- `digestAsync(data: Uint8Array): Promise<PieceDigest>` - Non-blocking one-shot digest on the worker pool (uses `rayon` internally)
- `rootAsync(data: Uint8Array): Promise<Uint8Array>` - Non-blocking one-shot 32-byte root
- `hasher.writeAsync(data: Uint8Array): Promise<this>` - Non-blocking streaming write
- `hasher.digestAsync(): Promise<PieceDigest>` - Non-blocking streaming digest
- `hasher.root(): Uint8Array` / `hasher.rootAsync(): Promise<Uint8Array>` - Streaming 32-byte root (sync or async)
- `hasher.free()` / `hasher.dispose()` / `hasher[Symbol.dispose]()` - Idempotent resource cleanup (supports `using`)
- `isNative: boolean` - `true` when the native N-API addon is active, `false` on WASM fallback
- `backend(): string` - Active backend description (e.g. `"ARMv8 SHA2, 4 messages interleaved, 10 threads"` or `"wasm simd128 (fallback)"`)

### Payload Sizes & FRC-0069

- Every payload size from **0 bytes** up to `MAX_PAYLOAD_SIZE` is accepted. Payloads shorter than 127 bytes (including empty ones) are zero-padded to 127 bytes (a 128-byte piece), per [FRC-0069](https://github.com/filecoin-project/FIPs/blob/master/FRCs/frc-0069.md). `MIN_PAYLOAD_SIZE` is `0` and deprecated.
- `MAX_PAYLOAD_SIZE: bigint` is `127n * 2n ** 47n` bytes (~15.9 PiB) — the largest size for which every digest field stays exact as a JS number. `data-segment` allows up to tree height 255, which no real payload approaches.

## Testing

```bash
# Run tests, lint and root checks for every package
pnpm check

# Run all tests
pnpm test

# Run benchmarks
pnpm bench

# Run benchmarks in a browser (chromium, firefox or webkit)
pnpm bench:browser --browser firefox

# Run Rust tests (from rs/commp)
cargo test --lib --tests
```

The test suites include the Lotus-generated vectors from `go-fil-commp-hashhash` (up to 16 MiB by default; see [rs/commp/tests/fixtures](rs/commp/tests/fixtures/README.md) to run larger ones) as well as [FRC-0069](https://github.com/filecoin-project/FIPs/blob/master/FRCs/frc-0069.md) small-payload vectors.

## Releasing

Releases are managed by [release-please](https://github.com/googleapis/release-please) from [Conventional Commits](https://www.conventionalcommits.org/). Each package is versioned independently:

1. Merge commits into `master` using conventional commit messages (`feat:`, `fix:`, `perf:`, ...).
2. release-please opens a release PR per changed package (e.g. `commp-native 0.2.0`, `commp-wasm 0.1.6`) with the version bump and `CHANGELOG.md`.
3. Merging a release PR tags it (e.g. `commp-native-v0.2.0`), creates a GitHub release, builds cross-platform native addons when `commp-native` is released, and publishes the package(s) to npm with trusted publishing.

## How It Works

CommP (Piece Commitment) is a Filecoin-specific hash used to identify data pieces. It involves:

1. **FR32 Padding**: Insert 2 zero bits every 254 bits (127 bytes → 128 bytes)
2. **SHA256 Hashing**: Hash 64-byte chunks with truncation (clear top 2 bits)
3. **Merkle Tree**: Build binary tree, padding with zero commitments

`rs/commp` fuses all three operations in Rust, streaming with O(log n) memory:

- **Native**: uses cached runtime dispatch to hardware SHA-2 (ARMv8 SHA2 4-way interleaved, x86 AVX-512 16-lane with pure 512-bit ZMM transposes, SHA-NI 2-way interleaved) with unrolled register-resident message schedules and reassociated rounds, falling back to NEON / AVX2 / SSE2 multi-lane SIMD; AVX2 FR32 padding on x86_64 (64-bit limb shifts elsewhere), L1-hot fused sub-batching (16 quads) and 8-batch macro-batching over `MaybeUninit` buffers, and `rayon` multi-core subtree reduction on large writes (re-aligning mid-write for macro-batching).
- **WASM**: hashes 8 messages at once with 2×4 interleaved SIMD128 SHA-256 (`rounds4` shared across message and padding blocks to keep the binary at 22.9 KiB), pads FR32 quads directly in `v128` registers with L1-hot fused sub-batching and 8-batch macro-batching, and copies JS chunks through a persistent ~1.1 MiB (72-batch / 9-macro-batch) linear-memory scratch buffer so 1 MiB writes finish in a single transfer with zero per-call allocations.
- **Pure JS**: `@hugomrdias/commp-js` fuses FR32 padding with an unrolled/inlined scalar SHA-256 and pre-allocated stack views for zero-dependency streaming with O(log n) memory.

### Inline Base64 Approach

Following [@webbuf](https://github.com/identellica/webbuf)'s pattern:

1. WASM binary is base64-encoded as a string
2. Decoded and instantiated synchronously at module load
3. No async `init()` needed - just import and use
4. Works everywhere without bundler configuration

## References

- [Filecoin Piece Spec](https://spec.filecoin.io/#section-systems.filecoin_files.piece.data-representation)
- [FRC-0069](https://github.com/filecoin-project/FIPs/blob/master/FRCs/frc-0069.md) - Piece payload padding for small payloads
- [go-fil-commp-hashhash](https://github.com/filecoin-project/go-fil-commp-hashhash) - Go implementation
- [@web3-storage/data-segment](https://github.com/storacha/data-segment) - Original JS implementation
- [webbuf](https://github.com/identellica/webbuf) - Inline base64 WASM pattern
- [rust-hashes issue](https://github.com/RustCrypto/hashes/issues/327) - sha256 backends

## License

MIT
