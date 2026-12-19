// Type tests: resolves the package through its `exports`, like a consumer
import type { PieceDigest, StreamingHasher } from '@hugomrdias/commp-native'
import {
  backend,
  code,
  create,
  digest,
  digestAsync,
  isNative,
  MAX_PAYLOAD_SIZE,
  name,
  root,
  rootAsync,
} from '@hugomrdias/commp-native'

const payload = new Uint8Array(1024)

const hasher: StreamingHasher = create().write(payload)
const writePromise: Promise<StreamingHasher> = hasher.writeAsync(payload)
const result: PieceDigest = digest(payload)
const resultAsync: Promise<PieceDigest> = digestAsync(payload)
const rootOnly: Uint8Array = root(payload)
const rootOnlyAsync: Promise<Uint8Array> = rootAsync(payload)
const multihash: { code: 0x1011; name: typeof name } = { code, name }
const limit: bigint = MAX_PAYLOAD_SIZE
const nativeFlag: boolean = isNative
const backendInfo: string = backend()

export {
  backendInfo,
  hasher,
  limit,
  multihash,
  nativeFlag,
  result,
  resultAsync,
  rootOnly,
  rootOnlyAsync,
  writePromise,
}
