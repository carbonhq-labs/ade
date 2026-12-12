//! Just enough of ISO BMFF to tell a playable MP4 from anything else, and to
//! size its first composition: `moov/mvhd` for duration, the first video
//! `trak`'s `tkhd` for width and height. Box headers are read by seeking, so a
//! large recording is never loaded to probe it.

use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Probe {
    pub duration_ms: u64,
    pub width: u32,
    pub height: u32,
}

struct Header {
    kind: [u8; 4],
    body: u64,
    end: u64,
}

fn header(file: &mut File, at: u64, limit: u64) -> std::io::Result<Option<Header>> {
    if limit.saturating_sub(at) < 8 {
        return Ok(None);
    }
    file.seek(SeekFrom::Start(at))?;
    let mut head = [0u8; 8];
    file.read_exact(&mut head)?;
    let size = u32::from_be_bytes(head[..4].try_into().unwrap()) as u64;
    let kind: [u8; 4] = head[4..].try_into().unwrap();
    let (size, body) = match size {
        1 => {
            let mut large = [0u8; 8];
            file.read_exact(&mut large)?;
            (u64::from_be_bytes(large), at + 16)
        }
        // A box running to the end of its container.
        0 => (limit - at, at + 8),
        n => (n, at + 8),
    };
    if size < body - at || size > limit - at {
        return Ok(None);
    }
    Ok(Some(Header { kind, body, end: at + size }))
}

fn children(file: &mut File, start: u64, end: u64) -> std::io::Result<Vec<Header>> {
    let mut found = Vec::new();
    let mut at = start;
    while let Some(h) = header(file, at, end)? {
        at = h.end;
        found.push(h);
    }
    if at != end {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "incomplete MP4 box"));
    }
    Ok(found)
}

fn read_at(file: &mut File, at: u64, len: usize) -> std::io::Result<Vec<u8>> {
    file.seek(SeekFrom::Start(at))?;
    let mut buf = vec![0u8; len];
    file.read_exact(&mut buf)?;
    Ok(buf)
}

/// Duration and size of an MP4, or `None` for a file that is not one with a
/// video track and a positive duration.
pub fn probe(path: &Path) -> Option<Probe> {
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let first = header(&mut file, 0, len).ok()??;
    if &first.kind != b"ftyp" {
        return None;
    }
    let mut at = first.end;
    let mut moov = None;
    let mut has_media = false;
    while at < len {
        let part = header(&mut file, at, len).ok()??;
        at = part.end;
        match &part.kind {
            b"moov" => moov = Some(part),
            b"mdat" if part.body < part.end => has_media = true,
            _ => {}
        }
    }
    if !has_media { return None; }
    let moov = moov?;
    let boxes = children(&mut file, moov.body, moov.end).ok()?;

    let mvhd = boxes.iter().find(|h| &h.kind == b"mvhd")?;
    let raw = read_at(&mut file, mvhd.body, (mvhd.end - mvhd.body).min(32) as usize).ok()?;
    let (scale, duration) = match raw.first()? {
        0 if raw.len() >= 20 => (
            u32::from_be_bytes(raw[12..16].try_into().ok()?) as u64,
            u32::from_be_bytes(raw[16..20].try_into().ok()?) as u64,
        ),
        1 if raw.len() >= 32 => (
            u32::from_be_bytes(raw[20..24].try_into().ok()?) as u64,
            u64::from_be_bytes(raw[24..32].try_into().ok()?),
        ),
        _ => return None,
    };
    if scale == 0 || duration == 0 {
        return None;
    }

    for trak in boxes.iter().filter(|h| &h.kind == b"trak") {
        let parts = children(&mut file, trak.body, trak.end).ok()?;
        let Some(tkhd) = parts.iter().find(|h| &h.kind == b"tkhd") else { continue };
        if !is_video(&mut file, &parts) {
            continue;
        }
        // Width and height close the box as 16.16 fixed point.
        if tkhd.end - tkhd.body < 8 {
            continue;
        }
        let dims = read_at(&mut file, tkhd.end - 8, 8).ok()?;
        let width = u32::from_be_bytes(dims[..4].try_into().ok()?) >> 16;
        let height = u32::from_be_bytes(dims[4..].try_into().ok()?) >> 16;
        if width == 0 || height == 0 {
            continue;
        }
        return Some(Probe { duration_ms: u64::try_from(u128::from(duration) * 1000 / u128::from(scale)).ok()?, width, height });
    }
    None
}

/// Whether a track's `mdia/hdlr` names it video.
fn is_video(file: &mut File, parts: &[Header]) -> bool {
    let Some(mdia) = parts.iter().find(|h| &h.kind == b"mdia") else { return false };
    let Ok(inner) = children(file, mdia.body, mdia.end) else { return false };
    let Some(hdlr) = inner.iter().find(|h| &h.kind == b"hdlr") else { return false };
    hdlr.end - hdlr.body >= 12 && read_at(file, hdlr.body + 8, 4).is_ok_and(|kind| kind == b"vide")
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    fn boxed(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut out = ((body.len() + 8) as u32).to_be_bytes().to_vec();
        out.extend_from_slice(kind);
        out.extend_from_slice(body);
        out
    }

    /// The smallest file `probe` accepts: `ftyp`, then a `moov` holding
    /// `mvhd` and one video `trak`. Shared with the store's tests.
    pub(crate) fn tiny_mp4(duration_ms: u32, width: u32, height: u32) -> Vec<u8> {
        let mut mvhd = vec![0u8; 12];
        mvhd.extend_from_slice(&1000u32.to_be_bytes());
        mvhd.extend_from_slice(&duration_ms.to_be_bytes());
        mvhd.extend_from_slice(&[0u8; 80]);
        let mut tkhd = vec![0u8; 76];
        tkhd.extend_from_slice(&(width << 16).to_be_bytes());
        tkhd.extend_from_slice(&(height << 16).to_be_bytes());
        let mut hdlr = vec![0u8; 8];
        hdlr.extend_from_slice(b"vide");
        hdlr.extend_from_slice(&[0u8; 13]);
        let trak = boxed(b"trak", &[boxed(b"tkhd", &tkhd), boxed(b"mdia", &boxed(b"hdlr", &hdlr))].concat());
        let moov = boxed(b"moov", &[boxed(b"mvhd", &mvhd), trak].concat());
        [boxed(b"ftyp", b"isom\0\0\0\0isom"), boxed(b"mdat", b"frames"), moov].concat()
    }

    fn written(bytes: &[u8]) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("carbon-mp4-test-{}.mp4", uuid::Uuid::new_v4()));
        std::fs::write(&path, bytes).unwrap();
        path
    }

    #[test]
    fn reads_duration_and_size_with_moov_last() {
        let path = written(&tiny_mp4(11_712, 2880, 1800));
        assert_eq!(probe(&path), Some(Probe { duration_ms: 11_712, width: 2880, height: 1800 }));
        std::fs::remove_file(path).ok();
    }

    #[test]
    fn fast_start_metadata_needs_complete_media() {
        let mut metadata = tiny_mp4(1000, 10, 10);
        let media = boxed(b"mdat", b"frames");
        let at = metadata.windows(media.len()).position(|w| w == media).unwrap();
        metadata.drain(at..at + media.len());
        for tail in [&[][..], &media[..media.len() - 1], &boxed(b"mdat", b"")] {
            let path = written(&[metadata.as_slice(), tail].concat());
            assert_eq!(probe(&path), None);
            std::fs::remove_file(path).unwrap();
        }
    }

    #[test]
    fn refuses_what_is_not_a_video() {
        let html = written(b"<!doctype html><p>not a video</p>");
        assert_eq!(probe(&html), None);
        let truncated = tiny_mp4(1000, 10, 10);
        let cut = written(&truncated[..truncated.len() - 20]);
        assert_eq!(probe(&cut), None);
        std::fs::remove_file(html).ok();
        std::fs::remove_file(cut).ok();
    }
}
