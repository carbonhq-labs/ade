import { useEffect } from "react";

import { readAttachments } from "@/hooks/useAttachments";
import { useServers } from "@/lib/servers";
import { LOCAL, type ServerId } from "@/lib/transport";
import { keepUploading } from "@/lib/uploads";
import { uploadsNow } from "@/lib/wake";
import type { Attachment } from "@/types/events";

/// A remote session cannot read a path on this Mac, so whatever is pinned for
/// one goes over at once, however it arrived — drop, paste, picker, a draft
/// reopened or a cancelled prompt handed back. A machine that wakes on start
/// is the exception while it sleeps: its uploads start once it answers, and a
/// send wakes it and uploads whatever is still waiting.
export function useEagerUploads(server: ServerId, attachKey: string | null, attachments: Attachment[]) {
  const info = useServers().find((s) => s.id === server);
  const now = server !== LOCAL && uploadsNow(info);
  useEffect(
    () => (now ? keepUploading(server, () => readAttachments(attachKey)) : undefined),
    // `attachments` only to start what was just pinned; the list is read live.
    [now, server, attachKey, attachments],
  );
}
