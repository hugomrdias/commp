# Changelog

## [0.2.0](https://github.com/hugomrdias/commp/compare/commp-wasm-v0.1.7...commp-wasm-v0.2.0) (2026-12-21)


### Features

* **commp-native:** add async stream helpers, idempotent dispose, and PieceDigest.size ([#65](https://github.com/hugomrdias/commp/issues/65)) ([1cdad33](https://github.com/hugomrdias/commp/commit/1cdad33fef7824e02924647684163d267ade61be))

## [0.1.7](https://github.com/hugomrdias/commp/compare/commp-wasm-v0.1.6...commp-wasm-v0.1.7) (2026-12-20)


### Performance Improvements

* **commp-wasm:** align scratch buffer capacity to 72 batches (9 macro-batches) ([4b10f37](https://github.com/hugomrdias/commp/commit/4b10f37737ad43065c5bd01e36b1c004b395573c))
* optimize Rust SIMD pipeline, WASM scratch path, and pure JS hashing ([7dfd70f](https://github.com/hugomrdias/commp/commit/7dfd70f3aa5dab68185bf491eb0dea15dca44b7c))

## [0.1.6](https://github.com/hugomrdias/commp/compare/commp-wasm-v0.1.5...commp-wasm-v0.1.6) (2026-12-19)


### Bug Fixes

* **ci:** refresh inline WASM after cargo fmt and use cargo-zigbuild for musl ([815adba](https://github.com/hugomrdias/commp/commit/815adbafde7456cc6445e3cb9b012bbeb6cac546))


### Performance Improvements

* **commp-wasm:** add 8-lane SIMD128 SHA-256, v128 FR32, and persistent scratch buffer ([1e3bdd3](https://github.com/hugomrdias/commp/commit/1e3bdd3a4e063667ecf573d61020b1fd3dbdb116))
* **commp-wasm:** shrink WASM to 20.9 KiB and reach ~251 MiB/s via unified rounds4 ([97312b9](https://github.com/hugomrdias/commp/commit/97312b9087a6b4e49e36e2e33639af6bbc24f557))

## [0.1.5](https://github.com/hugomrdias/commp/compare/commp-wasm-v0.1.4...commp-wasm-v0.1.5) (2026-11-19)


### Bug Fixes

* deprecate MIN_PAYLOAD_SIZE and test FRC-0069 vectors ([#48](https://github.com/hugomrdias/commp/issues/48)) ([9842736](https://github.com/hugomrdias/commp/commit/9842736365ce2d82e1e0e2e68dd3a8e20d25d91a))


### Performance Improvements

* **commp-wasm:** FR32-pad with 64-bit limb shifts ([#43](https://github.com/hugomrdias/commp/issues/43)) ([7a04473](https://github.com/hugomrdias/commp/commit/7a044732c6db69e066afe681f3d778afbae66382))

## [0.1.4](https://github.com/hugomrdias/commp/compare/commp-wasm-v0.1.3...commp-wasm-v0.1.4) (2026-10-16)


### Bug Fixes

* **commp-wasm:** load precompiled WASM in Cloudflare Workers ([#39](https://github.com/hugomrdias/commp/issues/39)) ([d400cdd](https://github.com/hugomrdias/commp/commit/d400cddc90a90a04944c687a00327bf28e5e0f0c)), closes [#38](https://github.com/hugomrdias/commp/issues/38)

## [0.1.3](https://github.com/hugomrdias/commp/compare/commp-wasm-v0.1.2...commp-wasm-v0.1.3) (2026-10-15)


### Bug Fixes

* **commp-wasm:** keep imports working when WASM compilation is blocked ([#36](https://github.com/hugomrdias/commp/issues/36)) ([0835bab](https://github.com/hugomrdias/commp/commit/0835bab5ca563ea041565d7880e117b39da5f11e))

## [0.1.2](https://github.com/hugomrdias/commp/compare/commp-wasm-v0.1.1...commp-wasm-v0.1.2) (2026-10-01)


### Bug Fixes

* publish type declarations generated from JSDoc ([#32](https://github.com/hugomrdias/commp/issues/32)) ([4b7654e](https://github.com/hugomrdias/commp/commit/4b7654e9f793477f2b237f826bfdbdb937d56d98))

## [0.1.1](https://github.com/hugomrdias/commp/compare/commp-wasm-v0.1.0...commp-wasm-v0.1.1) (2026-09-30)


### Bug Fixes

* **commp-wasm:** regenerate inline wasm ([85f0e1d](https://github.com/hugomrdias/commp/commit/85f0e1d16d2488b214f5e509703b7c87160e405a))

## 0.1.0 (2026-09-30)


### Chores

* convert to pnpm/turbo monorepo with release-please ([572415f](https://github.com/hugomrdias/commp/commit/572415f90b7fca6f6e06b2f893c4bbfe24b5c28b))
* rename packages to @hugomrdias/commp-js and @hugomrdias/commp-wasm ([e7b6fc2](https://github.com/hugomrdias/commp/commit/e7b6fc230e1c91b6692a4a5dd96d3e7f96daee3c))
* **rs:** rename crate commp-wasm to commp ([2ab9377](https://github.com/hugomrdias/commp/commit/2ab9377e8a2cac1903f196cafaf41d4f19b5d333))
