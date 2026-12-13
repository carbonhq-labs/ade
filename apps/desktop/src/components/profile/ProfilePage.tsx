import { Pencil } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import type { ProfileHeatmap } from "@/components/home/HomeCards";
import AppShell from "@/components/layout/AppShell";
import WindowToolbar from "@/components/layout/WindowToolbar";
import ProfileStats from "@/components/profile/ProfileStats";
import { UserAvatar } from "@/components/profile/ProfileMenu";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useProfileUsage } from "@/hooks/useProfileUsage";
import { PROJECT_IMAGE_TYPES, readSquareImage } from "@/lib/projectAppearance";
import { MAX_PROFILE_NAME_LENGTH, type UserProfile } from "@/lib/userProfile";

export default function ProfilePage({ profile, onSave, onClose, rail, navigation, activity, fullscreen, onAgentRecordsSettings }: {
  profile: UserProfile;
  onSave: (profile: UserProfile) => Promise<void>;
  onClose: () => void;
  rail: ReactNode;
  navigation: ReactNode;
  activity: (heatmap: ProfileHeatmap) => ReactNode;
  fullscreen: boolean;
  /// Opens the switch that lets token counts read Claude Code's and Codex's records.
  onAgentRecordsSettings?: () => void;
}) {
  const stats = useProfileUsage();
  const [editing, setEditing] = useState(false);
  // Counts openings, so a save landing after its dialog was cancelled and
  // reopened closes nothing: the new dialog holds edits of its own.
  const opened = useRef(0);
  const editButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || editing) return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [editing, onClose]);

  return (
    <AppShell rail={rail} sidebar={null} sidebarMode="hidden" footer={null} header={
      <WindowToolbar fullscreen={fullscreen}>{navigation}</WindowToolbar>
    }>
      <main aria-label="Profile" className="relative min-h-0 flex-1 overflow-y-auto">
        <div className="flex justify-end px-3 pt-3 sm:px-5">
          <Button ref={editButton} type="button" variant="ghost" size="sm" onClick={() => {
            opened.current++;
            setEditing(true);
          }}>
            <Pencil strokeWidth={1.6} />Edit profile
          </Button>
        </div>
        <div className="mx-auto w-full max-w-5xl px-4">
          <div className="flex flex-col items-center gap-3 pt-5 pb-9 text-center sm:pt-8 sm:pb-12">
            <UserAvatar profile={profile} className="size-24 text-4xl sm:size-28" />
            <h1 className="max-w-full text-2xl font-semibold [overflow-wrap:anywhere]">{profile.name || "Your profile"}</h1>
          </div>
          <ProfileStats {...stats} onAgentRecordsSettings={onAgentRecordsSettings} />
        </div>
        <div className="mt-9 pb-14">{activity(stats.heatmap)}</div>
      </main>
      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="max-w-[min(25rem,calc(100vw-2rem))]"
          onCloseAutoFocus={event => {
            event.preventDefault();
            editButton.current?.focus();
          }}>
          <DialogHeader>
            <DialogTitle>Edit profile</DialogTitle>
            <DialogDescription>Shown on Board and in every Carbon app using this server.</DialogDescription>
          </DialogHeader>
          {editing && <ProfileEditor profile={profile} onCancel={() => setEditing(false)} onSave={async next => {
            const opening = opened.current;
            await onSave(next);
            if (opened.current === opening) setEditing(false);
          }} />}
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}

/// Editing locks while a save is pending: the dialog closes when it lands,
/// so an edit made meanwhile would be dropped without a word.
export function ProfileEditor({ profile, onSave, onCancel }: {
  profile: UserProfile;
  onSave: (profile: UserProfile) => Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(profile);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const name = draft.name.trim();

  const setPhoto = async (file: File) => {
    setReading(true);
    setError(null);
    try {
      const avatar = await readSquareImage(file, 256);
      setDraft(current => ({ ...current, avatar }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The photo could not be opened.");
    } finally {
      setReading(false);
    }
  };

  return (
    <form className="flex flex-col gap-5" onSubmit={event => {
      event.preventDefault();
      if (reading || saving || (name === profile.name && draft.avatar === profile.avatar)) return;
      setSaving(true);
      setError(null);
      onSave({ name, avatar: draft.avatar }).catch(reason => {
        setError(`Your profile could not be saved. ${reason instanceof Error ? reason.message : String(reason)}`.trim());
        setSaving(false);
      });
    }}>
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Display name
        <Input value={draft.name} maxLength={MAX_PROFILE_NAME_LENGTH} autoComplete="name" placeholder="Your name"
          disabled={saving}
          onChange={event => {
            const name = event.target.value;
            setDraft(current => ({ ...current, name }));
          }} />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <UserAvatar profile={draft} className="size-14 text-xl" />
        <input ref={picker} type="file" accept={PROJECT_IMAGE_TYPES} hidden onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void setPhoto(file);
        }} />
        <Button type="button" variant="outline" size="sm" disabled={reading || saving} onClick={() => picker.current?.click()}>
          {reading ? "Opening photo…" : draft.avatar ? "Change photo" : "Choose photo"}
        </Button>
        {draft.avatar && <Button type="button" variant="ghost" size="sm" disabled={reading || saving}
          onClick={() => { setError(null); setDraft({ ...draft, avatar: null }); }}>Remove</Button>}
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" type="button" onClick={onCancel}>Cancel</Button>
        <Button size="sm" type="submit" disabled={reading || saving || (name === profile.name && draft.avatar === profile.avatar)}>
          {saving ? "Saving…" : "Save changes"}
        </Button>
      </div>
    </form>
  );
}
