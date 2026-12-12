import type { UpdateChannel } from "@/types/events";

/// The manifest every update check reads. Beta until a stable release exists,
/// since a reader on stable would never be offered anything.
export const UPDATE_CHANNEL: UpdateChannel = "beta";
