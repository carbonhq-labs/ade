import { useState } from "react";
import { Archive } from "lucide-react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { BoardChannelImpact } from "@/lib/board/types";

const LIST = new Intl.ListFormat(undefined, { style: "long", type: "conjunction" });
const DAY = new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric" });

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "12 threads, 3 open tasks and 4 files": what the channel holds, said whole. */
export function channelContents({ threads, openTasks, files }: BoardChannelImpact["contents"]) {
  return LIST.format([count(threads, "thread"), count(openTasks, "open task"), count(files, "file")]);
}

/** When an archived channel is removed for good, as a day. */
export function purgeDay(purgeAt: string) {
  const date = new Date(purgeAt);
  return Number.isNaN(date.valueOf()) ? "" : DAY.format(date);
}

/** Days left before an archived channel is removed, never below zero. */
export function daysLeft(purgeAt: string, now = Date.now()) {
  const left = new Date(purgeAt).valueOf() - now;
  return Number.isNaN(left) ? 0 : Math.max(0, Math.ceil(left / 86_400_000));
}

function routineNames(routines: BoardChannelImpact["routines"]) {
  return routines.map((r) => `${r.name} (${r.atomName})`);
}

/**
 * Delete's confirm. Deleting archives: the channel reads only for 30 days and can
 * come back whole. The counts and the Atoms and automations it reaches are the warning,
 * so this is one step; only Delete now, which cannot be undone, asks twice.
 */
export function DeleteChannelDialog({ path, impact, error, onClose, onConfirm }: {
  path: string;
  impact?: BoardChannelImpact;
  error?: string | null;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const followers = impact?.followers.map((a) => a.name) ?? [];
  const triggers = [...(impact?.automations.map((a) => a.name) ?? []), ...routineNames(impact?.routines ?? [])];
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {path}?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="grid gap-2">
              {impact ? <p>It holds <span className="font-medium text-foreground">{channelContents(impact.contents)}</span>.</p>
                : <p>{error ?? "Checking what it holds…"}</p>}
              <p>It moves to Settings → Board → Archived channels for 30 days, where it reads only and you can restore it with everything in it. Then it is removed for good.</p>
              {followers.length > 0 && <p data-testid="delete-followers">{LIST.format(followers)} {followers.length === 1 ? "follows" : "follow"} it and will stop.</p>}
              {triggers.length > 0 && <p data-testid="delete-triggers">It triggers {LIST.format(triggers)}. {triggers.length === 1 ? "It pauses" : "They pause"}, with a note saying why.</p>}
              {failed && <p role="alert" className="text-destructive">{failed}</p>}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction destructive disabled={busy || !impact} onClick={async (event) => {
            event.preventDefault();
            setBusy(true);
            setFailed("");
            try { await onConfirm(); } catch (reason) { setFailed(String(reason)); setBusy(false); }
          }}>{busy ? "Deleting…" : "Delete channel"}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Delete now's second confirm: nothing comes back after this one. */
export function DeleteNowDialog({ path, impact, onClose, onConfirm }: {
  path: string;
  impact?: BoardChannelImpact;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {path} now?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="grid gap-2">
              <p>
                {impact ? <><span className="text-destructive">{channelContents(impact.contents)}</span> are removed for good.</>
                  : "Its threads, tasks and files are removed for good."} This can’t be undone.
              </p>
              {failed && <p role="alert" className="text-destructive">{failed}</p>}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction destructive disabled={busy} onClick={async (event) => {
            event.preventDefault();
            setBusy(true);
            setFailed("");
            try { await onConfirm(); } catch (reason) { setFailed(String(reason)); setBusy(false); }
          }}>{busy ? "Deleting…" : "Delete now"}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Takes the composer's place while a channel is archived. */
export function ArchivedBar({ purgeAt, reconcile, onRestore, onDeleteNow }: {
  purgeAt: string;
  reconcile?: BoardChannelImpact["reconcile"];
  onRestore: () => Promise<void>;
  onDeleteNow: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const left = daysLeft(purgeAt);
  return (
    <div role="status" className="board-archived-bar">
      <Archive className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <p className="min-w-0 flex-1">
        Archived. It reads only, and is removed for good on {purgeDay(purgeAt)}
        {left > 0 && <span className="text-muted-foreground"> ({count(left, "day")} left)</span>}.
        {reconcile?.state === "pending" && <span className="block text-muted-foreground">Stopping the Atoms, automations and routines that use it…</span>}
        {reconcile?.state === "failed" && <span role="alert" className="block text-destructive">
          Couldn't stop everything that uses it yet: {reconcile.detail}. Carbon keeps trying.
        </span>}
        {failed && <span role="alert" className="block text-destructive">{failed}</span>}
      </p>
      <Button size="sm" variant="ghost" className="text-destructive" disabled={busy} onClick={onDeleteNow}>Delete now</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={async () => {
        setBusy(true);
        setFailed("");
        try { await onRestore(); } catch (reason) { setFailed(String(reason)); } finally { setBusy(false); }
      }}>{busy ? "Restoring…" : "Restore"}</Button>
    </div>
  );
}

/**
 * What archiving stopped, shown once the channel is back. Restore puts nothing back
 * by itself: each row offers it, and Dismiss on a follow says no.
 */
export function RestoredNotes({ impact, act }: {
  impact: BoardChannelImpact;
  act: (command: string, args: Record<string, unknown>) => Promise<void>;
}) {
  const [failed, setFailed] = useState("");
  const [busy, setBusy] = useState<string>();
  const run = (key: string, command: string, args: Record<string, unknown>) => async () => {
    setBusy(key);
    setFailed("");
    try { await act(command, args); } catch (reason) { setFailed(String(reason)); } finally { setBusy(undefined); }
  };
  const rows = [
    ...impact.unfollowed.map((atom) => ({
      key: `atom:${atom.id}`, text: `${atom.name} stopped following this channel when it was archived.`,
      action: "Follow again", run: run(`atom:${atom.id}`, "atom_board_follow", { id: atom.id, channel: impact.channel, follow: true }),
      dismiss: run(`atom:${atom.id}`, "atom_board_follow", { id: atom.id, channel: impact.channel, follow: false }),
    })),
    ...impact.pausedAutomations.map((a) => ({
      key: `automation:${a.id}`, text: `Automation ${a.name} was paused when this channel was archived.`,
      action: "Resume", run: run(`automation:${a.id}`, "enable_automation", { id: a.id, enabled: true }), dismiss: undefined,
    })),
    ...impact.pausedRoutines.map((r) => ({
      key: `routine:${r.id}`, text: `${r.atomName}’s routine ${r.name} was paused when this channel was archived.`,
      action: "Resume", run: run(`routine:${r.id}`, "atom_enable_routine", { atom: r.atomId, id: r.id, enabled: true }), dismiss: undefined,
    })),
  ];
  if (!rows.length) return null;
  return (
    <div className="board-restored-notes" aria-label="Stopped when this channel was archived">
      {rows.map((row) => (
        <div key={row.key} className="board-restored-note">
          <p className="min-w-0 flex-1">{row.text}</p>
          {row.dismiss && <Button size="xs" variant="ghost" disabled={busy === row.key} onClick={row.dismiss}>Dismiss</Button>}
          <Button size="xs" variant="outline" disabled={busy === row.key} onClick={row.run}>{row.action}</Button>
        </div>
      ))}
      {failed && <p role="alert" className="text-xs text-destructive">{failed}</p>}
    </div>
  );
}
