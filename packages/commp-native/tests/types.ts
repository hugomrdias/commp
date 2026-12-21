// Type tests: resolves the package through its `exports`, like a consumer
import type {
  CalculateOptions,
  CommPInput,
  CommPTransformStream,
  PieceDigest,
  StreamingHasher,
} from '@hugomrdias/commp-native'
import {
  backend,
  calculate,
  code,
  create,
  digest,
  digestAsync,
  isNative,
  MAX_PAYLOAD_SIZE,
  name,
  root,
  rootAsync,
  transformStream,
} from '@hugomrdias/commp-native'
import {
  calculate as calculateWasm,
  transformStream as transformStreamWasm,
} from '@hugomrdias/commp-native/wasm'

const payload = new Uint8Array(1024)

const hasher: StreamingHasher = create().write(payload)
const writePromise: Promise<StreamingHasher> = hasher.writeAsync(payload)
const disposableHasher: Disposable = hasher
const result: PieceDigest = digest(payload)
const multihashDigest: {
  code: 0x1011
  size: number
  digest: Uint8Array
  bytes: Uint8Array
} = result
const resultAsync: Promise<PieceDigest> = digestAsync(payload)
const rootOnly: Uint8Array = root(payload)
const rootOnlyAsync: Promise<Uint8Array> = rootAsync(payload)
const multihash: { code: 0x1011; name: typeof name } = { code, name }
const limit: bigint = MAX_PAYLOAD_SIZE
const nativeFlag: boolean = isNative
const backendInfo: string = backend()

const ac = new AbortController()
const calcOptions: CalculateOptions = { signal: ac.signal }
const inputBytes: CommPInput = payload
const calcFromBytes: Promise<PieceDigest> = calculate(inputBytes, calcOptions)
const calcFromStream: Promise<PieceDigest> = calculate(
  new ReadableStream<Uint8Array>()
)
const asyncChunks: AsyncIterable<Uint8Array> = {
  [Symbol.asyncIterator]() {
    let done = false
    return {
      next() {
        if (done) {
          return Promise.resolve({ done: true, value: undefined })
        }
        done = true
        return Promise.resolve({ done: false, value: payload })
      },
    }
  },
}
const calcFromIterable: Promise<PieceDigest> = calculate(asyncChunks)
const calcWasm: Promise<PieceDigest> = calculateWasm(payload, calcOptions)
const ts: CommPTransformStream = transformStream()
const tsTransform: TransformStream<Uint8Array, Uint8Array> = ts.transform
const tsResult: Promise<PieceDigest> = ts.result
const tsWasm: CommPTransformStream = transformStreamWasm()

export {
  backendInfo,
  calcFromBytes,
  calcFromIterable,
  calcFromStream,
  calcWasm,
  disposableHasher,
  hasher,
  limit,
  multihash,
  multihashDigest,
  nativeFlag,
  result,
  resultAsync,
  rootOnly,
  rootOnlyAsync,
  tsResult,
  tsTransform,
  tsWasm,
  writePromise,
}
