/**
 * Type definitions for @hugomrdias/commp-native
 */

/** Piece digest result (compatible with @hugomrdias/commp-wasm and @hugomrdias/commp-js) */
export interface PieceDigest {
  /** Multihash code */
  code: 0x1011
  /** Multihash name */
  name: 'fr32-sha2-256-trunc254-padded-binary-tree'
  /** Raw digest bytes (padding + height + root) */
  digest: Uint8Array
  /** Full multihash bytes (code + size + digest) */
  bytes: Uint8Array
  /** Tree height */
  height: number
  /** 32-byte root hash */
  root: Uint8Array
  /** Zero padding applied */
  padding: number
}

/** Streaming hasher interface with synchronous and non-blocking async methods */
export interface StreamingHasher {
  /** Write bytes synchronously into the hasher */
  write(bytes: Uint8Array): this
  /** Write bytes asynchronously on the native worker pool without blocking the event loop */
  writeAsync(bytes: Uint8Array): Promise<this>
  /** Get the total bytes written */
  count(): bigint
  /** Compute the digest synchronously without consuming the hasher */
  digest(): PieceDigest
  /** Compute the digest asynchronously without consuming the hasher */
  digestAsync(): Promise<PieceDigest>
  /** Compute the 32-byte root hash synchronously without consuming the hasher */
  root(): Uint8Array
  /** Compute the 32-byte root hash asynchronously without consuming the hasher */
  rootAsync(): Promise<Uint8Array>
  /** Reset the hasher to initial state */
  reset(): this
  /** Free resources */
  dispose(): void
  /** Free resources (alias for dispose) */
  free(): void
}

/** @internal Raw digest shape returned by the N-API addon */
export interface RawDigest {
  bytes: Uint8Array
  digestOffset: number
  padding: number
  height: number
}

/** @internal Native N-API hasher class */
export interface NativeHasherInstance {
  write(bytes: Uint8Array): void
  writeAsync(bytes: Uint8Array): Promise<void>
  count(): bigint
  digest(): RawDigest
  digestAsync(): Promise<RawDigest>
  root(): Uint8Array
  rootAsync(): Promise<Uint8Array>
  reset(): void
  free(): void
}

/** @internal Native N-API module exports */
export interface NativeBinding {
  NativeHasher: new () => NativeHasherInstance
  backend(): string
  digestSync(data: Uint8Array): RawDigest
  digestAsync(data: Uint8Array): Promise<RawDigest>
  rootSync(data: Uint8Array): Uint8Array
  rootAsync(data: Uint8Array): Promise<Uint8Array>
}
