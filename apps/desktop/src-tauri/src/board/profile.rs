//! The Board owner's profile: the display name and photo the app shows for the
//! user, kept by the server in `<home>/board/profile.json` so every client of it
//! shows the same one. Handles are untouched, so mentions keep working.
use super::engine::{BoardError, Caller, Engine};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;

/// In UTF-16 units, as the browser's `maxLength` counts the app's field.
pub const MAX_NAME: usize = 80;
/// Decoded bytes. The app draws a 256px PNG, far below this.
pub const MAX_AVATAR: usize = 512 * 1024;
/// Pixels on a side. A small file can still claim a huge canvas, so this and
/// `MAX_DECODED` bound what decoding it may allocate.
pub const MAX_SIDE: u32 = 1024;
/// Bytes decoding may allocate: a 1024px square at 16 bits per RGBA channel is 8 MB.
const MAX_DECODED: u64 = 16 * 1024 * 1024;
const PNG_URL: &str = "data:image/png;base64,";
const FILE: &str = "profile.json";

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Profile {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub avatar: Option<String>,
}

impl Profile {
    /// Checks a profile a client sent: a name of at most 80 characters, and an
    /// avatar that is a PNG data URL of at most 512 KB once decoded, which
    /// decodes whole as a PNG of at most 1024 pixels a side.
    pub fn checked(name: &str, avatar: Option<&str>) -> Result<Self, BoardError> {
        let name = name.trim();
        if super::engine::length(name) > MAX_NAME {
            return Err(BoardError::bad(format!("name: at most {MAX_NAME} characters")));
        }
        if name.chars().any(char::is_control) {
            return Err(BoardError::bad("name: no control characters"));
        }
        let avatar = avatar.filter(|a| !a.is_empty()).map(|avatar| {
            let data = avatar
                .strip_prefix(PNG_URL)
                .ok_or_else(|| BoardError::bad("avatar: a data:image/png;base64 URL"))?;
            // Checked before decoding, so an oversized upload costs no allocation.
            if data.len() > MAX_AVATAR.div_ceil(3) * 4 {
                return Err(too_large());
            }
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(data)
                .map_err(|_| BoardError::bad("avatar: not valid base64"))?;
            if bytes.len() > MAX_AVATAR {
                return Err(too_large());
            }
            decode_png(&bytes)?;
            Ok(avatar.to_owned())
        });
        Ok(Profile { name: name.to_owned(), avatar: avatar.transpose()? })
    }
}

/// What `profile.json` holds, as last read or written.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Stored {
    /// Never written: the one state adopting may fill.
    Unset,
    Set(Profile),
    /// There but unreadable. Reads as empty, and adopting is refused; a save
    /// still writes, since its content is unknown and may come back.
    Unreadable,
}

impl Stored {
    /// Reads the saved profile. The file is written by every save, a clear
    /// included, and never removed, so only its absence means none was set. An
    /// unreadable file never stops the board opening.
    pub(super) fn load(dir: &Path) -> Self {
        match std::fs::read(dir.join(FILE)) {
            Ok(bytes) => serde_json::from_slice(&bytes).map(Stored::Set).unwrap_or_else(|error| {
                eprintln!("[board] reading the owner's profile: {error}");
                Stored::Unreadable
            }),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Stored::Unset,
            Err(error) => {
                eprintln!("[board] reading the owner's profile: {error}");
                Stored::Unreadable
            }
        }
    }

    fn profile(&self) -> Profile {
        match self {
            Stored::Set(profile) => profile.clone(),
            Stored::Unset | Stored::Unreadable => Profile::default(),
        }
    }
}

/// Walks every chunk and decodes every row, so a file cut short anywhere, its
/// last byte included, or a signature with nothing behind it is refused rather
/// than saved and sent to every client.
fn decode_png(bytes: &[u8]) -> Result<(), BoardError> {
    if !chunks_end_at_iend(bytes) {
        return Err(BoardError::bad("avatar: not a PNG image"));
    }
    let mut reader = image::ImageReader::with_format(std::io::Cursor::new(bytes), image::ImageFormat::Png);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    limits.max_alloc = Some(MAX_DECODED);
    reader.limits(limits);
    match reader.decode() {
        Ok(_) => Ok(()),
        Err(image::ImageError::Limits(_)) => {
            Err(BoardError::bad(format!("avatar: at most {MAX_SIDE} by {MAX_SIDE} pixels")))
        }
        Err(_) => Err(BoardError::bad("avatar: not a PNG image")),
    }
}

/// Whether every chunk after the signature is whole with a matching CRC, and the
/// file ends exactly with an empty IEND. `image` stops reading after the pixel
/// data, so a broken IEND would pass it.
fn chunks_end_at_iend(bytes: &[u8]) -> bool {
    let Some(mut rest) = bytes.strip_prefix(b"\x89PNG\r\n\x1a\n".as_slice()) else { return false };
    loop {
        let Some((head, _)) = rest.split_first_chunk::<8>() else { return false };
        let length = u32::from_be_bytes([head[0], head[1], head[2], head[3]]) as usize;
        let Some(stored) = rest.get(8 + length..12 + length) else { return false };
        let checked = &rest[4..8 + length];
        if crc32(checked) != u32::from_be_bytes([stored[0], stored[1], stored[2], stored[3]]) {
            return false;
        }
        if &head[4..8] == b"IEND" {
            return length == 0 && rest.len() == 12;
        }
        rest = &rest[12 + length..];
    }
}

/// PNG's CRC-32 (ISO-HDLC), bitwise: at most 512 KB passes through it.
fn crc32(bytes: &[u8]) -> u32 {
    !bytes.iter().fold(!0u32, |crc, &byte| {
        (0..8).fold(crc ^ u32::from(byte), |crc, _| (crc >> 1) ^ (0xEDB8_8320 & (crc & 1).wrapping_neg()))
    })
}

fn too_large() -> BoardError {
    BoardError::new(413, "too_large", format!("avatar: at most {} KB", MAX_AVATAR / 1024))
}

impl Engine {
    /// The owner's saved profile, as Settings edits it: empty while none was set.
    pub fn owner_profile(&self) -> Profile {
        self.profile.lock().unwrap_or_else(|e| e.into_inner()).profile()
    }

    /// Who the owner is on this board, as every client draws them: the handle
    /// mentions use, and the profile's name, or the login before one is set.
    pub fn owner_view(&self) -> Value {
        owner_view(&self.owner, &self.owner_profile())
    }

    /// Saves the owner's profile and tells every client. Only the owner acting
    /// directly may: a guest, an Atom or any other profile, or a token a proxy
    /// narrowed with `x-board-can`, is refused.
    pub fn set_owner_profile(&self, caller: &Caller, body: &Value) -> Result<Profile, BoardError> {
        self.save_owner_profile(caller, body, false).map(|(_, profile)| profile)
    }

    /// Saves the profile only on a server that never had one, for a device moving
    /// the profile it kept locally. Once any save landed, a clear included, it
    /// changes nothing, so a stale device can't bring back what the user removed.
    /// Answers whether it saved, and the profile the server now holds.
    pub fn adopt_owner_profile(&self, caller: &Caller, body: &Value) -> Result<(bool, Profile), BoardError> {
        self.save_owner_profile(caller, body, true)
    }

    fn save_owner_profile(&self, caller: &Caller, body: &Value, only_if_unset: bool) -> Result<(bool, Profile), BoardError> {
        if !caller.principal.owner || caller.profile.is_some() || caller.can.is_some() {
            return Err(BoardError::forbidden("only the board's owner can change the owner's profile"));
        }
        let name = body["name"].as_str().ok_or_else(|| BoardError::bad("name: a string"))?;
        let avatar = match &body["avatar"] {
            Value::Null => None,
            Value::String(a) => Some(a.as_str()),
            _ => return Err(BoardError::bad("avatar: a string or null")),
        };
        let profile = Profile::checked(name, avatar)?;
        // Held across the write, so two saves can't both find the profile unset.
        let mut saved = self.profile.lock().unwrap_or_else(|e| e.into_inner());
        if only_if_unset && *saved != Stored::Unset {
            return Ok((false, saved.profile()));
        }
        // Only a profile known to be on disk is skipped: an unreadable file must be
        // replaced, or a clear would leave its old content to come back.
        if *saved == Stored::Set(profile.clone()) {
            return Ok((true, profile));
        }
        let before = saved.profile();
        let bytes = serde_json::to_vec(&profile).map_err(|e| BoardError::new(500, "io", e.to_string()))?;
        crate::store::write_private_atomic(&self.dir.join(FILE), &bytes)
            .map_err(|e| BoardError::new(500, "io", format!("couldn't save the owner's profile: {e}")))?;
        *saved = Stored::Set(profile.clone());
        drop(saved);
        if before != profile {
            self.changed([]);
        }
        Ok((true, profile))
    }
}

/// `owner` as the overview and the HTTP API carry it.
pub fn owner_view(owner: &super::access::Principal, profile: &Profile) -> Value {
    let name = if profile.name.is_empty() { &owner.name } else { &profile.name };
    json!({ "handle": owner.handle, "name": name, "avatar": profile.avatar })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::board::{access::Principal, scratch};
    use crate::sink::Sink;
    use std::sync::{Arc, Mutex};

    /// A real PNG, `noise` making it barely compress so a file near the size cap is cheap to make.
    pub(crate) fn png_bytes(width: u32, height: u32, noise: bool) -> Vec<u8> {
        let mut seed = 0x2545_f491_u32;
        let picture = image::RgbaImage::from_fn(width, height, |x, y| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let [a, b, c, _] = seed.to_le_bytes();
            if noise { image::Rgba([a, b, c, 255]) } else { image::Rgba([x as u8, y as u8, 128, 255]) }
        });
        // Fast and unfiltered: default compression of noise takes seconds in a debug build.
        let mut bytes = Vec::new();
        let encoder = image::codecs::png::PngEncoder::new_with_quality(
            &mut bytes,
            image::codecs::png::CompressionType::Fast,
            image::codecs::png::FilterType::NoFilter,
        );
        image::ImageEncoder::write_image(encoder, picture.as_raw(), width, height, image::ExtendedColorType::Rgba8).unwrap();
        bytes
    }

    pub(crate) fn url(bytes: &[u8]) -> String {
        format!("{PNG_URL}{}", base64::engine::general_purpose::STANDARD.encode(bytes))
    }

    /// A small real PNG as a data URL, the shape the app sends.
    pub(crate) fn png(width: u32, height: u32) -> String {
        url(&png_bytes(width, height, false))
    }

    #[test]
    fn the_owner_sets_a_profile_that_survives_a_restart_and_reaches_live_clients() {
        let board = scratch::open();
        let got = Arc::new(Mutex::new(Vec::new()));
        let captured = got.clone();
        board.engine.sink.set(Sink::new(move |event, payload| captured.lock().unwrap().push((event.to_owned(), payload)))).unwrap();
        assert_eq!(board.engine.owner_profile(), Profile::default());
        assert_eq!(board.engine.owner_view(), json!({ "handle": "ada", "name": "Ada", "avatar": null }));

        let avatar = png(256, 256);
        let saved = board.engine.set_owner_profile(&board.user(), &json!({ "name": "  Ada Byron  ", "avatar": avatar })).unwrap();
        assert_eq!(saved, Profile { name: "Ada Byron".into(), avatar: Some(avatar.clone()) });
        assert_eq!(board.engine.owner_view(), json!({ "handle": "ada", "name": "Ada Byron", "avatar": avatar }));
        assert_eq!(*got.lock().unwrap(), vec![(crate::board::CHANGED.to_owned(), json!({ "channels": [] }))]);

        // Saving the same profile again tells nobody.
        board.engine.set_owner_profile(&board.user(), &json!({ "name": "Ada Byron", "avatar": avatar })).unwrap();
        assert_eq!(got.lock().unwrap().len(), 1);

        let reopened = Engine::open(&board.dir, scratch::owner()).unwrap();
        assert_eq!(reopened.owner_profile(), saved);

        let cleared = board.engine.set_owner_profile(&board.user(), &json!({ "name": "", "avatar": null })).unwrap();
        assert_eq!(cleared, Profile::default());
        assert_eq!(board.engine.owner_view()["name"], "Ada");
        assert_eq!(Engine::open(&board.dir, scratch::owner()).unwrap().owner_profile(), Profile::default());
    }

    #[test]
    fn a_bad_name_or_avatar_is_refused_and_nothing_is_saved() {
        let board = scratch::open();
        let set = |body: Value| board.engine.set_owner_profile(&board.user(), &body).unwrap_err();
        let jpeg = format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(b"\xff\xd8\xff"));
        assert_eq!(set(json!({ "name": "Ada", "avatar": jpeg })).message, "avatar: a data:image/png;base64 URL");
        assert_eq!(set(json!({ "name": "Ada", "avatar": url(b"GIF89a") })).message, "avatar: not a PNG image");
        assert_eq!(set(json!({ "name": "Ada", "avatar": format!("{PNG_URL}not base64!") })).message, "avatar: not valid base64");
        assert_eq!(set(json!({ "name": "Ada", "avatar": "https://example.com/a.png" })).status, 400);
        assert_eq!(set(json!({ "name": "Ada", "avatar": 7 })).message, "avatar: a string or null");
        let noisy = png_bytes(370, 370, true);
        assert!(noisy.len() > MAX_AVATAR);
        let large = set(json!({ "name": "Ada", "avatar": url(&noisy) }));
        assert_eq!((large.status, large.code.as_str()), (413, "too_large"));
        let wide = set(json!({ "name": "Ada", "avatar": png(MAX_SIDE + 1, 1) }));
        assert_eq!(wide.message, "avatar: at most 1024 by 1024 pixels");
        assert_eq!(set(json!({ "name": "a".repeat(MAX_NAME + 1), "avatar": null })).message, "name: at most 80 characters");
        assert_eq!(set(json!({ "name": "Ada\nByron", "avatar": null })).status, 400);
        assert_eq!(set(json!({ "avatar": null })).message, "name: a string");
        assert_eq!(board.engine.owner_profile(), Profile::default());
        assert!(!board.dir.join(FILE).exists());

        // The limits themselves pass, counted as the app's field counts them.
        let name = "é".repeat(MAX_NAME);
        let near_cap = png_bytes(350, 350, true);
        assert!(near_cap.len() > 400 * 1024 && near_cap.len() <= MAX_AVATAR);
        let saved = board.engine.set_owner_profile(&board.user(), &json!({ "name": name, "avatar": url(&near_cap) })).unwrap();
        assert_eq!(saved.name, name);
        board.engine.set_owner_profile(&board.user(), &json!({ "name": "Ada", "avatar": png(MAX_SIDE, 1) })).unwrap();
        assert!(set(json!({ "name": "😀".repeat(MAX_NAME / 2 + 1), "avatar": null })).status == 400);
    }

    #[test]
    fn crc32_matches_the_png_check_value() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
        assert_eq!(crc32(b"IEND"), 0xAE42_6082);
    }

    #[test]
    fn a_truncated_png_is_refused_and_the_saved_profile_is_kept() {
        let board = scratch::open();
        let kept = board.engine.set_owner_profile(&board.user(), &json!({ "name": "Ada Byron", "avatar": png(64, 64) })).unwrap();
        let whole = png_bytes(64, 64, true);
        let signature = &whole[..8];
        let mut trailing = whole.clone();
        trailing.extend_from_slice(b"junk");
        let mut bad_crc = whole.clone();
        *bad_crc.last_mut().unwrap() ^= 1;
        for cut in [signature, &whole[..whole.len() / 2], &whole[..whole.len() - 40], &whole[..whole.len() - 1], &trailing, &bad_crc] {
            let refused = board.engine.set_owner_profile(&board.user(), &json!({ "name": "Mallory", "avatar": url(cut) })).unwrap_err();
            assert_eq!(refused.message, "avatar: not a PNG image");
        }
        assert_eq!(board.engine.owner_profile(), kept);
        assert_eq!(Engine::open(&board.dir, scratch::owner()).unwrap().owner_profile(), kept);
    }

    #[test]
    fn adopting_fills_only_a_server_that_never_had_a_profile() {
        let board = scratch::open();
        let owner = board.user();
        let device = json!({ "name": "Ada from the laptop", "avatar": png(32, 32) });

        // Empty server: adopted, and told to every client.
        let got = Arc::new(Mutex::new(0));
        let counted = got.clone();
        board.engine.sink.set(Sink::new(move |_, _| *counted.lock().unwrap() += 1)).unwrap();
        let (adopted, profile) = board.engine.adopt_owner_profile(&owner, &device).unwrap();
        assert!(adopted);
        assert_eq!(profile.name, "Ada from the laptop");
        assert_eq!(*got.lock().unwrap(), 1);

        // After a set, a second device's copy changes nothing and is answered the server's.
        let set = board.engine.set_owner_profile(&owner, &json!({ "name": "Ada Byron", "avatar": null })).unwrap();
        let (adopted, profile) = board.engine.adopt_owner_profile(&owner, &device).unwrap();
        assert_eq!((adopted, profile), (false, set));

        // After a clear, the empty profile stands, across a restart too.
        board.engine.set_owner_profile(&owner, &json!({ "name": "", "avatar": null })).unwrap();
        assert_eq!(board.engine.adopt_owner_profile(&owner, &device).unwrap(), (false, Profile::default()));
        let reopened = Engine::open(&board.dir, scratch::owner()).unwrap();
        assert_eq!(reopened.adopt_owner_profile(&owner, &device).unwrap(), (false, Profile::default()));
        assert_eq!(reopened.owner_profile(), Profile::default());
    }

    #[test]
    fn a_clear_on_a_new_server_still_counts_as_set() {
        let board = scratch::open();
        let owner = board.user();
        board.engine.set_owner_profile(&owner, &json!({ "name": "", "avatar": null })).unwrap();
        let device = json!({ "name": "Stale", "avatar": null });
        assert_eq!(board.engine.adopt_owner_profile(&owner, &device).unwrap(), (false, Profile::default()));
        let reopened = Engine::open(&board.dir, scratch::owner()).unwrap();
        assert_eq!(reopened.adopt_owner_profile(&owner, &device).unwrap(), (false, Profile::default()));
    }

    #[cfg(unix)]
    #[test]
    fn a_clear_over_an_unreadable_file_writes_and_stays_cleared_once_readable() {
        use std::os::unix::fs::PermissionsExt;
        let board = scratch::open();
        let owner = board.user();
        let path = board.dir.join(FILE);
        board.engine.set_owner_profile(&owner, &json!({ "name": "Ada Byron", "avatar": png(16, 16) })).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o000)).unwrap();
        if std::fs::read(&path).is_ok() {
            return; // Root reads through any mode, so there is nothing to test.
        }

        let reopened = Engine::open(&board.dir, scratch::owner()).unwrap();
        assert_eq!(reopened.owner_profile(), Profile::default());
        let device = json!({ "name": "Stale", "avatar": null });
        assert_eq!(reopened.adopt_owner_profile(&owner, &device).unwrap(), (false, Profile::default()));

        // Equal to what the unreadable file reads as, and written all the same.
        assert_eq!(reopened.set_owner_profile(&owner, &json!({ "name": "", "avatar": null })).unwrap(), Profile::default());
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        let restarted = Engine::open(&board.dir, scratch::owner()).unwrap();
        assert_eq!(restarted.owner_profile(), Profile::default());
        assert_eq!(restarted.adopt_owner_profile(&owner, &device).unwrap(), (false, Profile::default()));
    }

    #[test]
    fn a_corrupt_file_refuses_adopting_and_takes_a_save() {
        let board = scratch::open();
        let owner = board.user();
        std::fs::create_dir_all(&board.dir).unwrap();
        std::fs::write(board.dir.join(FILE), b"{ not json").unwrap();
        let reopened = Engine::open(&board.dir, scratch::owner()).unwrap();
        assert_eq!(reopened.owner_profile(), Profile::default());
        assert!(!reopened.adopt_owner_profile(&owner, &json!({ "name": "Stale", "avatar": null })).unwrap().0);
        reopened.set_owner_profile(&owner, &json!({ "name": "", "avatar": null })).unwrap();
        assert_eq!(Stored::load(&board.dir), Stored::Set(Profile::default()));
    }

    #[test]
    fn of_two_racing_adopts_exactly_one_lands() {
        for _ in 0..20 {
            let board = scratch::open();
            let owner = board.user();
            let barrier = std::sync::Barrier::new(2);
            let results: Vec<(bool, Profile)> = std::thread::scope(|scope| {
                let runs: Vec<_> = ["Ada on the Mac", "Ada on the web"]
                    .into_iter()
                    .map(|name| {
                        let (engine, owner, barrier) = (&board.engine, &owner, &barrier);
                        scope.spawn(move || {
                            barrier.wait();
                            engine.adopt_owner_profile(owner, &json!({ "name": name, "avatar": null })).unwrap()
                        })
                    })
                    .collect();
                runs.into_iter().map(|run| run.join().unwrap()).collect()
            });
            assert_eq!(results.iter().filter(|(adopted, _)| *adopted).count(), 1, "{results:?}");
            let winner = board.engine.owner_profile();
            assert!(results.iter().all(|(_, profile)| *profile == winner), "{results:?}");
            assert_eq!(Engine::open(&board.dir, scratch::owner()).unwrap().owner_profile(), winner);
        }
    }

    #[test]
    fn adopting_takes_the_owner_acting_directly_and_a_valid_profile() {
        let board = scratch::open();
        let device = json!({ "name": "Mallory", "avatar": null });
        let atom = Caller::new(scratch::owner(), Some("buildie".into()));
        let guest = Caller::new(Principal::guest("Bea").unwrap(), None);
        let mut narrowed = board.user();
        narrowed.can = Some(crate::board::access::parse_can(&json!({ "*": "all" })).unwrap());
        for caller in [atom, guest, narrowed] {
            assert_eq!(board.engine.adopt_owner_profile(&caller, &device).unwrap_err().status, 403);
        }
        let whole = png_bytes(32, 32, true);
        let cut = json!({ "name": "Ada", "avatar": url(&whole[..whole.len() / 2]) });
        assert_eq!(board.engine.adopt_owner_profile(&board.user(), &cut).unwrap_err().message, "avatar: not a PNG image");
        let long = json!({ "name": "a".repeat(MAX_NAME + 1), "avatar": null });
        assert_eq!(board.engine.adopt_owner_profile(&board.user(), &long).unwrap_err().status, 400);
        assert!(!board.dir.join(FILE).exists());
        assert!(board.engine.adopt_owner_profile(&board.user(), &json!({ "name": "Ada", "avatar": null })).unwrap().0);
    }

    #[test]
    fn an_atom_a_guest_and_a_narrowed_token_cannot_set_it() {
        let board = scratch::open();
        let body = json!({ "name": "Mallory", "avatar": null });
        let atom = Caller::new(scratch::owner(), Some("buildie".into()));
        let guest = Caller::new(Principal::guest("Bea").unwrap(), None);
        let mut narrowed = board.user();
        narrowed.can = Some(crate::board::access::parse_can(&json!({ "*": "all" })).unwrap());
        for caller in [atom, guest, narrowed] {
            assert_eq!(board.engine.set_owner_profile(&caller, &body).unwrap_err().status, 403);
        }
        assert_eq!(board.engine.owner_profile(), Profile::default());
    }
}
