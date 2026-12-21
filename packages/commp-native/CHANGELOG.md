# Changelog

## [0.3.0](https://github.com/hugomrdias/commp/compare/commp-native-v0.2.1...commp-native-v0.3.0) (2026-12-21)


### Features

* **commp-native:** add async stream helpers, idempotent dispose, and PieceDigest.size ([#65](https://github.com/hugomrdias/commp/issues/65)) ([1cdad33](https://github.com/hugomrdias/commp/commit/1cdad33fef7824e02924647684163d267ade61be))

## [0.2.1](https://github.com/hugomrdias/commp/compare/commp-native-v0.2.0...commp-native-v0.2.1) (2026-12-20)


### Performance Improvements

* **commp-native:** include Rust SIMD pipeline and parallel macro-batching optimizations ([#62](https://github.com/hugomrdias/commp/issues/62)) ([e888486](https://github.com/hugomrdias/commp/commit/e888486a2a4339a843fdc0b0530547fc1a163b79))

## [0.2.0](https://github.com/hugomrdias/commp/compare/commp-native-v0.1.0...commp-native-v0.2.0) (2026-12-19)


### Features

* **commp-native:** add native N-API package with rayon parallelism and WASM fallback ([0157fb5](https://github.com/hugomrdias/commp/commit/0157fb506d87f401bcd128e18db6730f28529b22))


### Bug Fixes

* **ci:** install zig via setup-zig, target glibc 2.17, and address review feedback ([3be013d](https://github.com/hugomrdias/commp/commit/3be013d657f7c4772d952acf9326df13b8b73a26))
* **ci:** refresh inline WASM after cargo fmt and use cargo-zigbuild for musl ([815adba](https://github.com/hugomrdias/commp/commit/815adbafde7456cc6445e3cb9b012bbeb6cac546))
* **commp-native:** use static CJS require literals so bun build --compile embeds .node addons ([275d750](https://github.com/hugomrdias/commp/commit/275d7509b3c1cbd8318bdd91f6d57b5222398a03))
