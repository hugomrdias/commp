//! Native N-API bindings around `commp` (with hardware SHA-2 & rayon parallelism)

use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};

use commp::{CommPHasher, DigestParts, MaxPayloadError};
use napi::bindgen_prelude::*;
use napi_derive::napi;

const MAX_PAYLOAD_CODE: &str = "ERR_COMMP_MAX_PAYLOAD";

/// Decoded multihash components returned across N-API with a single buffer
#[napi(object)]
pub struct RawDigest {
    /// Full multihash bytes: `[code, size, padding, height, root]`
    pub bytes: Uint8Array,
    /// Byte offset inside `bytes` where the digest payload (`padding | height | root`) starts
    pub digest_offset: u32,
    /// Zero-padding bytes applied (always `< 2^53`, exact as JS number)
    pub padding: f64,
    /// Tree height (`log2(piece_size / 32)`)
    pub height: u32,
}

fn to_raw_digest(parts: DigestParts) -> RawDigest {
    // Format is `[code (2B: 0x91 0x20), size (varint), padding (varint), height (1B), root (32B)]`.
    // Compute where `padding` starts so JS can slice `digest = bytes.subarray(digestOffset)`.
    let digest_offset = digest_start(&parts.bytes);
    RawDigest {
        bytes: Uint8Array::new(parts.bytes),
        digest_offset,
        padding: parts.padding as f64,
        height: parts.height as u32,
    }
}

fn digest_start(multihash: &[u8]) -> u32 {
    let mut i = 0;
    // Skip code varint
    while i < multihash.len() && (multihash[i] & 0x80) != 0 {
        i += 1;
    }
    i += 1;
    // Skip size varint
    while i < multihash.len() && (multihash[i] & 0x80) != 0 {
        i += 1;
    }
    (i + 1) as u32
}

fn max_payload_error(err: MaxPayloadError) -> Error {
    Error::new(
        Status::InvalidArg,
        format!("{MAX_PAYLOAD_CODE}: {}", err.message()),
    )
}

fn busy_error() -> Error {
    Error::new(
        Status::GenericFailure,
        "CommPHasher is busy with an in-flight async operation",
    )
}

fn disposed_error() -> Error {
    Error::new(Status::GenericFailure, "CommPHasher has been disposed")
}

/// Clears `in_flight` when an async task finishes, errors, or is dropped
struct InFlightGuard(Arc<AtomicBool>);

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

/// Active native SHA-256 backend and thread pool info
#[napi]
pub fn backend() -> String {
    let threads = std::thread::available_parallelism().map_or(1, |n| n.get());
    format!("{}, {threads} threads", commp::sha256_backend())
}

/// One-shot synchronous digest (zero-copy input borrow)
#[napi]
pub fn digest_sync(data: &[u8]) -> Result<RawDigest> {
    let mut hasher = CommPHasher::new();
    hasher.write(data).map_err(max_payload_error)?;
    Ok(to_raw_digest(hasher.digest_parts()))
}

/// One-shot synchronous 32-byte root (zero-copy input borrow)
#[napi]
pub fn root_sync(data: &[u8]) -> Result<Uint8Array> {
    let mut hasher = CommPHasher::new();
    hasher.write(data).map_err(max_payload_error)?;
    Ok(Uint8Array::new(hasher.root()))
}

/// Background task for one-shot `digestAsync`
pub struct DigestTask {
    data: Uint8Array,
}

#[napi]
impl Task for DigestTask {
    type Output = DigestParts;
    type JsValue = RawDigest;

    fn compute(&mut self) -> Result<Self::Output> {
        let mut hasher = CommPHasher::new();
        hasher
            .write(self.data.as_ref())
            .map_err(max_payload_error)?;
        Ok(hasher.digest_parts())
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(to_raw_digest(output))
    }
}

/// One-shot non-blocking digest on the libuv threadpool (using rayon internally)
#[napi]
pub fn digest_async(data: Uint8Array) -> AsyncTask<DigestTask> {
    AsyncTask::new(DigestTask { data })
}

/// Background task for one-shot `rootAsync`
pub struct RootTask {
    data: Uint8Array,
}

#[napi]
impl Task for RootTask {
    type Output = Vec<u8>;
    type JsValue = Uint8Array;

    fn compute(&mut self) -> Result<Self::Output> {
        let mut hasher = CommPHasher::new();
        hasher
            .write(self.data.as_ref())
            .map_err(max_payload_error)?;
        Ok(hasher.root())
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(Uint8Array::new(output))
    }
}

/// One-shot non-blocking 32-byte root on the libuv threadpool (using rayon internally)
#[napi]
pub fn root_async(data: Uint8Array) -> AsyncTask<RootTask> {
    AsyncTask::new(RootTask { data })
}

/// Background task for streaming `writeAsync`
pub struct HasherWriteTask {
    inner: Arc<Mutex<Option<CommPHasher>>>,
    guard: Option<InFlightGuard>,
    data: Uint8Array,
}

#[napi]
impl Task for HasherWriteTask {
    type Output = ();
    type JsValue = ();

    fn compute(&mut self) -> Result<Self::Output> {
        let mut lock = self
            .inner
            .lock()
            .map_err(|_| Error::new(Status::GenericFailure, "CommPHasher lock poisoned"))?;
        let hasher = lock.as_mut().ok_or_else(disposed_error)?;
        hasher.write(self.data.as_ref()).map_err(max_payload_error)
    }

    fn resolve(&mut self, _env: Env, _output: Self::Output) -> Result<Self::JsValue> {
        self.guard.take();
        Ok(())
    }

    fn reject(&mut self, _env: Env, err: Error) -> Result<Self::JsValue> {
        self.guard.take();
        Err(err)
    }
}

/// Background task for streaming `digestAsync`
pub struct HasherDigestTask {
    inner: Arc<Mutex<Option<CommPHasher>>>,
    guard: Option<InFlightGuard>,
}

#[napi]
impl Task for HasherDigestTask {
    type Output = DigestParts;
    type JsValue = RawDigest;

    fn compute(&mut self) -> Result<Self::Output> {
        let lock = self
            .inner
            .lock()
            .map_err(|_| Error::new(Status::GenericFailure, "CommPHasher lock poisoned"))?;
        let hasher = lock.as_ref().ok_or_else(disposed_error)?;
        Ok(hasher.digest_parts())
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        self.guard.take();
        Ok(to_raw_digest(output))
    }

    fn reject(&mut self, _env: Env, err: Error) -> Result<Self::JsValue> {
        self.guard.take();
        Err(err)
    }
}

/// Background task for streaming `rootAsync`
pub struct HasherRootTask {
    inner: Arc<Mutex<Option<CommPHasher>>>,
    guard: Option<InFlightGuard>,
}

#[napi]
impl Task for HasherRootTask {
    type Output = Vec<u8>;
    type JsValue = Uint8Array;

    fn compute(&mut self) -> Result<Self::Output> {
        let lock = self
            .inner
            .lock()
            .map_err(|_| Error::new(Status::GenericFailure, "CommPHasher lock poisoned"))?;
        let hasher = lock.as_ref().ok_or_else(disposed_error)?;
        Ok(hasher.root())
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        self.guard.take();
        Ok(Uint8Array::new(output))
    }

    fn reject(&mut self, _env: Env, err: Error) -> Result<Self::JsValue> {
        self.guard.take();
        Err(err)
    }
}

/// Streaming native CommP hasher
#[napi]
pub struct NativeHasher {
    inner: Arc<Mutex<Option<CommPHasher>>>,
    in_flight: Arc<AtomicBool>,
}

impl NativeHasher {
    fn acquire_in_flight(&self) -> Result<InFlightGuard> {
        if self
            .in_flight
            .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
            .is_err()
        {
            return Err(busy_error());
        }
        Ok(InFlightGuard(Arc::clone(&self.in_flight)))
    }

    fn with_hasher<T>(&self, f: impl FnOnce(&CommPHasher) -> Result<T>) -> Result<T> {
        if self.in_flight.load(Ordering::Acquire) {
            return Err(busy_error());
        }
        let lock = self.inner.try_lock().map_err(|_| busy_error())?;
        let hasher = lock.as_ref().ok_or_else(disposed_error)?;
        f(hasher)
    }

    fn with_hasher_mut<T>(&self, f: impl FnOnce(&mut CommPHasher) -> Result<T>) -> Result<T> {
        if self.in_flight.load(Ordering::Acquire) {
            return Err(busy_error());
        }
        let mut lock = self.inner.try_lock().map_err(|_| busy_error())?;
        let hasher = lock.as_mut().ok_or_else(disposed_error)?;
        f(hasher)
    }
}

#[napi]
impl NativeHasher {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(Some(CommPHasher::new()))),
            in_flight: Arc::new(AtomicBool::new(false)),
        }
    }

    #[napi]
    pub fn write(&self, bytes: &[u8]) -> Result<()> {
        self.with_hasher_mut(|h| h.write(bytes).map_err(max_payload_error))
    }

    #[napi]
    pub fn write_async(&self, bytes: Uint8Array) -> Result<AsyncTask<HasherWriteTask>> {
        let guard = self.acquire_in_flight()?;
        // Verify not disposed before scheduling background work
        {
            let lock = self.inner.try_lock().map_err(|_| busy_error())?;
            if lock.is_none() {
                return Err(disposed_error());
            }
        }
        Ok(AsyncTask::new(HasherWriteTask {
            inner: Arc::clone(&self.inner),
            guard: Some(guard),
            data: bytes,
        }))
    }

    #[napi]
    pub fn count(&self) -> Result<BigInt> {
        self.with_hasher(|h| Ok(BigInt::from(h.count())))
    }

    #[napi]
    pub fn digest(&self) -> Result<RawDigest> {
        self.with_hasher(|h| Ok(to_raw_digest(h.digest_parts())))
    }

    #[napi]
    pub fn digest_async(&self) -> Result<AsyncTask<HasherDigestTask>> {
        let guard = self.acquire_in_flight()?;
        {
            let lock = self.inner.try_lock().map_err(|_| busy_error())?;
            if lock.is_none() {
                return Err(disposed_error());
            }
        }
        Ok(AsyncTask::new(HasherDigestTask {
            inner: Arc::clone(&self.inner),
            guard: Some(guard),
        }))
    }

    #[napi]
    pub fn root(&self) -> Result<Uint8Array> {
        self.with_hasher(|h| Ok(Uint8Array::new(h.root())))
    }

    #[napi]
    pub fn root_async(&self) -> Result<AsyncTask<HasherRootTask>> {
        let guard = self.acquire_in_flight()?;
        {
            let lock = self.inner.try_lock().map_err(|_| busy_error())?;
            if lock.is_none() {
                return Err(disposed_error());
            }
        }
        Ok(AsyncTask::new(HasherRootTask {
            inner: Arc::clone(&self.inner),
            guard: Some(guard),
        }))
    }

    #[napi]
    pub fn reset(&self) -> Result<()> {
        self.with_hasher_mut(|h| {
            h.reset();
            Ok(())
        })
    }

    #[napi]
    pub fn free(&self) -> Result<()> {
        if self.in_flight.load(Ordering::Acquire) {
            return Err(busy_error());
        }
        let mut lock = self.inner.try_lock().map_err(|_| busy_error())?;
        *lock = None;
        Ok(())
    }
}
