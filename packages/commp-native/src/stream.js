/**
 * Async stream helpers shared by the native and WASM fallback entry points.
 *
 * Contains no Node.js built-in imports so bundlers and edge runtimes
 * (browsers, Cloudflare Workers, Deno, Bun) can use it directly.
 */

/**
 * @typedef {import('./types.js').PieceDigest} PieceDigest
 * @typedef {import('./types.js').StreamingHasher} StreamingHasher
 * @typedef {import('./types.js').CommPInput} CommPInput
 * @typedef {import('./types.js').CalculateOptions} CalculateOptions
 * @typedef {import('./types.js').CommPTransformStream} CommPTransformStream
 */

const ignore = () => undefined

/**
 * Attach a no-op rejection handler so an in-flight promise that rejects while
 * another operation (like reading the next chunk) is awaited never triggers an
 * unhandled rejection event, while still rejecting when directly awaited.
 *
 * @template T
 * @param {Promise<T>} promise
 * @returns {Promise<T>}
 */
function suppressUnhandled(promise) {
  promise.catch(ignore)
  return promise
}

/**
 * Await a promise while racing against an optional `AbortSignal`.
 *
 * @template T
 * @param {Promise<T>} promise
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<T>}
 */
function awaitWithSignal(promise, signal) {
  if (!signal) {
    return promise
  }
  if (signal.aborted) {
    suppressUnhandled(promise)
    return Promise.reject(signal.reason)
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      suppressUnhandled(promise)
      reject(signal.reason)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      }
    )
  })
}

/**
 * Check whether `input` is a Web `ReadableStream`
 *
 * @param {unknown} input
 * @returns {input is ReadableStream<Uint8Array>}
 */
function isReadableStream(input) {
  return (
    typeof input === 'object' &&
    input !== null &&
    'getReader' in input &&
    typeof input.getReader === 'function'
  )
}

/**
 * Check whether `input` is an `AsyncIterable`
 *
 * @param {unknown} input
 * @returns {input is AsyncIterable<Uint8Array>}
 */
function isAsyncIterable(input) {
  return (
    typeof input === 'object' &&
    input !== null &&
    Symbol.asyncIterator in input &&
    typeof input[Symbol.asyncIterator] === 'function'
  )
}

/**
 * Validate that a stream chunk is a `Uint8Array`
 *
 * @param {unknown} chunk
 * @returns {Uint8Array}
 */
function assertUint8Array(chunk) {
  if (!(chunk instanceof Uint8Array)) {
    throw new TypeError('Expected Uint8Array chunk')
  }
  return chunk
}

/**
 * Compute CommP digest from a `Uint8Array`, `ReadableStream<Uint8Array>`, or
 * `AsyncIterable<Uint8Array>`.
 *
 * Overlaps reading the next chunk from async sources with `hasher.writeAsync`
 * and always awaits any in-flight native task before freeing the hasher.
 * Because the next chunk is requested while the previous chunk may still be
 * read in place on the native worker pool, async sources must not mutate or
 * reuse a yielded `Uint8Array` after the next chunk is requested (for
 * buffer-reusing producers, use `transformStream()` or await
 * `hasher.writeAsync(chunk)` directly).
 *
 * @param {() => StreamingHasher} create
 * @param {(payload: Uint8Array) => Promise<PieceDigest>} digestAsync
 * @param {CommPInput} input
 * @param {CalculateOptions} [options]
 * @returns {Promise<PieceDigest>}
 */
export async function calculateWith(create, digestAsync, input, options) {
  const signal = options?.signal
  signal?.throwIfAborted()

  if (input instanceof Uint8Array) {
    const digest = await digestAsync(input)
    signal?.throwIfAborted()
    return digest
  }

  /** @type {ReadableStreamDefaultReader<Uint8Array> | undefined} */
  let reader
  /** @type {AsyncIterator<Uint8Array> | undefined} */
  let iterator
  /** @type {() => Promise<IteratorResult<Uint8Array, unknown> | ReadableStreamReadResult<Uint8Array>>} */
  let readNext

  if (isReadableStream(input)) {
    const r = input.getReader()
    reader = r
    readNext = () => r.read()
  } else if (isAsyncIterable(input)) {
    const it = input[Symbol.asyncIterator]()
    iterator = it
    readNext = () => it.next()
  } else {
    throw new TypeError(
      'Expected Uint8Array, ReadableStream<Uint8Array>, or AsyncIterable<Uint8Array>'
    )
  }

  const hasher = create()
  /** @type {Promise<unknown> | undefined} */
  let pendingOp
  let done = false
  let readPending = false
  let sourceErrored = false
  /** @type {unknown} */
  let exitError

  try {
    let nextRead = readNext()
    readPending = true

    while (true) {
      /** @type {IteratorResult<Uint8Array, unknown> | ReadableStreamReadResult<Uint8Array>} */
      let chunkResult
      try {
        chunkResult = await awaitWithSignal(nextRead, signal)
        readPending = false
      } catch (err) {
        // Distinguish a source read failure from an AbortSignal abort
        if (!signal?.aborted || err !== signal.reason) {
          sourceErrored = true
          readPending = false
        }
        throw err
      }

      if (chunkResult.done) {
        done = true
        break
      }

      const chunk = assertUint8Array(chunkResult.value)
      signal?.throwIfAborted()

      if (pendingOp !== undefined) {
        await pendingOp
        pendingOp = undefined
      }
      signal?.throwIfAborted()

      if (chunk.byteLength > 0) {
        pendingOp = suppressUnhandled(hasher.writeAsync(chunk))
      }

      nextRead = readNext()
      readPending = true
    }

    if (pendingOp !== undefined) {
      await pendingOp
      pendingOp = undefined
    }
    signal?.throwIfAborted()

    const digestPromise = suppressUnhandled(hasher.digestAsync())
    pendingOp = digestPromise
    const result = await digestPromise
    pendingOp = undefined
    signal?.throwIfAborted()
    return result
  } catch (err) {
    exitError = err
    throw err
  } finally {
    try {
      if (pendingOp !== undefined) {
        await pendingOp.catch(ignore)
      }
    } finally {
      hasher.free()
    }

    if (reader) {
      try {
        if (!done && !sourceErrored) {
          await reader.cancel(exitError).catch(ignore)
        }
      } finally {
        reader.releaseLock()
      }
    } else if (
      iterator &&
      !done &&
      !sourceErrored &&
      typeof iterator.return === 'function'
    ) {
      if (readPending) {
        // An async generator blocked inside `next()` queues `return()` behind it;
        // trigger cleanup without awaiting so aborting a stalled source never hangs.
        try {
          Promise.resolve(iterator.return()).catch(ignore)
        } catch {
          // Ignore synchronous cleanup errors while unwinding
        }
      } else {
        try {
          await iterator.return()
        } catch {
          // Ignore cleanup errors while unwinding
        }
      }
    }
  }
}

/**
 * Create a pass-through `TransformStream<Uint8Array, Uint8Array>` that hashes
 * chunks as they pass through and exposes the final `PieceDigest` via `result`.
 *
 * Starts `hasher.writeAsync(chunk)` and enqueues `chunk` downstream so
 * downstream I/O overlaps with native SHA-2, while awaiting the write before
 * returning from `transform` so buffer-reusing producers cannot race with
 * native reads.
 *
 * @param {() => StreamingHasher} create
 * @returns {CommPTransformStream}
 */
export function transformStreamWith(create) {
  const hasher = create()

  /** @type {PromiseWithResolvers<PieceDigest>} */
  const {
    promise: result,
    resolve: resolvePromise,
    reject: rejectPromise,
  } = Promise.withResolvers()
  // Callers may only consume the stream and ignore `result`
  suppressUnhandled(result)

  let settled = false
  let cancelled = false
  /** @type {Promise<unknown> | undefined} */
  let inFlight
  /** @type {Promise<void> | undefined} */
  let cleanupPromise

  /** @param {PieceDigest} digest */
  function resolveResult(digest) {
    if (!settled) {
      settled = true
      resolvePromise(digest)
    }
  }

  /** @param {unknown} err */
  function rejectResult(err) {
    if (!settled) {
      settled = true
      rejectPromise(err)
    }
  }

  function cleanup() {
    if (cleanupPromise === undefined) {
      cleanupPromise = (async () => {
        const pending = inFlight
        try {
          if (pending !== undefined) {
            await pending.catch(ignore)
          }
        } finally {
          hasher.free()
        }
      })()
    }
    return cleanupPromise
  }

  /**
   * WHATWG `Transformer` with the standard `cancel` hook (not yet declared on
   * TypeScript's `lib.dom.d.ts` `Transformer` interface).
   *
   * @type {Transformer<Uint8Array, Uint8Array> & {
   *   cancel(reason: unknown): Promise<void>
   * }}
   */
  const transformer = {
    async transform(chunk, controller) {
      if (cancelled || settled) {
        return
      }
      /** @type {Promise<unknown> | undefined} */
      let write
      try {
        const bytes = assertUint8Array(chunk)
        if (bytes.byteLength > 0) {
          write = suppressUnhandled(hasher.writeAsync(bytes))
          inFlight = write
        }
        controller.enqueue(bytes)
        if (write !== undefined) {
          await write
        }
      } catch (err) {
        await cleanup()
        rejectResult(err)
        throw err
      } finally {
        if (write !== undefined && inFlight === write) {
          inFlight = undefined
        }
      }
    },

    async flush() {
      if (cancelled || settled) {
        return
      }
      const digestPromise = suppressUnhandled(hasher.digestAsync())
      inFlight = digestPromise
      try {
        const digest = await digestPromise
        inFlight = undefined
        hasher.free()
        if (!cancelled) {
          resolveResult(digest)
        }
      } catch (err) {
        await cleanup()
        rejectResult(err)
        throw err
      } finally {
        if (inFlight === digestPromise) {
          inFlight = undefined
        }
      }
    },

    async cancel(reason) {
      cancelled = true
      await cleanup()
      const error =
        reason === undefined
          ? new Error('CommP transform stream was cancelled')
          : reason
      rejectResult(error)
    },
  }

  /** @type {TransformStream<Uint8Array, Uint8Array>} */
  const transform = new TransformStream(transformer)

  return { transform, result }
}
