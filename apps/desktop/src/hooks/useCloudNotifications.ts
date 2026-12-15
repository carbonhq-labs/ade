import { useLayoutEffect, useRef, type RefObject } from "react";
import { dismissNotice, pushNotice } from "@/hooks/useNotices";
import { isWindowFocused } from "@/lib/focus";
import { notifyOS } from "@/lib/notify";
import { openCloudUpdate, updateMachine } from "@/lib/openCloudUpdate";
import { playNotification } from "@/lib/sound";
import { taskPreferences } from "@/lib/taskPreferences";
import { useCloudAccount, type CloudUpdate } from "@/lib/workspaceCloud";

const prefix = "cloud-update:";
type Activation = { item: CloudUpdate; expires: number };
type Scope = { workspace: string; user: string; cursor: number; pending: Map<string, Activation> };

export function useCloudNotifications(navGen: RefObject<number>, visibleTask?: string) {
  const { overview, w } = useCloudAccount();
  const user = overview?.user.id;
  const feed = overview?.taskActivity && w?.plan ? w.feed : undefined;
  const scope = useRef<Scope | null>(null);

  useLayoutEffect(() => () => {
    if (!scope.current) return;
    for (const id of scope.current.pending.keys()) dismissNotice(id);
    scope.current = null;
  }, [user, w?.id, !!feed]);

  useLayoutEffect(() => {
    if (!user || !w || !feed) return;
    if (!scope.current) {
      scope.current = { workspace: w.id, user, cursor: feed.cursor, pending: new Map() };
      return;
    }
    const { cursor, pending } = scope.current;
    const focused = isWindowFocused();
    for (const [id, { item, expires }] of pending) {
      const displaced = feed.latest.length === 12 && item.id < feed.latest[11].id;
      if (!updateMachine(w, item) || expires <= Date.now() ||
        (!displaced && !feed.latest.some(row => row.id === item.id && row.unread))) {
        dismissNotice(id);
        pending.delete(id);
      } else if (focused && item.machine === visibleTask) dismissNotice(id);
    }
    if (feed.cursor <= cursor) return;
    scope.current.cursor = feed.cursor;
    const prefs = taskPreferences();
    if (!prefs.remote || !(focused ? prefs.inApp : prefs.desktop)) return;
    const fresh = feed.latest.filter(item =>
      item.id > cursor && item.unread && item.alert && (item.alert === "asking" ? prefs.asking : prefs.completed)
      && (!focused || item.machine !== visibleTask) && updateMachine(w, item));
    const item = fresh[0];
    if (!item) return;
    const kind = item.alert === "asking" ? "asking" : "completed";
    const label = item.label + (fresh.length > 1 ? ` and ${fresh.length - 1} more` : "");
    const sessionId = prefix + crypto.randomUUID();
    pending.set(sessionId, { item, expires: Date.now() + 120_000 });
    if (focused) {
      if (prefs.sound) playNotification();
      pushNotice({ sessionId, kind, label: `Cloud · ${label}` });
    } else {
      const title = updateMachine(w, item)?.kind === "atom" ? "Cloud Atom" : "Cloud task";
      notifyOS(sessionId, kind, label, prefs.preview ? title : "");
    }
  }, [user, w, feed, visibleTask]);

  return (id: string) => {
    if (!id.startsWith(prefix)) return false;
    const active = scope.current;
    const target = active?.pending.get(id);
    if (active && target && target.expires > Date.now()) {
      active.pending.delete(id);
      const nav = ++navGen.current;
      void openCloudUpdate(active.workspace, active.user, target.item, () =>
        scope.current === active && navGen.current === nav).catch(() => {});
    }
    return true;
  };
}
