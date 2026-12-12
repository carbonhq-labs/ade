import { createContext, useContext } from "react";

import ProfileAvatar from "@/components/profile/ProfileAvatar";
import type { BoardOwner } from "@/lib/board/types";

/// The overview's `owner`, provided once at the app's root so every Board
/// surface draws the user from the same, live profile.
export const BoardOwnerContext = createContext<BoardOwner | undefined>(undefined);

export function useBoardOwner(): BoardOwner | undefined {
  return useContext(BoardOwnerContext);
}

/** The owner's photo, or their initials on a fill derived from their name. */
export function BoardOwnerAvatar({ owner, size, label }: { owner: BoardOwner; size: number; label?: string }) {
  return <ProfileAvatar name={owner.name} avatar={owner.avatar} size={size} label={label} />;
}
