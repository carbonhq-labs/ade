use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Modifier {
    Control,
    Alt,
    Windows,
}

impl Modifier {
    pub fn matches(self, vk: u32) -> bool {
        match self {
            Self::Control => matches!(vk, 0x11 | 0xa2 | 0xa3),
            Self::Alt => matches!(vk, 0x12 | 0xa4 | 0xa5),
            Self::Windows => matches!(vk, 0x5b | 0x5c),
        }
    }
}

#[derive(Default)]
pub struct Tap {
    down: Option<(u32, Instant)>,
    last: Option<Instant>,
}

impl Tap {
    pub fn clean_release(&self, vk: u32, now: Instant) -> bool {
        self.down.is_some_and(|(pressed, at)| {
            pressed == vk && now.duration_since(at) <= Duration::from_millis(450)
        })
    }

    /// A chord, repeat or long hold must never become an Island tap on release.
    pub fn key(
        &mut self,
        modifier: Option<Modifier>,
        vk: u32,
        down: bool,
        double: bool,
        now: Instant,
    ) -> bool {
        if !modifier.is_some_and(|m| m.matches(vk)) {
            if down {
                self.down = None;
                self.last = None;
            }
            return false;
        }
        if down {
            if self.down.is_none() {
                self.down = Some((vk, now));
            }
            return false;
        }
        let Some((pressed, at)) = self.down.take() else {
            return false;
        };
        if pressed != vk || now.duration_since(at) > Duration::from_millis(450) {
            self.last = None;
            return false;
        }
        if !double {
            return true;
        }
        if self
            .last
            .take()
            .is_some_and(|last| now.duration_since(last) < Duration::from_millis(450))
        {
            return true;
        }
        self.last = Some(now);
        false
    }

    pub fn cancel(&mut self) {
        self.down = None;
        self.last = None;
    }
}

/// Keep the persisted Carbon key codes shared with the Mac capture picker.
pub fn capture_chord(value: &str) -> Option<(u32, u32)> {
    let (key, mask) = value.split_once(' ')?;
    let key: u32 = key.parse().ok()?;
    let mask: u32 = mask.parse().ok()?;
    let vk = match key {
        0 => 0x41,
        1 => 0x53,
        2 => 0x44,
        3 => 0x46,
        4 => 0x48,
        5 => 0x47,
        6 => 0x5a,
        7 => 0x58,
        8 => 0x43,
        9 => 0x56,
        11 => 0x42,
        12 => 0x51,
        13 => 0x57,
        14 => 0x45,
        15 => 0x52,
        16 => 0x59,
        17 => 0x54,
        18 => 0x31,
        19 => 0x32,
        20 => 0x33,
        21 => 0x34,
        22 => 0x36,
        23 => 0x35,
        24 => 0xbb,
        25 => 0x39,
        26 => 0x37,
        27 => 0xbd,
        28 => 0x38,
        29 => 0x30,
        30 => 0xdd,
        31 => 0x4f,
        32 => 0x55,
        33 => 0xdb,
        34 => 0x49,
        35 => 0x50,
        37 => 0x4c,
        38 => 0x4a,
        39 => 0xde,
        40 => 0x4b,
        41 => 0xba,
        42 => 0xdc,
        43 => 0xbc,
        44 => 0xbf,
        45 => 0x4e,
        46 => 0x4d,
        47 => 0xbe,
        49 => 0x20,
        50 => 0xc0,
        122 => 0x70,
        120 => 0x71,
        99 => 0x72,
        118 => 0x73,
        96 => 0x74,
        97 => 0x75,
        98 => 0x76,
        100 => 0x77,
        101 => 0x78,
        109 => 0x79,
        103 => 0x7a,
        111 => 0x7b,
        _ => return None,
    };
    if mask & !(256 | 512 | 2048 | 4096) != 0 || mask & (256 | 2048 | 4096) == 0 {
        return None;
    }
    let mods = u32::from(mask & 2048 != 0)
        | (u32::from(mask & 4096 != 0) << 1)
        | (u32::from(mask & 512 != 0) << 2)
        | (u32::from(mask & 256 != 0) << 3);
    Some((mods, vk))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn modifier_chords_and_long_holds_do_not_open_the_panel() {
        let mut tap = Tap::default();
        let at = Instant::now();
        let ctrl = Some(Modifier::Control);
        assert!(!tap.key(ctrl, 0xa2, true, false, at));
        assert!(!tap.key(ctrl, 0x43, true, false, at));
        assert!(!tap.key(ctrl, 0xa2, false, false, at));
        tap.key(ctrl, 0xa2, true, false, at);
        assert!(!tap.key(ctrl, 0xa2, false, false, at + Duration::from_secs(1)));
        tap.key(ctrl, 0xa2, true, false, at);
        assert!(tap.key(ctrl, 0xa2, false, false, at + Duration::from_millis(90)));
    }

    #[test]
    fn double_tap_waits_for_a_second_clean_tap() {
        let mut tap = Tap::default();
        let at = Instant::now();
        let alt = Some(Modifier::Alt);
        tap.key(alt, 0xa4, true, true, at);
        assert!(!tap.key(alt, 0xa4, false, true, at));
        tap.key(alt, 0xa4, true, true, at + Duration::from_millis(100));
        assert!(tap.key(alt, 0xa4, false, true, at + Duration::from_millis(150)));
    }

    #[test]
    fn translates_shared_capture_picks_and_refuses_unmodified_keys() {
        assert_eq!(capture_chord("19 768"), Some((12, 0x32)));
        assert_eq!(capture_chord("19 4608"), Some((6, 0x32)));
        assert_eq!(capture_chord("none"), None);
        assert_eq!(capture_chord("0 512"), None);
        assert_eq!(capture_chord("999 256"), None);
        assert_eq!(capture_chord("0 257"), None);
    }
}
