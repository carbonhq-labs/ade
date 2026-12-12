import { IS_WINDOWS_DESKTOP } from "@/lib/platform";
import { LOCAL, type ServerId } from "@/lib/transport";
import type { Harness } from "@/types/events";

/// fx has no native Windows build; remote projects keep their server's agents.
export function supportsAgent(harness: Harness, server: ServerId = LOCAL): boolean {
  return !(IS_WINDOWS_DESKTOP && server === LOCAL && harness === "fx");
}
