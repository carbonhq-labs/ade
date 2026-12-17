import { createContext, useContext, useState } from "react";
import { ArrowUpRight, Atom, BellOff, Check, FolderInput, FolderPlus, Link2, Monitor, RotateCw, Share2, Hash, SquarePen, Tag } from "lucide-react";
import {
  ContextMenuItem as Item, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger,
} from "@/components/ui/context-menu";
import { DropdownMenuClass } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { organize } from "@/lib/taskOptions";
import { referenceHref } from "@/lib/board/context";
import { invoke, LOCAL, serverOfPath } from "@/lib/transport";
import type { ThreadView } from "@/hooks/useThreadView";
import type { SessionIndexItem } from "@/types/events";
import { NameDialog } from "./ThreadHeader";

type Action = "rename" | "folder" | "tag";
type Actions = {
  grouping: ThreadView["grouping"];
  edit: (item: SessionIndexItem, action: Action) => void;
  onTransform?: (item: SessionIndexItem) => void;
  onOpenTab?: (id: string) => void;
  onError?: (error: string) => void;
};

const Context = createContext<Actions | null>(null);

export function ThreadActions({ children, ...actions }: Omit<Actions, "edit"> & { children: React.ReactNode }) {
  const [dialog, setDialog] = useState<{ item: SessionIndexItem; action: Action }>();
  const save = async (name: string) => {
    if (!dialog) return;
    const { item: { sessionId }, action } = dialog;
    if (action === "rename") return invoke<void>("rename_session", { sessionId, title: name });
    const current = actions.grouping.labels[sessionId];
    if (action === "folder") organize(sessionId, { ...current, folders: [name] });
    else organize(sessionId, { ...current, tags: [...new Set([...(current?.tags ?? []), name])] });
  };
  return (
    <Context.Provider value={{ ...actions, edit: (item, action) => setDialog({ item, action }) }}>
      {children}
      {dialog && <NameDialog title={{ rename: "Rename thread", folder: "New folder", tag: "New tag" }[dialog.action]}
        initial={dialog.action === "rename" ? dialog.item.title : ""} onClose={() => setDialog(undefined)} onSave={save} />}
    </Context.Provider>
  );
}

export function ThreadMenuItems({ item, pin }: { item: SessionIndexItem; pin: React.ReactNode }) {
  const actions = useContext(Context);
  const menuClass = useContext(DropdownMenuClass);
  if (!actions) return null;
  const { grouping, onOpenTab, edit, onTransform, onError } = actions;
  const id = item.sessionId;
  const local = serverOfPath(item.cwd) === LOCAL;
  const labels = grouping.labels[id];
  const tags = new Set(Object.values(grouping.labels).flatMap(l => l.tags));
  const submenu = cn(menuClass, "max-h-72 w-48 overflow-y-auto [&_[role=menuitem]]:text-ui");
  return <>
    <Item disabled><Share2 />Share</Item>
    <Item disabled><BellOff />Unsubscribe</Item>
    <Item disabled={!onOpenTab || item.archived} onSelect={() => onOpenTab?.(id)}><ArrowUpRight />Open in new tab</Item>
    {pin}
    <ContextMenuSub>
      <ContextMenuSubTrigger><FolderInput />Move to</ContextMenuSubTrigger>
      <ContextMenuSubContent className={submenu}>
        <Item onSelect={() => edit(item, "folder")}><FolderPlus />New folder</Item>
        {labels?.folders.length > 0 && <Item onSelect={() => organize(id, { ...labels, folders: [] })}>No folder</Item>}
        {grouping.folders.map(name => (
          <Item key={name} onSelect={() => organize(id, { ...labels, folders: [name] })}>
            <span className="truncate">{name}</span>{labels?.folders.includes(name) && <Check className="ml-auto" />}
          </Item>
        ))}
      </ContextMenuSubContent>
    </ContextMenuSub>
    <ContextMenuSub>
      <ContextMenuSubTrigger><Tag />Tags</ContextMenuSubTrigger>
      <ContextMenuSubContent className={submenu}>
        <Item onSelect={() => edit(item, "tag")}><Tag />New tag</Item>
        {[...tags].map(name => {
          const selected = labels?.tags.includes(name);
          return <Item key={name} onSelect={() => organize(id, {
            ...labels, tags: selected ? labels.tags.filter(tag => tag !== name) : [...(labels?.tags ?? []), name],
          })}><span className="truncate">{name}</span>{selected && <Check className="ml-auto" />}</Item>;
        })}
      </ContextMenuSubContent>
    </ContextMenuSub>
    <Item disabled={!onTransform || !local} onSelect={() => onTransform?.(item)}><Atom />Transform into Atom</Item>
    <Item onSelect={() => edit(item, "rename")}><SquarePen />Rename</Item>
    <Item disabled><RotateCw />Regenerate title</Item>
    <Item onSelect={() => void navigator.clipboard.writeText(referenceHref({ kind: "session", id })).catch(e => onError?.(String(e)))}>
      <Link2 />Copy link
    </Item>
  </>;
}

export function UnavailableThreadActions() {
  return <>
    <Item disabled><Monitor />Device access</Item>
    <Item disabled><Hash />Slack<span className="ml-auto">Not linked</span></Item>
  </>;
}
