import { useRef, useState } from "react";
import { ImagePlusOutline18 } from "@/components/icons/nucleo";
import ProfileIcon from "@/components/ProfileIcon";
import ProfileAppearancePicker from "@/components/settings/ProfileAppearancePicker";
import { Button } from "@/components/ui/button";
import { DEFAULT_PROFILE_APPEARANCE } from "@/lib/profileAppearance";
import { PROJECT_IMAGE_TYPES, projectAppearance, projectMark, readProjectImage, type ProjectMark } from "@/lib/projectAppearance";
import type { Project } from "@/types/events";

export default function ProjectAppearancePicker({ project, onSave }: {
  project: Project;
  onSave: (path: string, mark: ProjectMark) => Promise<void> | void;
}) {
  const current = projectAppearance(project);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(current);
  const [pending, setPending] = useState<"image" | "save" | null>(null);
  const [error, setError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const isDefault = !draft.image && draft.icon === "folder" && draft.color === "gray";
  const dirty = draft.icon !== current.icon || draft.color !== current.color || draft.image !== current.image;

  const readImage = async (file: File) => {
    setError(undefined);
    setPending("image");
    try {
      const image = await readProjectImage(file);
      setDraft((value) => ({ ...DEFAULT_PROFILE_APPEARANCE, color: value.color, image }));
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(null);
    }
  };

  const save = async () => {
    setError(undefined);
    setPending("save");
    try {
      await onSave(project.path, projectMark(draft));
      setOpen(false);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(null);
    }
  };

  return (
    <ProfileAppearancePicker
      subject="Project"
      label={`Change icon for ${project.name}`}
      open={open}
      value={open ? draft : current}
      onOpenChange={(next) => {
        if (pending) return;
        if (next) {
          setDraft(current);
          setError(undefined);
        }
        setOpen(next);
      }}
      onChange={(appearance) => {
        if (pending) return;
        setDraft(appearance);
        setError(undefined);
      }}
    >
      <div className="mt-3 flex flex-col gap-2 border-t border-hairline pt-2" aria-busy={pending !== null}>
        <input ref={input} type="file" accept={PROJECT_IMAGE_TYPES} hidden onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void readImage(file);
        }} />
        <Button type="button" variant="ghost" size="sm" className="self-start" disabled={pending !== null} onClick={() => input.current?.click()}>
          {draft.image ? <ProfileIcon appearance={draft} className="size-4" /> : <ImagePlusOutline18 />}
          {pending === "image" ? "Preparing image…" : draft.image ? "Replace image" : "Upload image"}
        </Button>
        {error && <p role="alert" className="px-2 text-ui text-destructive">{error}</p>}
        <div className="flex items-center justify-between gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={isDefault || pending !== null} onClick={() => {
            setDraft(DEFAULT_PROFILE_APPEARANCE);
            setError(undefined);
          }}>Use default</Button>
          <Button type="button" size="sm" disabled={!dirty || pending !== null} onClick={() => void save()}>
            {pending === "save" ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
    </ProfileAppearancePicker>
  );
}
