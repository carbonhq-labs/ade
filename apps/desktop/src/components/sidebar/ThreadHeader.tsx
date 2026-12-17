import { useRef, useState, type ReactNode } from "react";
import {
  CheckCheck, ChevronRight, CircleDashed, Ellipsis, Eye, Folder, FolderPlus, Funnel,
  List, MailCheck, Plus, Search, Undo2,
} from "lucide-react";
import { threadFilters, type ThreadView } from "@/hooks/useThreadView";
import ShortcutKeys from "@/components/ShortcutKeys";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem as Item, DropdownMenuLabel,
  DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const menu = "**:data-[slot=dropdown-menu-item]:min-h-7 **:data-[slot=dropdown-menu-item]:text-ui **:data-[slot=dropdown-menu-sub-trigger]:min-h-7 **:data-[slot=dropdown-menu-sub-trigger]:text-ui [&_svg]:size-3.5 [&_svg]:text-muted-foreground/65";

function Choice<T extends string>({ icon, label, value, options, change }: {
  icon: ReactNode; label: string; value: T; options: readonly T[]; change: (value: T) => void;
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger trailingIcon={<ChevronRight className="size-3!" />}>
        {icon}{label}<span className="ml-auto text-muted-foreground">{value !== "All" && value}</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-44">
        <DropdownMenuRadioGroup value={value} aria-label={label}>
          {options.map(option => (
            <DropdownMenuRadioItem key={option} value={option} onSelect={() => change(option)} className="min-h-7 text-ui">
              {option === "Folders" ? <Folder /> : <List />}{option}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

export function NameDialog({ title, initial = "", onSave, onClose }: {
  title: string; initial?: string; onSave: (name: string) => void | Promise<void>; onClose: () => void;
}) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onOpenChange={open => !open && !busy && onClose()}>
      <DialogContent className="max-w-sm" aria-describedby={undefined}>
        <DialogTitle>{title}</DialogTitle>
        <form className="grid gap-3" onSubmit={async e => {
          e.preventDefault();
          if (!name.trim() || busy) return;
          setBusy(true);
          try {
            await onSave(name.trim());
            onClose();
          } catch (error) {
            setError(String(error));
            setBusy(false);
          }
        }}>
          <Input autoFocus aria-label={title} value={name} maxLength={initial ? undefined : 48}
            onFocus={e => e.target.select()} onChange={e => setName(e.target.value)} />
          {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
          <Button type="submit" disabled={!name.trim() || busy} className="justify-self-end">{initial ? "Save" : "Create"}</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function ThreadHeader({ view, drafts, settled, onNew, onSearch, onDrafts, onSettled, onRead, onAll }: {
  view: ThreadView; drafts: boolean; settled: boolean; onNew: () => void; onSearch: () => void;
  onDrafts: () => void; onSettled: () => void; onRead?: () => void; onAll: () => void;
}) {
  const searchAfterClose = useRef(false);
  const [creating, setCreating] = useState(false);
  const heading = drafts ? "Drafts" : settled ? "Settled" : "Threads";
  const active = !drafts && !settled;
  return (
    <div className="mt-4 mb-1 flex items-center gap-1 pr-2 pl-4 text-ui">
      <h2 className="mr-auto truncate">{heading}</h2>
      {active && view.filter !== "All" &&
        <button className="truncate text-xs text-muted-foreground hover:text-foreground" onClick={onAll}>{view.filter} ×</button>}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label={active ? "New task" : "Show threads"}
            onClick={active ? onNew : onAll} className="text-muted-foreground">
            {active ? <Plus className="size-4" /> : <Undo2 className="size-3.5" />}
          </Button>
        </TooltipTrigger>
        <TooltipContent>{active ? <>New task <ShortcutKeys ids={["session.new"]} /></> : "Show threads"}</TooltipContent>
      </Tooltip>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label="Thread options" className="text-muted-foreground">
            <Ellipsis className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className={menu + " w-60"} onCloseAutoFocus={event => {
          if (!searchAfterClose.current) return;
          event.preventDefault();
          searchAfterClose.current = false;
          onSearch();
        }}>
          {active && <>
            <Item onSelect={() => setCreating(true)}><FolderPlus />New folder</Item>
            <Item disabled={!onRead} onSelect={onRead}><MailCheck />Mark all as read</Item>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">View</DropdownMenuLabel>
            <Choice label="Group by" icon={<Folder />} value={view.grouping.groupBy}
              options={["None", "Projects", "Folders"] as const} change={view.setGroupBy} />
            <Choice label="Density" icon={<Eye />} value={view.density}
              options={["Detailed", "Compact"] as const} change={view.setDensity} />
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Filter</DropdownMenuLabel>
            <Item onSelect={() => { searchAfterClose.current = true; }}><Search />Search threads</Item>
            <Choice label="Filters" icon={<Funnel />} value={view.filter} options={threadFilters} change={view.setFilter} />
            <DropdownMenuSeparator />
          </>}
          <Item onSelect={onAll}><List />View all threads</Item>
          {!drafts && <Item onSelect={onDrafts}><CircleDashed />Drafts</Item>}
          {!settled && <Item onSelect={onSettled}><CheckCheck />Settled</Item>}
        </DropdownMenuContent>
      </DropdownMenu>
      {creating && <NameDialog title="New folder" onClose={() => setCreating(false)} onSave={name => {
        onAll();
        view.createFolder(name);
      }} />}
    </div>
  );
}
