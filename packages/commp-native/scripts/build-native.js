#!/usr/bin/env node
/**
 * Build the native N-API addon using Cargo and copy it to
 * `commp-native.<triple>.node`.
 *
 * Usage:
 *   node scripts/build-native.js [--target <rust-triple>] [--out-dir <dir>]
 */

import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { detectPlatformTriple } from '../src/binding.cjs'
import { findTarget } from './targets.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const pkgDir = join(__dirname, '..')
const crateDir = join(pkgDir, '../../rs/commp-native')

/**
 * @param {string} flag
 * @returns {string | undefined}
 */
function readFlag(flag) {
  const idx = process.argv.indexOf(flag)
  return idx === -1 ? undefined : process.argv[idx + 1]
}

const explicitTarget = readFlag('--target')
const outDir = resolve(readFlag('--out-dir') ?? pkgDir)
const useZigbuild = process.argv.includes('--zigbuild')

let triple
let libName
let cargoTarget
let targetDirName

if (explicitTarget) {
  // Support zigbuild glibc version suffixes such as `x86_64-unknown-linux-gnu.2.17`
  const baseTarget = explicitTarget.split('.')[0]
  const entry = findTarget(baseTarget)
  if (!entry) {
    console.error(`Unknown target: ${explicitTarget}`)
    process.exit(1)
  }
  triple = entry.triple
  libName = entry.lib
  cargoTarget = explicitTarget
  targetDirName = entry.rustTarget
} else {
  triple = detectPlatformTriple()
  if (!triple) {
    console.warn(
      `@hugomrdias/commp-native: unsupported platform ${process.platform}-${process.arch}; skipping native build (WASM fallback will be used).`
    )
    process.exit(0)
  }
  libName =
    process.platform === 'darwin'
      ? 'libcommp_native.dylib'
      : process.platform === 'win32'
        ? 'commp_native.dll'
        : 'libcommp_native.so'
}

const cargoArgs = [useZigbuild ? 'zigbuild' : 'build', '--release']
if (cargoTarget) {
  cargoArgs.push('--target', cargoTarget)
}

const result = spawnSync('cargo', cargoArgs, {
  cwd: crateDir,
  stdio: 'inherit',
})
if (result.error?.code === 'ENOENT' && !explicitTarget) {
  console.warn(
    '@hugomrdias/commp-native: Rust toolchain (`cargo`) not found; skipping native build (WASM fallback will be used).'
  )
  process.exit(0)
}
if (result.status !== 0) {
  process.exit(result.status ?? 1)
}

const builtPath = targetDirName
  ? join(crateDir, 'target', targetDirName, 'release', libName)
  : join(crateDir, 'target', 'release', libName)

if (!existsSync(builtPath)) {
  console.error(`Expected native artifact at ${builtPath}`)
  process.exit(1)
}

mkdirSync(outDir, { recursive: true })
const outPath = join(outDir, `commp-native.${triple}.node`)
copyFileSync(builtPath, outPath)
console.log(`Built native addon: ${outPath}`)
