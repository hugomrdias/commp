/**
 * Supported native N-API release targets (single source of truth for
 * build-native.js and stage-platform-packages.js).
 */

/**
 * @typedef {{
 *   rustTarget: string
 *   triple: string
 *   os: string
 *   cpu: string
 *   libc?: string
 *   lib: string
 * }} NativeTarget
 */

/** @type {readonly NativeTarget[]} */
export const TARGETS = [
  {
    rustTarget: 'aarch64-apple-darwin',
    triple: 'darwin-arm64',
    os: 'darwin',
    cpu: 'arm64',
    lib: 'libcommp_native.dylib',
  },
  {
    rustTarget: 'x86_64-apple-darwin',
    triple: 'darwin-x64',
    os: 'darwin',
    cpu: 'x64',
    lib: 'libcommp_native.dylib',
  },
  {
    rustTarget: 'x86_64-unknown-linux-gnu',
    triple: 'linux-x64-gnu',
    os: 'linux',
    cpu: 'x64',
    libc: 'glibc',
    lib: 'libcommp_native.so',
  },
  {
    rustTarget: 'aarch64-unknown-linux-gnu',
    triple: 'linux-arm64-gnu',
    os: 'linux',
    cpu: 'arm64',
    libc: 'glibc',
    lib: 'libcommp_native.so',
  },
  {
    rustTarget: 'x86_64-unknown-linux-musl',
    triple: 'linux-x64-musl',
    os: 'linux',
    cpu: 'x64',
    libc: 'musl',
    lib: 'libcommp_native.so',
  },
  {
    rustTarget: 'aarch64-unknown-linux-musl',
    triple: 'linux-arm64-musl',
    os: 'linux',
    cpu: 'arm64',
    libc: 'musl',
    lib: 'libcommp_native.so',
  },
  {
    rustTarget: 'x86_64-pc-windows-msvc',
    triple: 'win32-x64-msvc',
    os: 'win32',
    cpu: 'x64',
    lib: 'commp_native.dll',
  },
]

/**
 * Look up a target by Rust target triple or npm platform suffix
 *
 * @param {string} id
 * @returns {NativeTarget | undefined}
 */
export function findTarget(id) {
  return TARGETS.find((t) => t.rustTarget === id || t.triple === id)
}
