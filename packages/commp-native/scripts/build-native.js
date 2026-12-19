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
let rustTarget

if (explicitTarget) {
  const entry = findTarget(explicitTarget)
  if (!entry) {
    console.error(`Unknown target: ${explicitTarget}`)
    process.exit(1)
  }
  triple = entry.triple
  libName = entry.lib
  rustTarget = entry.rustTarget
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
if (rustTarget) {
  cargoArgs.push('--target', rustTarget)
}

const result = spawnSync('cargo', cargoArgs, {
  cwd: crateDir,
  stdio: 'inherit',
})
if (result.status !== 0) {
  process.exit(result.status ?? 1)
}

const builtPath = rustTarget
  ? join(crateDir, 'target', rustTarget, 'release', libName)
  : join(crateDir, 'target', 'release', libName)

if (!existsSync(builtPath)) {
  console.error(`Expected native artifact at ${builtPath}`)
  process.exit(1)
}

mkdirSync(outDir, { recursive: true })
const outPath = join(outDir, `commp-native.${triple}.node`)
copyFileSync(builtPath, outPath)
console.log(`Built native addon: ${outPath}`)
