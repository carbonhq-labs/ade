import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import AtomAppearance from "./AtomAppearance";

export default function AtomLookPicker({ look, onPick, onClose }: {
  look: string;
  onPick: (model: string) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(look);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    setSaving(true);
    setError("");
    try {
      await onPick(draft);
      onClose();
    } catch (e) {
      setError(String(e));
      setSaving(false);
    }
  }
  return (
    <Dialog open onOpenChange={open => !open && !saving && onClose()}>
      <DialogContent className="max-w-sm" aria-describedby={undefined} dismissible={!saving} showClose={!saving}>
        <DialogTitle>Choose look</DialogTitle>
        <fieldset disabled={saving}><AtomAppearance look={draft} onChange={setDraft} /></fieldset>
        {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={saving} onClick={onClose}>Cancel</Button>
          <Button disabled={saving || draft === look} onClick={() => void save()}>Save</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
