use hdi::prelude::*;

/// Photos a listing can show. `sort_order` picks the slot; slot 0 is the cover.
pub const MAX_PHOTOS: u8 = 10;
pub const MAX_PHOTO_BYTES: usize = 400 * 1024;
pub const MAX_PHOTO_SIDE_PIXELS: u16 = 2048;
pub const MAX_PHOTO_CAPTION_CHARS: usize = 500;

/// A photo of a listing, stored whole on the DHT.
///
/// Photos are never links to other servers: loading one would tell whoever runs that server the
/// IP address of everyone who looked at the listing.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct ListingPhoto {
    /// The listing this photo belongs to.
    pub listing_hash: ActionHash,
    #[serde(with = "serde_bytes")]
    pub jpeg: Vec<u8>,
    /// Optional human-readable caption.
    pub caption: String,
    pub sort_order: u8,
}

pub fn validate_listing_photo(photo: &ListingPhoto) -> ExternResult<ValidateCallbackResult> {
    reject_if!(
        photo.sort_order >= MAX_PHOTOS,
        "A listing can have at most {MAX_PHOTOS} photos"
    );
    reject_if!(
        photo.caption.chars().count() > MAX_PHOTO_CAPTION_CHARS,
        "Photo captions are limited to {MAX_PHOTO_CAPTION_CHARS} characters"
    );
    reject_if!(
        photo.jpeg.len() > MAX_PHOTO_BYTES,
        "Photos are limited to {MAX_PHOTO_BYTES} bytes"
    );
    check!(check_jpeg(&photo.jpeg));
    Ok(ValidateCallbackResult::Valid)
}

/// Walks a JPEG's header, up to where the image data starts. Rejects images that would decode to
/// something enormous, and any metadata block that could hold GPS coordinates or other details
/// from the camera. Only the blocks needed to display an image are let through.
fn check_jpeg(bytes: &[u8]) -> Result<(), String> {
    const NOT_A_JPEG: &str = "Photos must be JPEG images";
    if bytes.get(..2) != Some(&[0xFF, 0xD8]) {
        return Err(NOT_A_JPEG.into());
    }
    let mut segment = &bytes[2..];
    let mut has_frame = false;
    loop {
        let [0xFF, marker, high, low, ..] = *segment else {
            return Err(NOT_A_JPEG.into());
        };
        match marker {
            // Start of frame: precision, then height and width.
            0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF => {
                let Some(&[h1, h2, w1, w2]) = segment.get(5..9) else {
                    return Err(NOT_A_JPEG.into());
                };
                let allowed = 1..=MAX_PHOTO_SIDE_PIXELS;
                if !allowed.contains(&u16::from_be_bytes([h1, h2]))
                    || !allowed.contains(&u16::from_be_bytes([w1, w2]))
                {
                    return Err(format!(
                        "Photos can be at most {MAX_PHOTO_SIDE_PIXELS} pixels on a side"
                    ));
                }
                if has_frame {
                    return Err(NOT_A_JPEG.into());
                }
                has_frame = true;
            }
            // Start of scan: the image data follows.
            0xDA if has_frame => return Ok(()),
            // Huffman, arithmetic and quantization tables, restart interval; then the JFIF
            // header, colour profile and Adobe colour transform.
            0xC4 | 0xCC | 0xDB | 0xDD | 0xE0 | 0xE2 | 0xEE => {}
            0xE1..=0xEF | 0xFE => {
                return Err("Remove location and camera metadata from photos first".into())
            }
            _ => return Err(NOT_A_JPEG.into()),
        }
        let length = u16::from_be_bytes([high, low]) as usize;
        segment = match segment.get(2 + length..) {
            Some(rest) if length >= 2 => rest,
            _ => return Err(NOT_A_JPEG.into()),
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn jpeg(app_marker: u8, width: u16, height: u16) -> Vec<u8> {
        let mut bytes = vec![0xFF, 0xD8, 0xFF, app_marker, 0, 4, 1, 2, 0xFF, 0xC0, 0, 11, 8];
        bytes.extend(height.to_be_bytes());
        bytes.extend(width.to_be_bytes());
        bytes.extend([1, 1, 0x11, 0, 0xFF, 0xDA, 0, 8, 1, 1, 0, 0, 63, 0]);
        bytes
    }

    #[test]
    fn only_small_jpegs_without_metadata_are_allowed() {
        assert!(check_jpeg(&jpeg(0xE0, 1280, 960)).is_ok());
        assert!(check_jpeg(&jpeg(0xE1, 1280, 960)).is_err(), "Exif");
        assert!(check_jpeg(&jpeg(0xED, 1280, 960)).is_err(), "IPTC");
        let mut late_exif = jpeg(0xE0, 1280, 960);
        let scan = late_exif.len() - 10;
        late_exif.splice(scan..scan, [0xFF, 0xE1, 0, 2]);
        assert!(check_jpeg(&late_exif).is_err(), "Exif after the frame header");
        assert!(check_jpeg(&jpeg(0xE0, 65535, 10)).is_err(), "too wide");
        assert!(check_jpeg(&jpeg(0xE0, 0, 10)).is_err(), "no width");
        assert!(check_jpeg(b"<svg onload=alert(1)>").is_err());
        assert!(check_jpeg(b"https://attacker.example/pixel.png").is_err());
    }

    #[test]
    fn truncated_or_corrupt_headers_never_panic() {
        let good = jpeg(0xE0, 1280, 960);
        for end in 0..good.len() {
            let _ = check_jpeg(&good[..end]);
        }
        for i in 0..good.len() {
            for value in [0x00, 0x01, 0xC0, 0xDA, 0xFF] {
                let mut corrupt = good.clone();
                corrupt[i] = value;
                let _ = check_jpeg(&corrupt);
            }
        }
    }
}
