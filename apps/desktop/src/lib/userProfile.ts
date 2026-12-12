import { readLocalStorage } from "@/hooks/useLocalStorage";
import { invoke, LOCAL } from "@/lib/transport";

export type UserProfile = { name: string; avatar: string | null };

const KEY = "carbon.user-profile";
export const MAX_PROFILE_NAME_LENGTH = 80;
const DEFAULT_PROFILE: UserProfile = { name: "", avatar: null };
const PNG = "data:image/png;base64,";

function asProfile(saved: unknown): UserProfile {
  if (!saved || typeof saved !== "object") return DEFAULT_PROFILE;
  const name = "name" in saved && typeof saved.name === "string" ? saved.name : "";
  const avatar = "avatar" in saved && typeof saved.avatar === "string" &&
    saved.avatar.startsWith(PNG) ? saved.avatar : null;
  return { name, avatar };
}

/** The profile cached on this device: what the rail shows before the server answers. */
export function readUserProfile(): UserProfile {
  return asProfile(readLocalStorage<unknown>(KEY, null));
}

/// Best effort: the server holds the profile, and a full or refused local
/// storage must never turn a save the server accepted into a failure.
/// Answers whether the cache took it.
export function saveUserProfile(profile: UserProfile): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(profile));
    return true;
  } catch {
    return false;
  }
}

export function isEmptyProfile(profile: UserProfile): boolean {
  return !profile.name.trim() && !profile.avatar;
}

export function sameProfile(a: UserProfile, b: UserProfile): boolean {
  return a.name === b.name && a.avatar === b.avatar;
}

/** The Board owner's profile as the Carbon server keeps it; `name` is "" when unset. */
export async function fetchOwnerProfile(): Promise<UserProfile> {
  return asProfile(await invoke<unknown>("board_owner_profile", undefined, LOCAL));
}

/** Saves the profile on the Carbon server, which answers with what it kept (name trimmed). */
export async function setOwnerProfile(profile: UserProfile): Promise<UserProfile> {
  return asProfile(await invoke<unknown>("board_owner_profile_set", { name: profile.name, avatar: profile.avatar }, LOCAL));
}

/** Hands the server this device's profile, which keeps it only if no profile
 * was ever set there (a clear counts as set). Answers whether it was kept. */
export async function adoptOwnerProfile(profile: UserProfile): Promise<boolean> {
  const reply = await invoke<{ adopted?: boolean } | null>(
    "board_owner_profile_adopt", { name: profile.name, avatar: profile.avatar }, LOCAL);
  return reply?.adopted === true;
}

/// The server refused the profile itself: every such refusal names the field.
const refusedProfile = (reason: unknown) => /\b(name|avatar): /.test(String(reason));

/// A first read of the server's profile. A device holding a profile offers it
/// first through adopt, so a migration can never overwrite a newer save from
/// another client or bring back a profile cleared there. The answer is always
/// read back raw, offer or not: adopt's `owner` is the overview's, whose name
/// falls back to the login, and a failed offer must not hide the server's
/// profile. `offered` is false only where offering again could still work, so
/// a profile the server refused as invalid is never offered twice. Writes no
/// cache: the caller decides whether the answer is still current.
export async function syncOwnerProfile(): Promise<{ profile: UserProfile; offered: boolean }> {
  const cached = readUserProfile();
  let offered = true;
  if (!isEmptyProfile(cached)) {
    try {
      await adoptOwnerProfile(cached);
    } catch (reason) {
      offered = refusedProfile(reason);
    }
  }
  return { profile: await fetchOwnerProfile(), offered };
}
