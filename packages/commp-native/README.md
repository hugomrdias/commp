# @hugomrdias/commp-native

Native Rust N-API CommP (Filecoin Piece Commitment) built from the shared `rs/commp` core crate, with hardware SHA-2 (ARMv8 SHA2 / x86 AVX-512 / SHA-NI / AVX2 / SSE2 / NEON), `rayon` parallel subtree reduction, non-blocking async APIs, and automatic fallback to `@hugomrdias/commp-wasm` in browsers, Cloudflare Workers, or unsupported platforms.

## Install

```bash
npm install @hugomrdias/commp-native
```

Prebuilt `.node` binaries are installed automatically via optional platform packages for `darwin-arm64`, `darwin-x64`, `linux-x64-gnu` (glibc ≥ 2.17), `linux-arm64-gnu` (glibc ≥ 2.17), `linux-x64-musl`, `linux-arm64-musl`, and `win32-x64-msvc`.

## Usage

```javascript
import {
  backend,
  calculate,
  create,
  digest,
  digestAsync,
  isNative,
  root,
  rootAsync,
  transformStream,
} from '@hugomrdias/commp-native'

// Non-blocking one-shot (runs off the JS event loop with rayon parallelism)
const result = await digestAsync(data)
const rootHash = await rootAsync(data)

// Async stream/buffer helper with read/hash overlap and AbortSignal support
const fromStream = await calculate(readableStream, { signal })

// Pass-through TransformStream (overlaps downstream I/O with native SHA-2)
const { transform, result: piecePromise } = transformStream()
const upload = fetch(url, {
  method: 'PUT',
  body: readableStream.pipeThrough(transform),
  duplex: 'half',
})
const [response, piece] = await Promise.all([upload, piecePromise])

// Synchronous one-shot (zero-copy borrow of Uint8Array / Buffer)
const syncResult = digest(data)
const syncRoot = root(data)

// Streaming (sync or async; free/dispose are idempotent and support `using`)
using hasher = create()
for await (const chunk of stream) {
  await hasher.writeAsync(chunk)
}
const piece = await hasher.digestAsync()
```

For maximum multi-core throughput when streaming, prefer larger write chunks (e.g. 16 MiB) so `rayon` macro-batching saturates all available CPU cores.

When using `calculate()` with an async source (`ReadableStream` or `AsyncIterable`), yielded `Uint8Array` chunks must not be mutated or reused after the next chunk is requested, because reading the next chunk overlaps with in-place native hashing. For buffer-reusing producers, use `transformStream()` or await `hasher.writeAsync(chunk)` directly.

## Fallback Behavior

- **Browsers / Cloudflare Workers / Edge**: `exports` resolves directly to the `@hugomrdias/commp-wasm` fallback with zero Node built-ins (also importable via `@hugomrdias/commp-native/wasm`).
- **Node.js / Bun**: loads the platform `.node` addon (using static CJS `require()` literals so `bun build --compile` embeds it into standalone executables) and falls back seamlessly to `@hugomrdias/commp-wasm` if no native binary is present for the current platform/libc, or when `COMMP_DISABLE_NATIVE=1`. Set `COMMP_DEBUG=1` to log non-missing-module addon load errors.

See the [repository README](https://github.com/hugomrdias/commp#readme) for the full API and benchmarks.

## License

MIT
