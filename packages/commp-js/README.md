# @hugomrdias/commp-js

Fast CommP (Filecoin Piece Commitment) in pure JavaScript, with no dependencies and no WebAssembly, streaming with O(log n) memory. Works in Node.js, browsers, Deno, Bun and Cloudflare Workers.

For faster implementations, use [`@hugomrdias/commp-native`](../commp-native) (Node.js/Bun with automatic WASM fallback) or [`@hugomrdias/commp-wasm`](../commp-wasm) (WASM-only for browsers, Node.js, Deno, Bun, and Cloudflare Workers).

## Install

```bash
npm install @hugomrdias/commp-js
```

## Usage

```javascript
import { create } from '@hugomrdias/commp-js'

const hasher = create()
hasher.write(chunk1)
hasher.write(chunk2)
const result = hasher.digest()
console.log(result.root) // 32-byte root hash
console.log(result.height) // tree height
console.log(result.padding) // zero-padding added
```

See the [repository README](https://github.com/hugomrdias/commp#readme) for the full API and benchmarks.

## License

MIT
