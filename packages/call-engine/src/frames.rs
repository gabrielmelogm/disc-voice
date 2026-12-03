//! The latest picture of each peer's screen and camera, pulled by the UI as
//! JPEG. Slots are keyed by peer and source ([`slot`]).
//!
//! Each video has one reader (its canvas), so a picture is handed out once
//! and a slow reader skips pictures instead of queueing them. Pictures are
//! kept as decoded (I420) and compressed only when read: a video nobody
//! looks at (a hidden tile, the app in the tray) costs no JPEG at all.

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Condvar, Mutex,
    },
    time::{Duration, Instant},
};

/// What the UI draws: fast to compress, still sharp for text.
const JPEG_QUALITY: u8 = 80;

/// The slot of one peer's screen or camera.
pub(crate) fn slot(peer: &str, source: crate::engine::VideoSource) -> String {
    format!("{peer}/{}", source.name())
}

/// A decoded picture: tightly packed I420 planes (Y, then U, then V; the
/// chroma planes are half the size, rounded up), in the limited range
/// H.264 decodes to.
pub(crate) struct Picture {
    pub width: usize,
    pub height: usize,
    pub i420: Vec<u8>,
}

impl Picture {
    fn chroma(&self) -> (usize, usize) {
        (self.width.div_ceil(2), self.height.div_ceil(2))
    }

    /// The size `i420` must have for these dimensions.
    pub fn len(width: usize, height: usize) -> usize {
        width * height + 2 * (width.div_ceil(2) * height.div_ceil(2))
    }

    pub fn jpeg(&self) -> Option<Vec<u8>> {
        let image = Ycbcr420 {
            picture: self,
            width: u16::try_from(self.width).ok()?,
            height: u16::try_from(self.height).ok()?,
        };
        if self.i420.len() != Self::len(self.width, self.height) {
            return None;
        }
        let mut out = Vec::with_capacity(self.width * self.height / 8);
        jpeg_encoder::Encoder::new(&mut out, JPEG_QUALITY)
            .encode_image(image)
            .ok()?;
        Some(out)
    }
}

/// Limited (video) range to the full range JPEG uses; same BT.601 matrix, so
/// no conversion through RGB. Looked up per sample.
const LUMA: [u8; 256] = range_table(16, 219);
const CHROMA: [u8; 256] = range_table(128 - 112, 224);

const fn range_table(low: i32, span: i32) -> [u8; 256] {
    let mut table = [0; 256];
    let mut value = 0;
    while value < 256 {
        // Rounded to the nearest, from `low..=low + span` to `0..=255`.
        let full = ((value - low) * 255 * 2 + span).div_euclid(span * 2);
        table[value as usize] = if full < 0 {
            0
        } else if full > 255 {
            255
        } else {
            full as u8
        };
        value += 1;
    }
    table
}

fn full_luma(value: u8) -> u8 {
    LUMA[usize::from(value)]
}

fn full_chroma(value: u8) -> u8 {
    CHROMA[usize::from(value)]
}

struct Ycbcr420<'a> {
    picture: &'a Picture,
    width: u16,
    height: u16,
}

impl jpeg_encoder::ImageBuffer for Ycbcr420<'_> {
    fn get_jpeg_color_type(&self) -> jpeg_encoder::JpegColorType {
        jpeg_encoder::JpegColorType::Ycbcr
    }

    fn width(&self) -> u16 {
        self.width
    }

    fn height(&self) -> u16 {
        self.height
    }

    fn fill_buffers(&self, row: u16, buffers: &mut [Vec<u8>; 4]) {
        let picture = self.picture;
        let (width, row) = (picture.width, usize::from(row));
        let (chroma_width, chroma_height) = picture.chroma();
        let luma = &picture.i420[row * width..][..width];
        let u_plane = picture.width * picture.height;
        let v_plane = u_plane + chroma_width * chroma_height;
        let chroma_row = (row / 2) * chroma_width;
        let u = &picture.i420[u_plane + chroma_row..][..chroma_width];
        let v = &picture.i420[v_plane + chroma_row..][..chroma_width];
        buffers[0].extend(luma.iter().map(|&value| full_luma(value)));
        // Each chroma sample twice; the encoder averages the pair back to 4:2:0.
        for (buffer, plane) in [(1, u), (2, v)] {
            buffers[buffer].extend(
                plane
                    .iter()
                    .flat_map(|&value| [full_chroma(value); 2])
                    .take(width),
            );
        }
    }
}

struct Slot {
    /// Which receiver owns the slot: a peer can replace its screen track
    /// (stop and share again) while the previous receiver is still ending.
    owner: u64,
    picture: Option<Picture>,
    /// A buffer of a picture already shown or skipped, for the next one.
    spare: Option<Vec<u8>>,
    /// Left by [`Frames::release_any`]: `owner` is then the first receiver
    /// that may use the slot again, so a decoder that is still finishing
    /// (its peer left) cannot bring the picture back.
    closed: bool,
}

#[derive(Default)]
pub(crate) struct Frames {
    slots: Mutex<HashMap<String, Slot>>,
    ready: Condvar,
    next_owner: AtomicU64,
}

impl Frames {
    /// A new receiver's owner ID.
    pub fn owner(&self) -> u64 {
        self.next_owner.fetch_add(1, Ordering::Relaxed)
    }

    fn slots(&self) -> std::sync::MutexGuard<'_, HashMap<String, Slot>> {
        self.slots
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// A buffer to decode the next picture of `key` into, reused when the
    /// slot has one (empty otherwise).
    pub fn spare(&self, key: &str, owner: u64) -> Vec<u8> {
        self.slots()
            .get_mut(key)
            .filter(|slot| slot.owner == owner)
            .and_then(|slot| slot.spare.take())
            .unwrap_or_default()
    }

    /// Replaces the slot's picture; true when `owner` just took the slot.
    #[cfg(test)]
    pub fn publish(&self, key: &str, owner: u64, picture: Picture) -> bool {
        self.publish_while(key, owner, picture, &AtomicBool::new(true)) == Some(true)
    }

    /// [`Frames::publish`], unless `live` is false (`None`: the picture was
    /// refused). Checked under the lock, so a receiver that clears `live`
    /// and then releases its slot never sees its decoder, still finishing a
    /// picture, fill the slot again.
    pub fn publish_while(
        &self,
        key: &str,
        owner: u64,
        picture: Picture,
        live: &AtomicBool,
    ) -> Option<bool> {
        let mut slots = self.slots();
        if !live.load(Ordering::Acquire) {
            return None;
        }
        let taken = match slots.get_mut(key) {
            Some(slot) if slot.closed && owner < slot.owner => return None,
            Some(slot) if slot.owner == owner && !slot.closed => {
                // Skipped by a slow (or absent) reader: its buffer is reused.
                if let Some(skipped) = slot.picture.replace(picture) {
                    slot.spare = Some(skipped.i420);
                }
                false
            }
            _ => {
                slots.insert(
                    key.to_owned(),
                    Slot {
                        owner,
                        picture: Some(picture),
                        spare: None,
                        closed: false,
                    },
                );
                true
            }
        };
        drop(slots);
        self.ready.notify_all();
        Some(taken)
    }

    /// Removes the slot if `owner` still holds it; true when it did.
    pub fn release(&self, key: &str, owner: u64) -> bool {
        let mut slots = self.slots();
        if slots
            .get(key)
            .is_some_and(|slot| slot.owner == owner && !slot.closed)
        {
            slots.remove(key);
            return true;
        }
        false
    }

    /// Removes the slot whoever owns it, and keeps every receiver started
    /// before now from filling it again; true when there was a picture slot.
    pub fn release_any(&self, key: &str) -> bool {
        let mut slots = self.slots();
        let floor = self.next_owner.load(Ordering::Relaxed);
        let closed = Slot {
            owner: floor,
            picture: None,
            spare: None,
            closed: true,
        };
        slots
            .insert(key.to_owned(), closed)
            .is_some_and(|slot| !slot.closed)
    }

    pub fn clear(&self) {
        self.slots().clear();
        self.ready.notify_all();
    }

    /// Waits for a picture the reader has not seen yet, as JPEG. Compressed
    /// here, on the reader's thread, outside the lock.
    pub fn next(&self, key: &str, timeout: Duration) -> Option<Vec<u8>> {
        let deadline = Instant::now() + timeout;
        let mut slots = self.slots();
        let (picture, owner) = loop {
            if let Some(slot) = slots.get_mut(key) {
                if let Some(picture) = slot.picture.take() {
                    break (picture, slot.owner);
                }
            }
            let left = deadline.checked_duration_since(Instant::now())?;
            slots = self
                .ready
                .wait_timeout(slots, left)
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .0;
        };
        drop(slots);
        let jpeg = picture.jpeg();
        if let Some(slot) = self.slots().get_mut(key).filter(|slot| slot.owner == owner) {
            slot.spare.get_or_insert(picture.i420);
        }
        jpeg
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::sync::Arc;

    /// A gray `width`×`height` picture with a black and a white bar, in the
    /// limited range.
    pub(crate) fn picture(width: usize, height: usize) -> Picture {
        let mut i420 = vec![128; Picture::len(width, height)];
        for (index, luma) in i420[..width * height].iter_mut().enumerate() {
            *luma = match index % width {
                column if column < width / 4 => 16,
                column if column >= width * 3 / 4 => 235,
                _ => 126,
            };
        }
        Picture {
            width,
            height,
            i420,
        }
    }

    #[test]
    fn hands_each_picture_out_once_as_jpeg() {
        let frames = Frames::default();
        assert!(frames.publish("peer", 1, picture(16, 8)));
        assert!(!frames.publish("peer", 1, picture(16, 8)));
        let jpeg = frames.next("peer", Duration::ZERO).unwrap();
        assert!(jpeg.starts_with(&[0xFF, 0xD8]) && jpeg.ends_with(&[0xFF, 0xD9]));
        assert!(frames.next("peer", Duration::from_millis(10)).is_none());
    }

    #[test]
    fn reuses_the_buffers_of_skipped_and_shown_pictures() {
        let frames = Frames::default();
        assert!(frames.spare("peer", 1).is_empty());
        frames.publish("peer", 1, picture(16, 8));
        frames.publish("peer", 1, picture(16, 8));
        assert_eq!(frames.spare("peer", 1).len(), Picture::len(16, 8));
        assert!(frames.spare("peer", 1).is_empty());
        frames.next("peer", Duration::ZERO).unwrap();
        assert_eq!(frames.spare("peer", 1).len(), Picture::len(16, 8));
        // Another owner's buffer stays put.
        frames.publish("peer", 1, picture(16, 8));
        frames.next("peer", Duration::ZERO).unwrap();
        assert!(frames.spare("peer", 2).is_empty());
    }

    #[test]
    fn keeps_black_and_white_in_the_full_range() {
        assert_eq!(full_luma(16), 0);
        assert_eq!(full_luma(235), 255);
        assert_eq!(full_luma(0), 0);
        assert_eq!(full_luma(255), 255);
        assert_eq!(full_chroma(128), 128);
        assert!(full_chroma(16) <= 1);
        assert_eq!(full_chroma(240), 255);
    }

    #[test]
    fn compresses_odd_sizes() {
        assert!(picture(15, 9).jpeg().is_some());
        let broken = Picture {
            width: 16,
            height: 8,
            i420: vec![0; 10],
        };
        assert!(broken.jpeg().is_none());
    }

    #[test]
    fn an_old_owner_cannot_remove_the_new_screen() {
        let frames = Frames::default();
        frames.publish("peer", 1, picture(16, 8));
        assert!(
            frames.publish("peer", 2, picture(16, 8)),
            "new owner takes the slot"
        );
        assert!(!frames.release("peer", 1));
        assert!(frames.next("peer", Duration::ZERO).is_some());
        assert!(frames.release("peer", 2));
    }

    #[test]
    fn a_decoder_still_finishing_cannot_bring_back_a_peer_that_left() {
        let frames = Frames::default();
        let old = frames.owner();
        frames.publish("peer", old, picture(16, 8));
        assert!(frames.release_any("peer"));
        assert!(!frames.publish("peer", old, picture(16, 8)));
        assert!(frames.next("peer", Duration::ZERO).is_none());
        assert!(frames.spare("peer", old).is_empty());
        assert!(!frames.release("peer", old));
        assert!(!frames.release_any("peer"), "no picture slot left");
        // The same peer back in the call gets a new receiver.
        let new = frames.owner();
        assert!(frames.publish("peer", new, picture(16, 8)));
        assert!(frames.next("peer", Duration::ZERO).is_some());
    }

    #[test]
    fn waits_for_the_next_picture() {
        let frames = Arc::new(Frames::default());
        let producer = frames.clone();
        let thread = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(30));
            producer.publish("peer", 7, picture(16, 8));
        });
        assert!(frames.next("peer", Duration::from_secs(2)).is_some());
        thread.join().unwrap();
    }
}
