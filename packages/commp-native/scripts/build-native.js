#!/usr/bin/env node
/**
 * Build the native N-API addon for the current host platform using Cargo and
 * copy it to `commp-native.<triple>.node` next to `package.json`.
 */

import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { detectPlatformTriple } from '../src/binding.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const pkgDir = join(__dirname, '..')
const crateDir = join(pkgDir, '../../rs/commp-native')

const triple = detectPlatformTriple()
if (!triple) {
  console.warn(
    `@hugomrdias/commp-native: unsupported platform ${process.platform}-${process.arch}; skipping native build (WASM fallback will be used).`
  )
  process.exit(0)
}

const result = spawnSync('cargo', ['build', '--release'], {
  cwd: crateDir,
  stdio: 'inherit',
})
if (result.status !== 0) {
  process.exit(result.status ?? 1)
}

const libName =
  process.platform === 'darwin'
    ? 'libcommp_native.dylib'
    : process.platform === 'win32'
      ? 'commp_native.dll'
      : 'libcommp_native.so'

const builtPath = join(crateDir, 'target/release', libName)
if (!existsSync(builtPath)) {
  console.error(`Expected native artifact at ${builtPath}`)
  process.exit(1)
}

const outPath = join(pkgDir, `commp-native.${triple}.node`)
copyFileSync(builtPath, outPath)
console.log(`Built native addon: ${outPath}`)
