use std::cell::UnsafeCell;
use std::sync::atomic::{AtomicUsize, Ordering};

use crate::audio_engine::types::BoundaryMarker;

/// Cache-line aligned wrapper to prevent false sharing between producer and consumer indices.
#[repr(align(64))]
struct CachePadded<T>(T);

/// Lock-free single-producer, single-consumer (SPSC) ring buffer for stereo `f32` audio frames.
///
/// Uses `Acquire`/`Release` memory ordering with power-of-two capacity and wrapping `usize`
/// indices, requiring zero heap allocations and zero mutexes on the real-time audio path.
pub struct AudioRingBuffer {
    buf: Box<[UnsafeCell<[f32; 2]>]>,
    capacity: usize,
    mask: usize,
    write_idx: CachePadded<AtomicUsize>,
    read_idx: CachePadded<AtomicUsize>,
}

// SAFETY: Single producer only writes slots in `[write_idx, read_idx + capacity)` and updates
// `write_idx` with `Release`; single consumer only reads slots in `[read_idx, write_idx)` and
// updates `read_idx` with `Release`. Non-overlapping access is enforced by index arithmetic.
unsafe impl Send for AudioRingBuffer {}
unsafe impl Sync for AudioRingBuffer {}

impl AudioRingBuffer {
    /// Creates a new stereo frame ring buffer with capacity rounded up to a power of two
    /// (minimum 64 frames).
    pub fn new(min_frames: usize) -> Self {
        let capacity = min_frames.max(64).next_power_of_two();
        let mut vec = Vec::with_capacity(capacity);
        for _ in 0..capacity {
            vec.push(UnsafeCell::new([0.0f32; 2]));
        }
        Self {
            buf: vec.into_boxed_slice(),
            capacity,
            mask: capacity - 1,
            write_idx: CachePadded(AtomicUsize::new(0)),
            read_idx: CachePadded(AtomicUsize::new(0)),
        }
    }

    #[inline]
    pub fn capacity(&self) -> usize {
        self.capacity
    }

    /// Number of stereo frames currently available to read.
    #[inline]
    pub fn available_read(&self) -> usize {
        let w = self.write_idx.0.load(Ordering::Acquire);
        let r = self.read_idx.0.load(Ordering::Acquire);
        w.wrapping_sub(r)
    }

    /// Number of free stereo frame slots currently available to write.
    #[inline]
    pub fn available_write(&self) -> usize {
        self.capacity.saturating_sub(self.available_read())
    }

    /// Producer-side write: copies as many frames as fit without blocking.
    /// Returns the number of stereo frames written.
    pub fn push_slice(&self, frames: &[[f32; 2]]) -> usize {
        if frames.is_empty() {
            return 0;
        }
        let w = self.write_idx.0.load(Ordering::Relaxed);
        let r = self.read_idx.0.load(Ordering::Acquire);
        let used = w.wrapping_sub(r);
        let free = self.capacity.saturating_sub(used);
        let to_write = frames.len().min(free);
        if to_write == 0 {
            return 0;
        }

        let start = w & self.mask;
        let first_part = to_write.min(self.capacity - start);
        let second_part = to_write - first_part;

        // SAFETY: Producer exclusively owns `[start, start + first_part)` and `[0, second_part)`
        // until `write_idx` is published with `Release`.
        unsafe {
            let base = self.buf.as_ptr() as *mut [f32; 2];
            std::ptr::copy_nonoverlapping(frames.as_ptr(), base.add(start), first_part);
            if second_part > 0 {
                std::ptr::copy_nonoverlapping(
                    frames.as_ptr().add(first_part),
                    base,
                    second_part,
                );
            }
        }

        self.write_idx
            .0
            .store(w.wrapping_add(to_write), Ordering::Release);
        to_write
    }

    /// Consumer-side read: copies up to `out.len()` available frames without blocking.
    /// Returns the number of stereo frames read.
    pub fn pop_slice(&self, out: &mut [[f32; 2]]) -> usize {
        if out.is_empty() {
            return 0;
        }
        let r = self.read_idx.0.load(Ordering::Relaxed);
        let w = self.write_idx.0.load(Ordering::Acquire);
        let avail = w.wrapping_sub(r);
        let to_read = out.len().min(avail);
        if to_read == 0 {
            return 0;
        }

        let start = r & self.mask;
        let first_part = to_read.min(self.capacity - start);
        let second_part = to_read - first_part;

        // SAFETY: Consumer exclusively reads published slots `[start, start + first_part)` and
        // `[0, second_part)` before publishing the updated `read_idx` with `Release`.
        unsafe {
            let base = self.buf.as_ptr() as *const [f32; 2];
            std::ptr::copy_nonoverlapping(base.add(start), out.as_mut_ptr(), first_part);
            if second_part > 0 {
                std::ptr::copy_nonoverlapping(
                    base,
                    out.as_mut_ptr().add(first_part),
                    second_part,
                );
            }
        }

        self.read_idx
            .0
            .store(r.wrapping_add(to_read), Ordering::Release);
        to_read
    }

    /// Consumer-side fast drain (safe to call from the consumer thread to discard queued frames).
    pub fn drain_consumer(&self) -> usize {
        let r = self.read_idx.0.load(Ordering::Relaxed);
        let w = self.write_idx.0.load(Ordering::Acquire);
        let avail = w.wrapping_sub(r);
        if avail > 0 {
            self.read_idx.0.store(w, Ordering::Release);
        }
        avail
    }

    /// Resets indices to 0. Must only be called when both producer and consumer are quiescent
    /// (e.g., render thread stopped / parked before Seek or device teardown).
    pub fn clear_quiescent(&self) {
        self.write_idx.0.store(0, Ordering::SeqCst);
        self.read_idx.0.store(0, Ordering::SeqCst);
    }
}

const BOUNDARY_CAPACITY: usize = 16;
const BOUNDARY_MASK: usize = BOUNDARY_CAPACITY - 1;

/// Fixed-capacity lock-free SPSC queue carrying track-transition markers from the decoder
/// thread to the WASAPI render thread.
pub struct BoundaryRing {
    buf: [UnsafeCell<BoundaryMarker>; BOUNDARY_CAPACITY],
    write_idx: CachePadded<AtomicUsize>,
    read_idx: CachePadded<AtomicUsize>,
}

// SAFETY: Same SPSC non-overlapping slot discipline as `AudioRingBuffer`.
unsafe impl Send for BoundaryRing {}
unsafe impl Sync for BoundaryRing {}

impl Default for BoundaryRing {
    fn default() -> Self {
        Self::new()
    }
}

impl BoundaryRing {
    pub fn new() -> Self {
        Self {
            buf: std::array::from_fn(|_| UnsafeCell::new(BoundaryMarker::default())),
            write_idx: CachePadded(AtomicUsize::new(0)),
            read_idx: CachePadded(AtomicUsize::new(0)),
        }
    }

    #[inline]
    pub fn len(&self) -> usize {
        let w = self.write_idx.0.load(Ordering::Acquire);
        let r = self.read_idx.0.load(Ordering::Acquire);
        w.wrapping_sub(r)
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Producer-side push. Returns `false` if the ring is full.
    pub fn push(&self, marker: BoundaryMarker) -> bool {
        let w = self.write_idx.0.load(Ordering::Relaxed);
        let r = self.read_idx.0.load(Ordering::Acquire);
        if w.wrapping_sub(r) >= BOUNDARY_CAPACITY {
            return false;
        }
        // SAFETY: Slot `w & BOUNDARY_MASK` is exclusively owned by producer until Release store.
        unsafe {
            *self.buf[w & BOUNDARY_MASK].get() = marker;
        }
        self.write_idx.0.store(w.wrapping_add(1), Ordering::Release);
        true
    }

    /// Consumer-side peek at the oldest pending boundary marker without removing it.
    pub fn peek(&self) -> Option<BoundaryMarker> {
        let r = self.read_idx.0.load(Ordering::Relaxed);
        let w = self.write_idx.0.load(Ordering::Acquire);
        if r == w {
            return None;
        }
        // SAFETY: Slot `r & BOUNDARY_MASK` was published by producer with Release.
        Some(unsafe { *self.buf[r & BOUNDARY_MASK].get() })
    }

    /// Consumer-side pop of the oldest pending boundary marker.
    pub fn pop(&self) -> Option<BoundaryMarker> {
        let r = self.read_idx.0.load(Ordering::Relaxed);
        let w = self.write_idx.0.load(Ordering::Acquire);
        if r == w {
            return None;
        }
        // SAFETY: Slot `r & BOUNDARY_MASK` was published by producer with Release.
        let marker = unsafe { *self.buf[r & BOUNDARY_MASK].get() };
        self.read_idx.0.store(r.wrapping_add(1), Ordering::Release);
        Some(marker)
    }

    /// Consumer-side fast drain.
    pub fn drain_consumer(&self) {
        let w = self.write_idx.0.load(Ordering::Acquire);
        self.read_idx.0.store(w, Ordering::Release);
    }

    /// Resets indices to 0. Must only be called when both producer and consumer are quiescent.
    pub fn clear_quiescent(&self) {
        self.write_idx.0.store(0, Ordering::SeqCst);
        self.read_idx.0.store(0, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::thread;

    #[test]
    fn test_spsc_wraparound_and_order() {
        // Small power-of-two ring to force hundreds of wraparounds.
        let ring = Arc::new(AudioRingBuffer::new(64));
        assert_eq!(ring.capacity(), 64);

        let total_frames = 50_000usize;
        let producer_ring = ring.clone();
        let producer = thread::spawn(move || {
            let mut next = 0usize;
            let mut chunk = Vec::with_capacity(37);
            while next < total_frames {
                chunk.clear();
                let count = 37.min(total_frames - next);
                for i in 0..count {
                    let v = (next + i) as f32;
                    chunk.push([v, -v]);
                }
                let mut offset = 0;
                while offset < chunk.len() {
                    let written = producer_ring.push_slice(&chunk[offset..]);
                    offset += written;
                    if written == 0 {
                        thread::yield_now();
                    }
                }
                next += count;
            }
        });

        let mut received = 0usize;
        let mut buf = [[0.0f32; 2]; 29];
        while received < total_frames {
            let n = ring.pop_slice(&mut buf);
            if n == 0 {
                thread::yield_now();
                continue;
            }
            for frame in &buf[..n] {
                let expected = received as f32;
                assert_eq!(frame[0], expected, "left channel mismatch at {received}");
                assert_eq!(frame[1], -expected, "right channel mismatch at {received}");
                received += 1;
            }
        }
        producer.join().unwrap();
        assert_eq!(ring.available_read(), 0);
        assert_eq!(ring.available_write(), ring.capacity());

        // Also verify BoundaryRing multi-wraparound strict FIFO order.
        let boundaries = BoundaryRing::new();
        for round in 0..4u64 {
            for i in 0..16u64 {
                let id = round * 16 + i;
                assert!(boundaries.push(BoundaryMarker {
                    device_frame_index: id * 1000,
                    from_track_nonce: id,
                    to_track_nonce: id + 1,
                    to_duration_sec: 120.0,
                    to_sample_rate: 44_100,
                    is_end_of_stream: false,
                }));
            }
            // Ring is full (16 items); 17th push must fail cleanly.
            assert!(!boundaries.push(BoundaryMarker::default()));

            for i in 0..16u64 {
                let id = round * 16 + i;
                let peeked = boundaries.peek().expect("marker must exist");
                assert_eq!(peeked.device_frame_index, id * 1000);
                assert_eq!(peeked.from_track_nonce, id);
                let popped = boundaries.pop().expect("marker pop must succeed");
                assert_eq!(popped.to_track_nonce, id + 1);
            }
            assert!(boundaries.is_empty());
        }
    }
}
