/**
 * Native N-API addon loader for Node.js and Bun (including `bun build --compile`).
 *
 * Kept as CommonJS (`.cjs`) with static string-literal `require()` calls inside
 * `try/catch` blocks so Bun's `--compile` bundler statically traces and embeds
 * the matching `.node` addon into standalone executables, while missing
 * optional platform packages cleanly fall back to `@hugomrdias/commp-wasm`.
 */

'use strict'

const { readFileSync } = require('node:fs')

/**
 * Detect whether the current Linux host uses musl libc
 *
 * @returns {boolean}
 */
function isMusl() {
  if (process.platform !== 'linux') return false
  try {
    if (typeof process.report?.getReport === 'function') {
      const report = process.report.getReport()
      if (report?.header?.glibcVersionRuntime) {
        return false
      }
    }
  } catch {
    // Fall through to ldd check
  }
  try {
    return readFileSync('/usr/bin/ldd', 'utf8').includes('musl')
  } catch {
    return false
  }
}

/**
 * Map the current Node/Bun platform and architecture to a napi-rs triple suffix
 *
 * @returns {string | null}
 */
function detectPlatformTriple() {
  const { platform, arch } = process
  if (platform === 'darwin') {
    if (arch === 'arm64') return 'darwin-arm64'
    if (arch === 'x64') return 'darwin-x64'
    return null
  }
  if (platform === 'linux') {
    const libc = isMusl() ? 'musl' : 'gnu'
    if (arch === 'x64') return `linux-x64-${libc}`
    if (arch === 'arm64') return `linux-arm64-${libc}`
    return null
  }
  if (platform === 'win32') {
    if (arch === 'x64') return 'win32-x64-msvc'
    if (arch === 'arm64') return 'win32-arm64-msvc'
    return null
  }
  return null
}

/**
 * Log non-missing-module addon load failures when `COMMP_DEBUG=1` is set so
 * `dlopen` issues (e.g. glibc mismatch) can be diagnosed without breaking
 * silent WASM fallback.
 *
 * @param {string} target
 * @param {unknown} err
 */
function reportLoadError(target, err) {
  if (process.env.COMMP_DEBUG !== '1') return
  const code =
    err && typeof err === 'object' && 'code' in err ? err.code : undefined
  if (code === 'MODULE_NOT_FOUND') return
  console.warn(`@hugomrdias/commp-native: failed to load ${target}:`, err)
}

/**
 * Load a native binding using static CJS `require()` literals so `bun build --compile`
 * embeds the `.node` binary for the target platform into standalone executables.
 *
 * @param {string} triple
 */
function requirePlatformBinding(triple) {
  switch (triple) {
    case 'darwin-arm64':
      try {
        return require('../commp-native.darwin-arm64.node')
      } catch (err) {
        reportLoadError('../commp-native.darwin-arm64.node', err)
      }
      try {
        return require('@hugomrdias/commp-native-darwin-arm64')
      } catch (err) {
        reportLoadError('@hugomrdias/commp-native-darwin-arm64', err)
        return null
      }
    case 'darwin-x64':
      try {
        return require('../commp-native.darwin-x64.node')
      } catch (err) {
        reportLoadError('../commp-native.darwin-x64.node', err)
      }
      try {
        return require('@hugomrdias/commp-native-darwin-x64')
      } catch (err) {
        reportLoadError('@hugomrdias/commp-native-darwin-x64', err)
        return null
      }
    case 'linux-x64-gnu':
      try {
        return require('../commp-native.linux-x64-gnu.node')
      } catch (err) {
        reportLoadError('../commp-native.linux-x64-gnu.node', err)
      }
      try {
        return require('@hugomrdias/commp-native-linux-x64-gnu')
      } catch (err) {
        reportLoadError('@hugomrdias/commp-native-linux-x64-gnu', err)
        return null
      }
    case 'linux-arm64-gnu':
      try {
        return require('../commp-native.linux-arm64-gnu.node')
      } catch (err) {
        reportLoadError('../commp-native.linux-arm64-gnu.node', err)
      }
      try {
        return require('@hugomrdias/commp-native-linux-arm64-gnu')
      } catch (err) {
        reportLoadError('@hugomrdias/commp-native-linux-arm64-gnu', err)
        return null
      }
    case 'linux-x64-musl':
      try {
        return require('../commp-native.linux-x64-musl.node')
      } catch (err) {
        reportLoadError('../commp-native.linux-x64-musl.node', err)
      }
      try {
        return require('@hugomrdias/commp-native-linux-x64-musl')
      } catch (err) {
        reportLoadError('@hugomrdias/commp-native-linux-x64-musl', err)
        return null
      }
    case 'linux-arm64-musl':
      try {
        return require('../commp-native.linux-arm64-musl.node')
      } catch (err) {
        reportLoadError('../commp-native.linux-arm64-musl.node', err)
      }
      try {
        return require('@hugomrdias/commp-native-linux-arm64-musl')
      } catch (err) {
        reportLoadError('@hugomrdias/commp-native-linux-arm64-musl', err)
        return null
      }
    case 'win32-x64-msvc':
      try {
        return require('../commp-native.win32-x64-msvc.node')
      } catch (err) {
        reportLoadError('../commp-native.win32-x64-msvc.node', err)
      }
      try {
        return require('@hugomrdias/commp-native-win32-x64-msvc')
      } catch (err) {
        reportLoadError('@hugomrdias/commp-native-win32-x64-msvc', err)
        return null
      }
    case 'win32-arm64-msvc':
      try {
        return require('../commp-native.win32-arm64-msvc.node')
      } catch (err) {
        reportLoadError('../commp-native.win32-arm64-msvc.node', err)
      }
      try {
        return require('@hugomrdias/commp-native-win32-arm64-msvc')
      } catch (err) {
        reportLoadError('@hugomrdias/commp-native-win32-arm64-msvc', err)
        return null
      }
    default:
      return null
  }
}

/**
 * Attempt to load the native N-API addon for this platform.
 * Returns `null` when unavailable or disabled via `COMMP_DISABLE_NATIVE=1`.
 */
function loadNativeBinding() {
  if (process.env.COMMP_DISABLE_NATIVE === '1') {
    return null
  }
  const triple = detectPlatformTriple()
  if (!triple) {
    return null
  }
  return requirePlatformBinding(triple)
}

module.exports = {
  detectPlatformTriple,
  loadNativeBinding,
}
