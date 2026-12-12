import type { BoardOwner } from "./types";

/// A claim names its actor by principal id, `local:user:<handle>` for the
/// owner and `…+<profile>` for one of their Atoms.
export function isOwnerActor(actor: string, owner: BoardOwner | undefined): boolean {
  return !!owner && !actor.includes("+") && actor.split(":").at(-1) === owner.handle;
}

/** Whether a mention in a message's text, `@handle`, names the owner. */
export function isOwnerMention(text: string, owner: BoardOwner | undefined): boolean {
  return !!owner && text.toLowerCase() === `@${owner.handle}`.toLowerCase();
}
