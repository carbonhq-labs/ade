//! The owner's order of Board channels in the sidebar, kept in `<home>/board/order.json`
//! beside the read positions, so every client of the server draws the same list.

use super::{
    archive::owner_only,
    engine::{archived_error, Answer, BoardError, Caller, Engine, State},
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Default, Deserialize, Serialize)]
pub(super) struct Order {
    /// The log's head when saved. A channel made, archived or restored after it is no
    /// longer the one its entry placed, so archiving and purging take a channel out of
    /// the order without a write here that a crash could skip.
    at: u64,
    channels: Vec<String>,
}

impl Order {
    /// The saved order, or `None` when nothing was ever moved. A file that no longer parses
    /// counts as none, so the next move replaces it; one that can't be read is an error,
    /// so a move never overwrites an order it merely failed to read.
    fn load(engine: &Engine) -> Answer<Option<Self>> {
        match std::fs::read(engine.dir.join("order.json")) {
            Ok(bytes) => Ok(serde_json::from_slice(&bytes)
                .inspect_err(|e| eprintln!("[board] order.json doesn't parse, so channels list by path: {e}"))
                .ok()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(BoardError::io(error)),
        }
    }

    /// The saved order for the overview, which lists by path rather than fail on it.
    pub(super) fn read(engine: &Engine) -> Option<Self> {
        Self::load(engine)
            .inspect_err(|e| eprintln!("[board] reading order.json: {}", e.message))
            .ok()
            .flatten()
    }

    fn save(&self, engine: &Engine) -> Answer<()> {
        let bytes = serde_json::to_vec(self).map_err(BoardError::io)?;
        crate::store::write_private_atomic(&engine.dir.join("order.json"), &bytes).map_err(BoardError::io)
    }

    /// Saved paths still placing the live channel they were saved for, in order.
    fn placed<'a>(&'a self, state: &'a State) -> impl Iterator<Item = &'a String> + 'a {
        self.channels
            .iter()
            .filter(move |path| state.channels.get(*path).is_some_and(|c| c.archived.is_none() && c.since <= self.at))
    }
}

/// The sidebar's order: Atom channels last, and among the rest the placed ones in their
/// saved order, then the others. With no saved order the others keep path order, a
/// restored one after them. Once an order is saved, every other channel was made or
/// restored since, even where none of its places is left, so they go oldest first and a
/// new one lands last. Archived channels are listed apart, keep no place and sort by path.
pub(super) struct Sidebar<'a> {
    state: &'a State,
    saved: bool,
    ranks: HashMap<&'a str, usize>,
}

impl<'a> Sidebar<'a> {
    pub(super) fn new(state: &'a State, order: Option<&'a Order>) -> Self {
        let ranks = order.into_iter().flat_map(|o| o.placed(state)).enumerate().map(|(rank, path)| (path.as_str(), rank)).collect();
        Self { state, saved: order.is_some(), ranks }
    }

    pub(super) fn key<'p>(&self, path: &'p str, atom: bool) -> (bool, usize, u64, &'p str) {
        let channel = self.state.channels.get(path);
        if atom || channel.is_none_or(|c| c.archived.is_some()) {
            return (atom, usize::MAX, 0, path);
        }
        let rank = self.ranks.get(path).copied().unwrap_or(usize::MAX);
        let after = channel.map_or(0, |c| if self.saved { c.since } else { c.restored });
        (false, rank, after, path)
    }

    fn placed(&self, path: &str) -> bool {
        self.ranks.contains_key(path)
    }
}

impl Engine {
    /// Moves `path` to sit just before `before` among the channels the owner can reorder,
    /// or last when `before` is absent, gone, archived or an Atom's own channel. A move
    /// names its place by a neighbour, as an Atom's does, so two clients' moves both land.
    /// Reached through `archive::move_channel`, which reads `atom_channels` in its turn.
    pub(super) fn move_channel(&self, caller: &Caller, path: &str, before: Option<&str>, atom_channels: &HashSet<&str>) -> Answer<()> {
        owner_only(caller, "reorder")?;
        let state = self.lock();
        let channel = state
            .channels
            .get(path)
            .ok_or_else(|| BoardError::not_found("channel_not_found", format!("no channel {path}")))?;
        if channel.archived.is_some() {
            return Err(archived_error(path));
        }
        if atom_channels.contains(path) {
            return Err(BoardError::conflict("atom_channel", format!("{path} is an Atom's own channel, which keeps its place.")));
        }
        let movable = |p: &str| state.channels.get(p).is_some_and(|c| c.archived.is_none()) && !atom_channels.contains(p);
        let saved = Order::load(self)?;
        let sidebar = Sidebar::new(&state, saved.as_ref());
        // Every channel is placed from now on, so the list never again depends on path order.
        let mut unplaced: Vec<&str> = state
            .channels
            .keys()
            .map(String::as_str)
            .filter(|p| movable(p) && !sidebar.placed(p))
            .collect();
        unplaced.sort_by_key(|p| sidebar.key(p, false));
        let mut channels: Vec<String> = saved.iter().flat_map(|o| o.placed(&state)).filter(|p| movable(p)).cloned().chain(unplaced.into_iter().map(str::to_owned)).collect();
        channels.retain(|p| p != path);
        let at = before
            .filter(|b| movable(b))
            .and_then(|b| channels.iter().position(|p| p == b))
            .unwrap_or(channels.len());
        channels.insert(at, path.to_owned());
        Order { at: state.head(), channels }.save(self)?;
        drop(state);
        self.changed([]);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::board::scratch;

    fn moved(board: &scratch::Scratch, path: &str, before: Option<&str>) {
        board.engine.move_channel(&board.user(), path, before, &HashSet::new()).unwrap();
    }

    /// The sidebar's live channels as the overview lists them.
    fn listed(engine: &Engine, atoms: &HashSet<&str>) -> Vec<String> {
        let state = engine.lock();
        let saved = Order::load(engine).unwrap();
        let sidebar = Sidebar::new(&state, saved.as_ref());
        let mut paths: Vec<&str> = state.channels.keys().map(String::as_str).filter(|p| !state.archived(p)).collect();
        paths.sort_by_key(|p| sidebar.key(p, atoms.contains(p)));
        paths.into_iter().map(str::to_owned).collect()
    }

    fn order(engine: &Engine) -> Vec<String> {
        listed(engine, &HashSet::new())
    }

    fn board_with(paths: &[&str]) -> scratch::Scratch {
        let board = scratch::open();
        for path in paths {
            board.say(path, "hello");
        }
        board
    }

    #[test]
    fn a_move_lands_before_its_anchor_or_last() {
        let board = board_with(&["alpha", "bravo", "charlie", "delta"]);
        assert_eq!(order(&board.engine), ["alpha", "bravo", "charlie", "delta"], "never placed keeps path order");
        moved(&board, "delta", Some("bravo"));
        assert_eq!(order(&board.engine), ["alpha", "delta", "bravo", "charlie"]);
        moved(&board, "alpha", None);
        assert_eq!(order(&board.engine), ["delta", "bravo", "charlie", "alpha"]);
        moved(&board, "charlie", Some("delta"));
        assert_eq!(order(&board.engine), ["charlie", "delta", "bravo", "alpha"]);
    }

    #[test]
    fn a_stale_archived_or_atom_anchor_means_last() {
        let board = board_with(&["alpha", "bravo", "charlie", "atoms/buildie"]);
        let atoms: HashSet<&str> = ["atoms/buildie"].into();
        moved(&board, "alpha", Some("nowhere"));
        assert_eq!(order(&board.engine), ["atoms/buildie", "bravo", "charlie", "alpha"]);
        board.engine.archive_channel(&board.user(), "charlie").unwrap();
        board.engine.move_channel(&board.user(), "bravo", Some("charlie"), &atoms).unwrap();
        board.engine.move_channel(&board.user(), "bravo", Some("atoms/buildie"), &atoms).unwrap();
        assert_eq!(listed(&board.engine, &atoms), ["alpha", "bravo", "atoms/buildie"], "Atom channels stay after the rest");
        let refused = board.engine.move_channel(&board.user(), "atoms/buildie", Some("alpha"), &atoms).unwrap_err();
        assert_eq!((refused.status, refused.code.as_str()), (409, "atom_channel"));
        let refused = board.engine.move_channel(&board.user(), "charlie", None, &atoms).unwrap_err();
        assert_eq!((refused.status, refused.code.as_str()), (409, "channel_archived"));
        assert_eq!(board.engine.move_channel(&board.user(), "nowhere", None, &atoms).unwrap_err().status, 404);
    }

    #[test]
    fn a_channel_made_after_a_move_lands_last() {
        let board = board_with(&["bravo", "charlie"]);
        moved(&board, "bravo", None);
        board.say("zulu", "new");
        board.say("alpha", "newer");
        assert_eq!(order(&board.engine), ["charlie", "bravo", "zulu", "alpha"]);
        moved(&board, "zulu", Some("charlie"));
        assert_eq!(order(&board.engine), ["zulu", "charlie", "bravo", "alpha"], "placing one places the newcomers too");
    }

    #[test]
    fn the_order_survives_a_restart() {
        let board = board_with(&["alpha", "bravo", "charlie"]);
        moved(&board, "charlie", Some("alpha"));
        let reopened = Engine::open(&board.dir, scratch::owner()).unwrap();
        assert_eq!(order(&reopened), ["charlie", "alpha", "bravo"]);
    }

    #[test]
    fn only_the_owner_acting_directly_reorders() {
        let board = board_with(&["alpha", "bravo"]);
        for profile in ["buildie", "carbon"] {
            let atom = Caller::new(scratch::owner(), Some(profile.into()));
            let refused = board.engine.move_channel(&atom, "bravo", Some("alpha"), &HashSet::new()).unwrap_err();
            assert_eq!(refused.status, 403, "{profile} writes for the owner, it isn't the owner");
        }
        assert_eq!(order(&board.engine), ["alpha", "bravo"]);
        assert!(!board.dir.join("order.json").exists());
    }

    #[test]
    fn archiving_drops_the_place_so_restore_and_a_purged_path_land_last() {
        let board = board_with(&["alpha", "bravo", "charlie", "delta"]);
        moved(&board, "charlie", Some("alpha"));
        assert_eq!(order(&board.engine), ["charlie", "alpha", "bravo", "delta"]);
        board.engine.archive_channel(&board.user(), "charlie").unwrap();
        assert_eq!(order(&board.engine), ["alpha", "bravo", "delta"]);
        board.engine.restore_channel(&board.user(), "charlie").unwrap();
        assert_eq!(order(&board.engine), ["alpha", "bravo", "delta", "charlie"], "restored lands last");
        moved(&board, "delta", Some("alpha"));
        assert_eq!(order(&board.engine), ["delta", "alpha", "bravo", "charlie"]);

        board.engine.archive_channel(&board.user(), "alpha").unwrap();
        moved(&board, "bravo", Some("delta"));
        assert_eq!(saved(&board), ["bravo", "delta", "charlie"], "an archived channel is out of the file");
        board.engine.archive_channel(&board.user(), "bravo").unwrap();
        board.engine.delete_channel(&board.user(), "bravo").unwrap();
        board.say("bravo", "made again");
        board.engine.restore_channel(&board.user(), "alpha").unwrap();
        assert_eq!(order(&board.engine), ["delta", "charlie", "bravo", "alpha"], "a purged path made again is new");
        let reopened = Engine::open(&board.dir, scratch::owner()).unwrap();
        assert_eq!(order(&reopened), ["delta", "charlie", "bravo", "alpha"]);
        moved(&board, "charlie", None);
        assert_eq!(saved(&board), ["delta", "bravo", "alpha", "charlie"]);
    }

    #[test]
    fn a_restore_lands_last_with_every_saved_place_gone_or_none_saved() {
        let board = board_with(&["alpha", "bravo"]);
        moved(&board, "alpha", None);
        board.engine.archive_channel(&board.user(), "alpha").unwrap();
        board.engine.archive_channel(&board.user(), "bravo").unwrap();
        board.say("zulu", "new");
        board.engine.restore_channel(&board.user(), "alpha").unwrap();
        assert_eq!(order(&board.engine), ["zulu", "alpha"], "a saved order with no place left still puts the restore last");

        let fresh = board_with(&["alpha", "bravo", "charlie"]);
        fresh.engine.archive_channel(&fresh.user(), "alpha").unwrap();
        fresh.engine.restore_channel(&fresh.user(), "alpha").unwrap();
        fresh.say("zulu", "new");
        assert_eq!(order(&fresh.engine), ["bravo", "charlie", "zulu", "alpha"], "never moved: path order, the restore after it");
    }

    fn saved(board: &scratch::Scratch) -> Vec<String> {
        Order::load(&board.engine).unwrap().unwrap().channels
    }
}
