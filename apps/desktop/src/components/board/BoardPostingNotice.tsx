import { useRef, useState } from "react";
import { CircleAlert } from "lucide-react";

import AtomAvatar from "@/components/atoms/AtomAvatar";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

const readerList = new Intl.ListFormat(undefined, { style: "long", type: "conjunction" });

export function BoardPostingNotice({ channel, readers, onAllow, refusal }: {
  channel: string;
  readers: readonly string[];
  onAllow: () => Promise<void>;
  refusal?: { atom: string; look: string };
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const audience = readerList.format(readers);

  async function allow() {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await onAllow();
      setOpen(false);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setSaving(false);
    }
  }

  return <div className="board-thread-error board-posting-notice">
    {refusal ? <AtomAvatar look={refusal.look} presence="idle" size={18} /> : <CircleAlert className="size-4 shrink-0" />}
    <div className="min-w-0 flex-1">
      <p>{refusal ? `Not posted. ${refusal.atom} only posts where you alone can read.` : "Atom replies are off in this shared channel."}</p>
      <p className="text-xs text-muted-foreground">
        {audience} can read {channel}.{refusal && ` ${refusal.atom}’s answer is in its own chat.`}
      </p>
    </div>
    <Button ref={trigger} size="sm" variant="outline" className="shrink-0" onClick={() => setOpen(true)}>Allow here…</Button>
    <AlertDialog open={open} onOpenChange={(next) => {
      if (saving) return;
      setError("");
      setOpen(next);
    }}>
      <AlertDialogContent onCloseAutoFocus={(event) => {
        event.preventDefault();
        trigger.current?.focus();
      }}>
        <AlertDialogHeader>
          <AlertDialogTitle>Allow Carbon to post in {channel}?</AlertDialogTitle>
          <AlertDialogDescription>{audience} can read messages posted here. This lets Atoms and automations post future messages in this channel.</AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={saving}>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={saving} onClick={(event) => {
            event.preventDefault();
            void allow();
          }}>{saving ? "Allowing…" : "Allow posting"}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}
