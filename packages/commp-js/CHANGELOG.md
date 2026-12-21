# Changelog

## [0.2.0](https://github.com/hugomrdias/commp/compare/commp-js-v0.1.4...commp-js-v0.2.0) (2026-12-21)


### Features

* **commp-native:** add async stream helpers, idempotent dispose, and PieceDigest.size ([#65](https://github.com/hugomrdias/commp/issues/65)) ([1cdad33](https://github.com/hugomrdias/commp/commit/1cdad33fef7824e02924647684163d267ade61be))

## [0.1.4](https://github.com/hugomrdias/commp/compare/commp-js-v0.1.3...commp-js-v0.1.4) (2026-12-20)


### Performance Improvements

* optimize Rust SIMD pipeline, WASM scratch path, and pure JS hashing ([7dfd70f](https://github.com/hugomrdias/commp/commit/7dfd70f3aa5dab68185bf491eb0dea15dca44b7c))

## [0.1.3](https://github.com/hugomrdias/commp/compare/commp-js-v0.1.2...commp-js-v0.1.3) (2026-11-19)


### Bug Fixes

* deprecate MIN_PAYLOAD_SIZE and test FRC-0069 vectors ([#48](https://github.com/hugomrdias/commp/issues/48)) ([9842736](https://github.com/hugomrdias/commp/commit/9842736365ce2d82e1e0e2e68dd3a8e20d25d91a))

## [0.1.2](https://github.com/hugomrdias/commp/compare/commp-js-v0.1.1...commp-js-v0.1.2) (2026-10-16)


### Bug Fixes

* **commp-js:** hash with pure JS SHA-256 so it works in Cloudflare Workers ([#41](https://github.com/hugomrdias/commp/issues/41)) ([4f54033](https://github.com/hugomrdias/commp/commit/4f54033c047264530a4b02c0d026215d63d0cdcd))

## [0.1.1](https://github.com/hugomrdias/commp/compare/commp-js-v0.1.0...commp-js-v0.1.1) (2026-10-01)


### Bug Fixes

* publish type declarations generated from JSDoc ([#32](https://github.com/hugomrdias/commp/issues/32)) ([4b7654e](https://github.com/hugomrdias/commp/commit/4b7654e9f793477f2b237f826bfdbdb937d56d98))

## 0.1.0 (2026-09-30)


### Chores

* convert to pnpm/turbo monorepo with release-please ([572415f](https://github.com/hugomrdias/commp/commit/572415f90b7fca6f6e06b2f893c4bbfe24b5c28b))
* rename packages to @hugomrdias/commp-js and @hugomrdias/commp-wasm ([e7b6fc2](https://github.com/hugomrdias/commp/commit/e7b6fc230e1c91b6692a4a5dd96d3e7f96daee3c))
