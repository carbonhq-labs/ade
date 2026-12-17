import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  House, PanelsTopLeft, PenTool, CircleDot, Archive, Atom as AtomIcon, CornerDownLeft, FileText, GitPullRequest, Link2, MessageSquare,
  MessageSquareDot, MessagesSquare, Pin, PinOff, RotateCw, SquarePen, Zap,
} from "lucide-react";
import type { PreviewSearchProps } from "@/components/WorkspacePreview";
import AtomAvatar from "@/components/atoms/AtomAvatar";
import { useVisibleSettingsTabs } from "@/components/settings/SettingsNavigation";
import { NameDialog } from "@/components/sidebar/ThreadHeader";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { referenceHref } from "@/lib/board/context";
import { basename, relativeTime } from "@/lib/format";
import { useFileSearch } from "@/hooks/useFileSearch";
import { invoke } from "@/lib/transport";
import type { SessionIndexItem } from "@/types/events";
import { WorkspaceLogo } from "./ThreadHero";
import { categories, filterCommands, type Category } from "./threadCommands";
import "./thread-search.css";

type Command = {
  group: Exclude<Category, "All"> | "This thread";
  label: string;
  icon: ReactNode;
  detail?: string;
  keywords?: string;
  run?: () => void;
  newTab?: () => void;
  keepOpen?: boolean;
};

type Props = PreviewSearchProps & {
  code: (thread: SessionIndexItem) => string | null;
  managed: (atomSessionId: string) => SessionIndexItem[];
  indexedProject?: string | null;
  files: (item: SessionIndexItem) => string[];
  choosePull?: (id: string, number: number) => void;
  pulls: (item: SessionIndexItem) => { number: number; title: string }[];
};

export function ThreadSearch(props: Props) {
  const { atoms, selected, threads, onOpen, onNew, onClose } = props;
  const [category, setCategory] = useState<Category>(props.initial);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [rename, setRename] = useState<SessionIndexItem>();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const settings = useVisibleSettingsTabs();
  const current = threads.find(item => item.sessionId === selected);
  const fileOwner = current ?? threads.find(t => !t.archived && t.projectPath === props.indexedProject)
    ?? threads.find(t => !t.archived);
  const searchFiles = props.indexedProject !== undefined && fileOwner && !fileOwner.archived &&
    (category === "Files" || (category === "All" && query.trim().length > 0));
  const matches = useFileSearch(searchFiles ? fileOwner.cwd : null, searchFiles ? query.trim() : null);
  const items: Command[] = atoms.map(atom => ({
    group: "Atoms", label: atom.name, detail: relativeTime(atom.created), keywords: atom.role,
    icon: <AtomAvatar look={atom.look} presence="idle" size={16} />,
    run: () => onOpen(atom.sessionId), newTab: () => onOpen(atom.sessionId, "tab"),
  }));

  if (query.trim() || category === "Atoms") {
    for (const atom of atoms) {
      for (const child of props.managed(atom.sessionId)) {
        items.push({ group: "Atoms", label: child.title, detail: [props.code(child), atom.name].filter(Boolean).join(" · "), keywords: [props.code(child), atom.name].join(" "),
          icon: <MessageSquare />, run: () => onOpen(child.sessionId), newTab: () => onOpen(child.sessionId, "tab") });
      }
    }
  }
  if (current) {
    const { sessionId: id, pinned, archived } = current;
    const status = props.status ?? current.status;
    const group = "This thread";
    items.push(
      { group, label: pinned ? "Unpin thread" : "Pin thread", icon: pinned ? <PinOff /> : <Pin />,
        run: archived ? undefined : () => props.onFlags(id, { pinned: !pinned, aside: false }) },
      { group, label: "Rename thread", icon: <SquarePen />, keepOpen: true, run: () => setRename(current) },
      { group, label: "Copy thread link", icon: <Link2 />,
        run: () => void navigator.clipboard.writeText(referenceHref({ kind: "session", id })).catch(e => props.onError(String(e))) },
      { group, label: "Mark as unread", icon: <MessageSquareDot />,
        run: status === "idle" && !archived && !current.forkFrom ? () => props.onUnread(id) : undefined },
      { group, label: "Regenerate title", icon: <RotateCw /> },
      { group, label: "Transform into Atom", icon: <AtomIcon />, run: () => props.onAtom(current) },
      { group, label: archived ? "Restore thread" : "Archive thread", icon: <Archive />,
        run: status === "in_progress" ? undefined : () => props.onFlags(id, { archived: !archived }) },
    );
  }

  for (const thread of threads) {
    const { sessionId: id, title, pinned, branch, projectPath, modified } = thread;
    items.push({ group: "Threads", label: title, keywords: [basename(projectPath), branch].join(" "),
      icon: pinned ? <Pin /> : <MessageSquare />, detail: relativeTime(modified),
      run: () => onOpen(id), newTab: thread.archived ? undefined : () => onOpen(id, "tab") });
  }
  const seen = new Set<string>();
  for (const thread of threads) {
    for (const pr of props.pulls(thread)) {
      const ref = basename(thread.projectPath) + "#" + pr.number;
      if (seen.has(ref)) continue;
      seen.add(ref);
      items.push({ group: "Pull requests", label: ref + "  " + pr.title, icon: <GitPullRequest />,
        keywords: "pr " + thread.branch, run: () => {
          props.choosePull?.(thread.sessionId, pr.number);
          onOpen(thread.sessionId, props.choosePull ? "pr" : { pull: pr.number });
        } });
    }
  }
  items.push({ group: "Automations", label: "Manage automations", icon: <Zap />, run: () => props.onAutomations() });
  const recent = current ? [current, ...threads.filter(item => item !== current)] : threads;
  for (const item of recent.filter(t => !t.archived)) {
    items.push({ group: "Automations", label: item === current ? "Automate this thread" : "Automate " + item.title,
      keywords: item.title, icon: <Zap />, run: () => props.onAutomations(item.sessionId) });
  }
  for (const item of recent) {
    const paths = searchFiles && item === fileOwner ? [...props.files(item), ...matches.map(m => m.path)] : props.files(item);
    for (const path of paths) {
      const file = item.cwd + "/" + path;
      if (seen.has(file)) continue;
      seen.add(file);
      items.push({ group: "Files", label: path, detail: item.title, keywords: item.title + " " + basename(item.projectPath),
        icon: <FileText />, run: () => onOpen(item.sessionId, { file }) });
    }
  }
  items.push(
    { group: "Actions", label: "New thread", icon: <SquarePen />, keywords: "task", run: () => onNew("") },
    { group: "Actions", label: "New Atom", icon: <AtomIcon />, run: () => props.onAtom(null) },
    { group: "Actions", label: "Open Board", icon: <MessagesSquare />, run: props.onBoard },
  );
  if (props.pages) {
    items.push(
      { group: "Actions", label: "Open Home", icon: <House />, run: props.pages.home },
      { group: "Actions", label: "Open Design", icon: <PenTool />, run: props.pages.design },
      { group: "Actions", label: "Open Issues", icon: <CircleDot />, run: props.pages.issues },
    );
    if (props.pages.spaces) items.push({ group: "Actions", label: "Open Spaces", icon: <PanelsTopLeft />, run: props.pages.spaces });
  }
  for (const { id, label, Icon, rows } of settings) {
    items.push({ group: "Settings", label: id === "workspace" ? "Workspace" : label, icon: <Icon />,
      keywords: id === "workspace" ? "avatar logo name" : rows.join(" "), run: () => props.onSettings(id) });
  }

  const results = filterCommands(items, category, query);
  const enabled = results.filter(item => item.run);
  const positions = new Map(enabled.map((item, i) => [item, i]));
  const index = Math.min(active, enabled.length - 1);
  const selectedItem = enabled[index];
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
    tabs.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [category, query]);
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index]);

  function selectCategory(next: Category) {
    setCategory(next);
    setActive(0);
    input.current?.focus();
  }
  function run(item: Command | undefined, newTab = false) {
    if (!item?.run) return;
    if (!item.keepOpen) onClose();
    (newTab && item.newTab ? item.newTab : item.run)();
  }
  function keyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    const field = e.currentTarget;
    const atEdge = field.selectionStart === field.selectionEnd &&
      field.selectionStart === (e.key === "ArrowLeft" ? 0 : query.length);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (enabled.length) setActive((index + (e.key === "ArrowDown" ? 1 : -1) + enabled.length) % enabled.length);
    } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && atEdge && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
      const next = categories.indexOf(category) + (e.key === "ArrowLeft" ? -1 : 1);
      selectCategory(categories[(next + categories.length) % categories.length]);
    } else if (e.key === "Enter") run(selectedItem, e.metaKey || e.ctrlKey);
    else if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      onClose();
      onNew(query.trim());
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  if (rename) return <NameDialog title="Rename thread" initial={rename.title} onClose={onClose}
    onSave={title => invoke<void>("rename_session", { sessionId: rename.sessionId, title })} />;

  return <Dialog open onOpenChange={open => !open && onClose()}>
    <DialogContent showClose={false} className="thread-search" aria-describedby={undefined}
      onOpenAutoFocus={e => { e.preventDefault(); input.current?.focus(); }}>
      <DialogTitle className="sr-only">Search workspace</DialogTitle>
      <div className="search-field">
        <input ref={input} placeholder="Search threads, actions, settings..." aria-label="Search workspace"
          role="combobox" aria-controls="thread-results" aria-expanded="true" aria-autocomplete="list"
          aria-activedescendant={selectedItem ? "thread-command-" + index : undefined}
          value={query} onChange={e => { setQuery(e.target.value); setActive(0); }} onKeyDown={keyDown} />
        <button type="button" onClick={() => { onClose(); onNew(query.trim()); }}>New thread <kbd>⇥</kbd></button>
      </div>
      <div className="search-tabs" role="group" aria-label="Search categories" ref={tabs}>
        {categories.map(tab => <button key={tab} type="button" aria-pressed={tab === category}
          onClick={() => selectCategory(tab)}>{tab}</button>)}
      </div>
      <div id="thread-results" ref={list} className="search-results scrollbar-overlay" role="listbox" aria-label="Results">
        {results.map((item, i) => {
          const n = positions.get(item);
          return <div key={item.group + i} role="presentation">
            {item.group !== results[i - 1]?.group && <div className="search-heading">{item.group}</div>}
            <div role="option" aria-disabled={!item.run} aria-selected={item === selectedItem}
              id={item.run ? "thread-command-" + n : undefined}
              onPointerMove={e => { if (n !== undefined && e.pointerType === "mouse" && (e.movementX || e.movementY)) setActive(n); }}
              onMouseDown={e => e.preventDefault()} onClick={e => run(item, e.metaKey || e.ctrlKey)}>
              {item.icon}<span>{item.label}</span>{item.detail && <small>{item.detail}</small>}
            </div>
          </div>;
        })}
        {!results.length && <p role="status">No results found</p>}
      </div>
      <footer>
        <WorkspaceLogo size={16} />
        {selectedItem?.newTab && <span><kbd>⌘↵</kbd> Open in new tab</span>}
        <span><kbd><CornerDownLeft size={12} /></kbd> Open</span>
        <span><kbd>←</kbd><kbd>→</kbd> Category</span>
        <span><kbd>Esc</kbd> Close</span>
      </footer>
    </DialogContent>
  </Dialog>;
}
