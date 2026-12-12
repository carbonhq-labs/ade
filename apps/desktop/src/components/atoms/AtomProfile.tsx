import { useState } from "react";
import { Pencil, Settings, Star, X } from "lucide-react";
import { HeaderIconButton } from "@/components/layout/IssueTabs";
import { AGENT_NAMES } from "@/components/settings/agentConfig";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Harness } from "@/types/events";
import type { MoveResult } from "./atomOrder";
import type { Atom, AtomPresence } from "./types";
import AtomAvatar from "./AtomAvatar";
import AtomLookPicker from "./AtomLookPicker";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export type AtomProfileProps = {
  atom: Atom;
  presence: AtomPresence;
  agents: Harness[];
  favorite: boolean;
  /// Why Add to favorites is off, when it is: the grid holds its 24.
  favoriteRefusal?: string;
  /// Answers what the reader hears: where the Atom landed, or why it didn't.
  onToggleFavorite: () => Promise<MoveResult>;
  /// Draws a close button. Absent inside the side pane, whose row has one.
  onClose?: () => void;
  act: <T>(command: string, args: Record<string, unknown>) => Promise<T>;
};

export default function AtomProfile({ atom, presence, favorite, favoriteRefusal, onToggleFavorite, agents, act, onClose }: AtomProfileProps) {
  const [confirm, setConfirm] = useState<{ kind: "reset" | "delete"; harness?: Harness } | null>(null);
  const [choosingLook, setChoosingLook] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [error, setError] = useState("");
  const [said, setSaid] = useState("");
  const toggleFavorite = async () => {
    setError("");
    setSaid("");
    const result = await onToggleFavorite();
    if (result.ok) setSaid(result.message);
    else setError(result.message);
  };
  const run = async (command: string, args: Record<string, unknown>) => {
    setError("");
    try {
      await act(command, args);
    } catch (e) {
      setError(String(e));
    }
  };
  return (
    <>
      <div className="flex items-center justify-between px-3 pt-2 @max-[18rem]:px-1 @max-[6rem]:px-0">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={`Settings for ${atom.name}`}><Settings /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center" className="w-max min-w-0 max-w-(--radix-dropdown-menu-content-available-width)">
            {favorite || !favoriteRefusal
              ? <DropdownMenuItem onSelect={() => void toggleFavorite()}><Star className={favorite ? "fill-current" : undefined} />{favorite ? "Remove from favorites" : "Add to favorites"}</DropdownMenuItem>
              : <DropdownMenuItem disabled className="flex-col items-start gap-0"><span className="flex items-center gap-1.5"><Star />Add to favorites</span><span className="text-xs">{favoriteRefusal}</span></DropdownMenuItem>}
            <DropdownMenuItem onSelect={() => setRenaming(true)}>Rename…</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setChoosingLook(true)}>Choose look…</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setConfirm({ kind: "reset" })}>Reset chat…</DropdownMenuItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>Switch agent</DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-max min-w-0">
                {agents.filter((h) => h !== atom.harness).map((h) => (
                  <DropdownMenuItem key={h} onSelect={() => setConfirm({ kind: "reset", harness: h })}>
                    {AGENT_NAMES[h] ?? h}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => setConfirm({ kind: "delete" })}>
              Delete…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {onClose && <HeaderIconButton label="Close Atom details" onClick={onClose}><X /></HeaderIconButton>}
      </div>
      <div className="flex flex-col items-center gap-2 px-4 pb-3 pt-2 @max-[18rem]:px-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" aria-label="Edit avatar" onClick={() => setChoosingLook(true)}
              className="group relative grid size-16 shrink-0 place-items-center rounded-full focus-visible:ring-2 focus-visible:ring-ring @max-[6rem]:size-10 @max-[6rem]:overflow-hidden">
              {/* Below 6rem the box itself shrinks: a scaled 64px box still widened the panel's scroll area. */}
              <span className="pointer-events-none @max-[6rem]:origin-top-left @max-[6rem]:scale-[0.625]"><AtomAvatar look={atom.look} presence={presence} size={64} /></span>
              <span className="absolute inset-0 grid place-items-center rounded-full bg-black/50 text-white opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"><Pencil className="size-4" /></span>
            </button>
          </TooltipTrigger>
          <TooltipContent>Edit avatar</TooltipContent>
        </Tooltip>
        <h2 className="max-w-full truncate text-base font-medium" title={atom.name}>{atom.name}</h2>
      </div>
      {error && <p role="alert" className="px-4 text-ui text-destructive">{error}</p>}
      <p className="sr-only" aria-live="polite" aria-atomic="true">{said}</p>
      {choosingLook && (
        <AtomLookPicker look={atom.look} onClose={() => setChoosingLook(false)}
          onPick={(look) => act<void>("atom_set_look", { id: atom.id, look })} />
      )}
      {renaming && (
        <RenameDialog
          name={atom.name}
          onClose={() => setRenaming(false)}
          onSave={async (name) => {
            await act("atom_rename", { id: atom.id, name });
            setRenaming(false);
          }}
        />
      )}
      <AlertDialog open={!!confirm} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm?.kind === "delete"
                ? `Delete ${atom.name}?`
                : confirm?.harness
                  ? `Move ${atom.name} to ${AGENT_NAMES[confirm.harness] ?? confirm.harness}?`
                  : `Reset ${atom.name}'s chat?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.kind === "delete"
                ? "Its chat, role, memory and routines are deleted. Sessions it started stay."
                : "The chat starts over and the old transcript is deleted. Its role, memory, routines and the sessions it started stay."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              destructive={confirm?.kind === "delete"}
              onClick={() => {
                if (!confirm) return;
                void run(
                  confirm.kind === "delete" ? "atom_delete" : "atom_reset",
                  confirm.kind === "delete" ? { id: atom.id } : { id: atom.id, harness: confirm.harness ?? null },
                );
              }}
            >
              {confirm?.kind === "delete" ? "Delete" : confirm?.harness ? "Move" : "Reset"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function RenameDialog({ name, onClose, onSave }: {
  name: string;
  onClose: () => void;
  onSave: (name: string) => Promise<void>;
}) {
  const [value, setValue] = useState(name);
  const [error, setError] = useState("");
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent aria-describedby={undefined} className="max-w-sm">
        <DialogTitle>Rename</DialogTitle>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            onSave(value).catch((err) => setError(String(err)));
          }}
        >
          <Input autoFocus required value={value} onChange={(e) => setValue(e.target.value)} />
          {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button disabled={!value.trim()}>Save</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
