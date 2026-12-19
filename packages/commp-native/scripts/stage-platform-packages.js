#!/usr/bin/env node
/**
 * Stage per-platform npm packages (`@hugomrdias/commp-native-<triple>`) from
 * built `.node` binaries and optionally inject `optionalDependencies` into
 * `packages/commp-native/package.json` right before publishing.
 *
 * Usage:
 *   node scripts/stage-platform-packages.js \
 *     --artifacts-dir <dir> \
 *     --out-dir <dir> \
 *     [--require-all] \
 *     [--inject-optional-deps]
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { TARGETS } from './targets.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const pkgDir = join(__dirname, '..')
const pkgJsonPath = join(pkgDir, 'package.json')

/**
 * @param {string} flag
 * @returns {string | undefined}
 */
function readFlag(flag) {
  const idx = process.argv.indexOf(flag)
  return idx === -1 ? undefined : process.argv[idx + 1]
}

const artifactsDir = resolve(readFlag('--artifacts-dir') ?? pkgDir)
const outDir = resolve(readFlag('--out-dir') ?? join(pkgDir, 'npm'))
const requireAll = process.argv.includes('--require-all')
const injectOptionalDeps = process.argv.includes('--inject-optional-deps')

/**
 * Find `commp-native.<triple>.node` in `dir` or immediate subdirectories
 * (matching `actions/download-artifact` layout).
 *
 * @param {string} dir
 * @param {string} fileName
 * @returns {string | null}
 */
function findArtifact(dir, fileName) {
  const direct = join(dir, fileName)
  if (existsSync(direct)) return direct
  if (!existsSync(dir)) return null
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const nested = join(dir, entry.name, fileName)
    if (existsSync(nested)) return nested
  }
  return null
}

const rootPkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'))
/** @type {Record<string, string>} */
const optionalDependencies = {}
/** @type {string[]} */
const missing = []

mkdirSync(outDir, { recursive: true })

for (const target of TARGETS) {
  const binaryName = `commp-native.${target.triple}.node`
  const srcPath = findArtifact(artifactsDir, binaryName)
  if (!srcPath) {
    missing.push(target.triple)
    continue
  }

  const pkgName = `${rootPkg.name}-${target.triple}`
  const targetDir = join(outDir, target.triple)
  mkdirSync(targetDir, { recursive: true })
  copyFileSync(srcPath, join(targetDir, binaryName))

  /** @type {Record<string, unknown>} */
  const platformPkg = {
    name: pkgName,
    version: rootPkg.version,
    description: `Prebuilt ${target.triple} N-API binary for ${rootPkg.name}`,
    license: rootPkg.license,
    repository: rootPkg.repository,
    os: [target.os],
    cpu: [target.cpu],
    ...(target.libc ? { libc: [target.libc] } : {}),
    main: binaryName,
    files: [binaryName],
  }

  writeFileSync(
    join(targetDir, 'package.json'),
    `${JSON.stringify(platformPkg, null, 2)}\n`
  )
  optionalDependencies[pkgName] = rootPkg.version
  console.log(`Staged ${pkgName}@${rootPkg.version} -> ${targetDir}`)
}

if (requireAll && missing.length > 0) {
  console.error(`Missing native artifacts for: ${missing.join(', ')}`)
  process.exit(1)
}

if (injectOptionalDeps) {
  const nextPkg = { ...rootPkg, optionalDependencies }
  writeFileSync(pkgJsonPath, `${JSON.stringify(nextPkg, null, 2)}\n`)
  console.log(
    `Injected ${Object.keys(optionalDependencies).length} optionalDependencies into ${pkgJsonPath}`
  )
}
