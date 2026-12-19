# Rust vs Go CommP comparison

Compares this repo's Rust implementation (native and WASM) with
[go-fil-commp-hashhash](https://github.com/filecoin-project/go-fil-commp-hashhash)
for correctness, speed and memory. Each machine gets its own results file, so
you can compare CPUs, instruction sets and SHA extensions.

Most of the cost is SHA-256, so results depend on the CPU far more than on the
code. On CPUs with SHA extensions (x86 SHA-NI, ARMv8 SHA2) both implementations
use hardware SHA. On CPUs without them, each falls back to a different software
implementation. Each variant below either uses a CPU's SHA extension or has it
turned off, so a single machine shows both cases.

## Running

You need Go ≥ 1.25, Rust via [rustup](https://rustup.rs/) (it installs the
pinned 1.100.0 toolchain on first build) and Node ≥ 24. Linux and macOS are
supported; on Windows use WSL.

```bash
pnpm compare --quick
```

`--quick` takes about 2 minutes. Leave it off for the full run: 1 GiB payloads,
Lotus vectors up to 64 MiB, and a 300-payload sweep. The full run takes about
5 minutes with SHA extensions and longer without them. Both runs write
`compare/results/<cpu>-<os>-<arch>.{json,md}` and print the Markdown.

To compare machines, commit each machine's results file, then run:

```bash
node compare/run.js report
```

This writes `compare/results/SUMMARY.md`, with one row per machine. It also
regenerates each machine's `.md` from its JSON.

### On GitHub runners

The [Compare workflow](../.github/workflows/compare.yml) runs by hand (Actions →
Compare → Run workflow) on `ubuntu-latest` (x64), `ubuntu-24.04-arm`,
`macos-latest` (Apple Silicon) and `macos-15-intel`. Nothing is committed. The
run summary shows the cross-machine table plus each runner's full results, and
the JSON is attached as the `compare-results` artifact. Shared runners are
noisy VMs, so treat their numbers as rough.

### Commands and options

`node compare/run.js [command] [options]`. Run `node compare/run.js --help`
for the full list.

| Command         |                                                          |
| --------------- | -------------------------------------------------------- |
| `all` (default) | build, verify, bench, memory                             |
| `info`          | machine info and the SHA-256 backend each variant picked |
| `verify`        | Lotus vectors plus a random sweep, on every variant      |
| `bench`         | throughput and CPU cores used                            |
| `memory`        | peak RSS and heap allocations                            |
| `report`        | cross-machine `SUMMARY.md`                               |

Rerunning one command updates only its section of the machine's results file,
as long as the code under test hasn't changed. Otherwise the file is replaced,
so one file never mixes numbers from different code.
Useful options: `--variants rust,go`, `--sizes 32MiB,4GiB`, `--chunk 1MiB,16MiB`,
`--buf 64MiB`, `--iters 5`, `--vectors-max 1GiB` (vectors go up to 32 GiB; all
of them total 302 GiB), `--label name`.

## Variants

| Variant                                                             | What runs                                                                                            | SHA-256                                                                                                                                              |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rust`                                                              | `rs/commp` native, one thread                                                                        | ARMv8 SHA2 (4 messages interleaved), else AVX-512 (16 lanes), else SHA-NI (2 interleaved), else one message per lane: NEON (8), AVX2 (8) or SSE2 (8) |
| `rust-par`                                                          | same, with the `parallel` feature: large writes hashed on all cores                                  | as `rust`                                                                                                                                            |
| `rust-soft`                                                         | same as `rust`, built with `--cfg sha2_backend="soft"`                                               | SHA extensions off: NEON / AVX-512 / AVX2 / SSE2, one message per lane                                                                               |
| `rust-sha-ni`, `rust-avx512`, `rust-avx2`, `rust-sse2` (amd64 only) | same as `rust`, built with `--cfg commp_backend="avx2"` etc.; skipped when the CPU lacks the feature | that backend                                                                                                                                         |
| `rust-portable` (opt-in)                                            | same as `rust`, built with `--cfg commp_backend="portable"`: the code before the lane backends       | sha2 crate, one message at a time (its own SHA-NI / ARMv8 SHA2 if the CPU has them, else portable)                                                   |
| `rust-native` (opt-in)                                              | same, built with `-C target-cpu=native`                                                              | as `rust`                                                                                                                                            |
| `go`                                                                | go-fil-commp-hashhash `master` (post-v0.5.0 PR #41, `extrudinator` SIMD)                             | `extrudinator` AVX-512 x16 / AVX2 x8 (amd64) or ARMv8 SHA2 x4 (arm64); else sha256-simd / `crypto/sha256`                                            |
| `go-1core`                                                          | same, `GOMAXPROCS=1`                                                                                 | as `go`                                                                                                                                              |
| `go-avx2` (amd64)                                                   | `go`, `GODEBUG=cpu.avx512vl=off` (skipped when default is already AVX2 or CPU lacks AVX2)            | `extrudinator` AVX2 x8                                                                                                                               |
| `go-avx2-1core` (amd64)                                             | same, `GOMAXPROCS=1`                                                                                 | as `go-avx2`                                                                                                                                         |
| `go-generic` (amd64)                                                | `go-stdlib`, `GODEBUG=cpu.avx512vl=off,cpu.avx2=off,cpu.avx=off`                                     | generic                                                                                                                                              |
| `go-nosha` (arm64)                                                  | `go-stdlib`, `GODEBUG=cpu.sha2=off`                                                                  | generic                                                                                                                                              |
| `go-nosha-1core` (arm64)                                            | same, `GOMAXPROCS=1`                                                                                 | as `go-nosha`                                                                                                                                        |
| `go-stdlib` (opt-in)                                                | go-fil-commp-hashhash with sha256-simd swapped for `crypto/sha256`                                   | `extrudinator` when supported, else `crypto/sha256`                                                                                                  |
| `wasm`                                                              | `@hugomrdias/commp-wasm` (the committed inline build) in Node                                        | 8-lane (2×4 interleaved) SIMD128 in WASM, no hardware SHA                                                                                            |

Every variant reports the backend it chose (the `SHA-256 backend` column), so a
results file shows what each run actually used.

The go-fil-commp-hashhash library hashes each tree layer in its own goroutine,
so `go` uses about 2.5 to 3 cores. The `-1core` variants measure it on a single
core, like the Rust implementation. On `amd64` and `arm64`, PR #41's
`extrudinator` runs its own Plan 9 SIMD kernels, dispatched via
`golang.org/x/sys/cpu` (which honors `GODEBUG=cpu.avx512vl=off`, `cpu.avx2=off`,
and `cpu.avx=off`). `sha256-simd` ignores `GODEBUG`, so `go-generic` /
`go-nosha` / `go-stdlib` use a second Go binary built with
`-modfile=go.stdlib.mod`, which points `sha256-simd` at
[go/sha256stdlib](go/sha256stdlib).

## What is measured

- **Correctness**: go-fil-commp-hashhash ships 179 Lotus-generated vectors
  (random, zero and 0xCC payloads, 96 B to 32 GiB). The Go CLI regenerates each
  payload, and every variant must produce the expected commP and padded size.
  A sweep then streams 0 B to 4 MiB payloads through all variants: sizes
  around FR32 and tree boundaries (including `< 65 B`), plus random sizes. All
  variants must agree. Input is fed to the hashers in sizes that cycle from 1 B
  to 1 MiB, so writes land on partial-quad boundaries.
- **Speed**: each CLI hashes a payload of the given size, built by repeating a
  64 MiB (configurable via `--buf`) xorshift32 buffer. When `--chunk` is
  omitted, each size runs with 1 MiB streaming writes, and the largest size
  (≥ 16 MiB) also runs with 16 MiB bulk writes so multi-core Rust isn't
  penalized by per-MiB sync barriers. Data generation and process startup are
  excluded, and a 500 ms time-bounded warm-up runs first. The table shows
  `median ± MAD%` over at least 5 runs. CPU cores is user plus system CPU time
  divided by wall time. Every implementation must also return the same root for
  each `(size, chunk)` pair.
- **Memory**: peak RSS from `getrusage` of each CLI process, streaming 64 KiB
  writes with warmup disabled (`warmupMs = 0`) so `rssBase` is recorded before
  hashing starts. It also reports heap allocations made while hashing: Go's
  `runtime.MemStats` and a counting allocator in Rust. WASM heap allocations
  aren't tracked, and Node's own ~40 MiB dominates its RSS.

## Tips for stable numbers

- Close heavy apps. Plug laptops in, since battery mode throttles.
- On Linux, set the `performance` governor. The results file records it.
- Cloud VMs: note the instance type in `--label`. Shared vCPUs are noisy, so
  run twice.
- Each run records the CPU model, core counts, SHA-related CPU flags
  (`sha_ni`, `avx2`, `avx512f`, `avx512bw`, `avx512vl`, `sha2`, …), whether it
  runs virtualized, and the toolchain versions.
- Each run also records what was measured: the repo commit, and a fingerprint
  of any uncommitted changes to `rs/commp`, `packages/commp-wasm/src` or the
  CLIs. It also records the go-fil-commp-hashhash, sha256-simd and sha2
  versions, the `@hugomrdias/commp-wasm` version, and a hash of its inline WASM. Commit
  before a run you plan to share, so the results point at a real commit.

## Layout

```text
compare/
├── run.js        driver: build, machine info, verify, bench, memory, report
├── wasm.js       CLI around packages/commp-wasm
├── go/           CLI around go-fil-commp-hashhash (+ go.stdlib.mod, sha256stdlib/)
├── rust/         CLI around rs/commp (separate crate, library untouched)
└── results/      one <label>.{json,md} per machine, SUMMARY.md
```

All three CLIs share the same commands (`info`, `hash`, `frames`,
`bench <size> <iters> <buf> <chunk> [warmupMs]`), so you can also run them by
hand after `node compare/run.js build`. For example:

```bash
compare/.build/commp-go gen random 1016 | compare/.build/rust/release/commp-rust hash
```
