/**
 * Native N-API addon loader for Node.js and Bun.
 *
 * Resolves a local `commp-native.<triple>.node` binary first, then an installed
 * `@hugomrdias/commp-native-<triple>` optional package, returning `null` if no
 * native binary is available so callers can fall back to `@hugomrdias/commp-wasm`.
 */

import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const pkgDir = join(__dirname, '..')
const require = createRequire(import.meta.url)

/**
 * Detect whether the current Linux host uses musl libc
 *
 * @returns {boolean}
 */
function isMusl() {
  if (process.platform !== 'linux') return false
  try {
    if (typeof process.report?.getReport === 'function') {
      const report =
        /** @type {{ header?: { glibcVersionRuntime?: string } }} */ (
          process.report.getReport()
        )
      if (report.header?.glibcVersionRuntime) {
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
export function detectPlatformTriple() {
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
 * Attempt to load the native N-API addon for this platform.
 * Returns `null` when unavailable or disabled via `COMMP_DISABLE_NATIVE=1`.
 *
 * @returns {import('./types.js').NativeBinding | null}
 */
export function loadNativeBinding() {
  if (process.env.COMMP_DISABLE_NATIVE === '1') {
    return null
  }
  const triple = detectPlatformTriple()
  if (!triple) {
    return null
  }

  const localPath = join(pkgDir, `commp-native.${triple}.node`)
  if (existsSync(localPath)) {
    try {
      return /** @type {import('./types.js').NativeBinding} */ (
        require(localPath)
      )
    } catch {
      return null
    }
  }

  try {
    return /** @type {import('./types.js').NativeBinding} */ (
      require(`@hugomrdias/commp-native-${triple}`)
    )
  } catch {
    return null
  }
}
