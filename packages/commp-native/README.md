# @hugomrdias/commp-native

Native Rust N-API CommP (Filecoin Piece Commitment) built from the shared `rs/commp` core crate, with hardware SHA-2 (ARMv8 SHA2 / x86 SHA-NI / AVX-512 / AVX2), `rayon` parallel subtree reduction, non-blocking async APIs, and automatic fallback to `@hugomrdias/commp-wasm` in browsers, Cloudflare Workers, or unsupported platforms.

## Usage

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
const result = await digestAsync(data)
const rootHash = await rootAsync(data)

// Synchronous one-shot (zero-copy borrow of Uint8Array / Buffer)
const syncResult = digest(data)
const syncRoot = root(data)

// Streaming (sync or async)
const hasher = create()
for await (const chunk of stream) {
  await hasher.writeAsync(chunk)
}
const piece = await hasher.digestAsync()
hasher.free()
```

## Fallback Behavior

- **Browsers / Cloudflare Workers / Edge**: `exports` resolves directly to the `@hugomrdias/commp-wasm` fallback with zero Node built-ins.
- **Node.js / Bun**: loads the platform `.node` addon and falls back seamlessly to `@hugomrdias/commp-wasm` if no native binary is present for the current platform/libc (or when `COMMP_DISABLE_NATIVE=1`).

## License

MIT
