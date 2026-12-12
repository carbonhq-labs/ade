import type { Atom } from "./types";

/// The favorites grid's size, which the server also enforces (`FAVORITES_MAX`).
export const FAVORITES_MAX = 24;
export const FAVORITES_FULL = `Favorites are full (${FAVORITES_MAX})`;

/// One move as `atom_move` takes it: the side the Atom ends on, and the Atom
/// it lands in front of there, or `null` for last.
export type AtomMove = { id: string; favorite: boolean; before: string | null };

type Placed = Pick<Atom, "id" | "favorite">;

/// The server's `place`, run locally so a move draws before its write answers.
/// A refused move (a 25th favorite, an unknown id) answers the list unchanged.
export function applyMove<T extends Placed>(atoms: readonly T[], move: AtomMove): readonly T[] {
  const from = atoms.findIndex((a) => a.id === move.id);
  if (from < 0) return atoms;
  if (move.favorite && !atoms[from].favorite && favoritesFull(atoms)) return atoms;
  const rest = atoms.filter((_, i) => i !== from);
  const moved = { ...atoms[from], favorite: move.favorite };
  let at = rest.findIndex((a) => a.id === move.before && a.favorite === move.favorite);
  if (at < 0) {
    at = rest.length;
    for (let i = rest.length - 1; i >= 0; i--) if (rest[i].favorite === move.favorite) {
      at = i + 1;
      break;
    }
  }
  return [...rest.slice(0, at), moved, ...rest.slice(at)];
}

export function favoritesFull(atoms: readonly Placed[]): boolean {
  return atoms.filter((a) => a.favorite).length >= FAVORITES_MAX;
}

/// Whether a move changes anything: dropping an Atom in front of itself, or in
/// front of the Atom already after it, leaves the order as it was.
export function changesOrder(atoms: readonly Placed[], move: AtomMove): boolean {
  const next = applyMove(atoms, move);
  return next !== atoms && next.map(key).join() !== atoms.map(key).join();
}

const key = (a: Placed) => `${a.id}:${a.favorite ? 1 : 0}`;

/// Move up or down one place within the Atom's own side, among `shown` — the
/// Atoms on screen, so a search moves past what the reader can see. `null` at
/// either end.
export function stepMove(shown: readonly Placed[], id: string, delta: -1 | 1): AtomMove | null {
  const atom = shown.find((a) => a.id === id);
  if (!atom) return null;
  const side = shown.filter((a) => a.favorite === atom.favorite);
  const i = side.indexOf(atom);
  const to = i + delta;
  if (to < 0 || to >= side.length) return null;
  // In front of the Atom it passes going up; in front of the one after that going down.
  const before = delta < 0 ? side[to].id : (side[to + 1]?.id ?? null);
  return { id, favorite: atom.favorite, before };
}

/// Add to favorites lands last in the grid, and Remove first in the list, so
/// either one crosses the line between the two and stays in sight.
export function favoriteMove(atoms: readonly Placed[], id: string, favorite: boolean): AtomMove {
  const firstListed = atoms.find((a) => !a.favorite && a.id !== id);
  return { id, favorite, before: favorite ? null : (firstListed?.id ?? null) };
}

/// Favorites a client kept locally before the server held them, in the order
/// the grid drew them, which was the inventory's.
export function legacyFavorites(atoms: readonly Placed[], local: readonly string[]): string[] {
  const kept = new Set(local);
  return atoms.filter((a) => kept.has(a.id)).map((a) => a.id);
}

/// The sentence a screen reader hears once a move lands.
export function moveAnnouncement(atoms: readonly (Placed & { name: string })[], id: string, wasFavorite: boolean): string {
  const atom = atoms.find((a) => a.id === id);
  if (!atom) return "";
  const side = atoms.filter((a) => a.favorite === atom.favorite);
  const where = `${side.indexOf(atom) + 1} of ${side.length}`;
  if (atom.favorite !== wasFavorite)
    return atom.favorite ? `${atom.name} added to favorites, position ${where}.` : `${atom.name} removed from favorites, position ${where} in the list.`;
  return `${atom.name} moved to position ${where} in ${atom.favorite ? "favorites" : "the list"}.`;
}

export type MoveResult = { ok: boolean; message: string };

/// Sends a move and answers what the reader should hear: where the Atom
/// landed, or why it didn't. Shared by the sidebar and the profile, so a
/// refusal from either reads the same. `send` is called before the first
/// await, so its optimistic draw lands in the same frame as the action.
export async function sendMove(
  atoms: readonly (Placed & { name: string })[],
  move: AtomMove,
  send: (move: AtomMove) => Promise<unknown>,
): Promise<MoveResult> {
  const atom = atoms.find((a) => a.id === move.id);
  if (!atom) return { ok: false, message: "That Atom no longer exists." };
  const next = applyMove(atoms, move);
  if (next === atoms) return { ok: false, message: fullRefusal(atom.name) };
  try {
    await send(move);
    return { ok: true, message: moveAnnouncement(next, move.id, atom.favorite) };
  } catch (e) {
    const said = String(e).replace(/^Error: /, "");
    // Another client took the last place since this one last read.
    return { ok: false, message: said.startsWith(FAVORITES_FULL) ? fullRefusal(atom.name) : said };
  }
}

export const fullRefusal = (name: string) => `${FAVORITES_FULL}. ${name} stays in the list.`;

/// The profile's Add to or Remove from favorites, through the same feedback.
export function toggleFavorite(
  atoms: readonly (Placed & { name: string })[],
  atom: Placed,
  send: (move: AtomMove) => Promise<unknown>,
): Promise<MoveResult> {
  return sendMove(atoms, favoriteMove(atoms, atom.id, !atom.favorite), send);
}
