import { useCallback, useEffect, useEffectEvent, useId, useRef, useState, useSyncExternalStore, type ClipboardEvent, type KeyboardEvent } from "react";
import { ArrowUp, AtSign, Link2, Paperclip, Plus, Tag, X } from "lucide-react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import AtomAvatar from "@/components/atoms/AtomAvatar";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { readDraft, useDraft } from "@/hooks/useDraft";
import {
  admitFiles, applyReference, fileName, groupReferences, rankReferences, REFERENCE_LABELS,
  type BoardAttachAnswer, type BoardFile, type BoardReference,
} from "@/lib/board/context";
import type { BoardOwner } from "@/lib/board/types";
import { channel } from "@/lib/channel";
import { applyMention, mentionSpan } from "@/lib/mention";
import { invoke, LOCAL } from "@/lib/transport";
import { cn } from "@/lib/utils";
import { BoardFiles, ReferenceIcon, type PendingFile } from "./BoardFiles";
import { BoardOwnerAvatar, useBoardOwner } from "./BoardOwner";
import "./board.css";

export type BoardMention = {
  id: string;
  name: string;
  handle: string;
  role: string;
  wakes: boolean;
  look?: string;
};

/// What a send carries: the text, labels where the composer offers them, and
/// the ids of files already on the board.
export type BoardSend = (text: string, labels?: Record<string, string>, attachments?: string[]) => Promise<void>;

const sendingDrafts = new Set<string>();
/// The most mentions the picker lists at once, across every kind.
const PICKER_REFERENCES = 24;

/// Files pinned to each composer, kept outside it so a thread pane closed and
/// opened again, or a channel switched away from and back, finds them still
/// there, as its draft text is. Not persisted: they are already on the board,
/// readable by the owner alone until a post carries them.
const pinned = new Map<string, BoardFile[]>();
const pins = channel<void>();
const NONE: BoardFile[] = [];
function setPinned(key: string, files: BoardFile[]) {
  if (files.length) pinned.set(key, files);
  else pinned.delete(key);
  pins.emit();
}
function usePinned(key: string): BoardFile[] {
  return useSyncExternalStore(pins.subscribe, useCallback(() => pinned.get(key) ?? NONE, [key]));
}

type Option =
  | { id: string; type: "atom"; atom: BoardMention }
  | { id: string; type: "owner"; owner: BoardOwner }
  | { id: string; type: "ref"; ref: BoardReference };

export function BoardComposer({ placeholder, mentions = [], onSend, disabled, allowLabels, mentionRequest, draftKey }: {
  placeholder: string;
  mentions?: readonly BoardMention[];
  onSend: BoardSend;
  disabled?: boolean;
  allowLabels?: boolean;
  mentionRequest?: { postId: string };
  draftKey?: string;
}) {
  const form = useRef<HTMLFormElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const key = draftKey ?? `board-composer:${listId}`;
  const [text, setText] = useDraft(key);
  const files = usePinned(key);
  const [pending, setPending] = useState<PendingFile[]>([]);
  const [notice, setNotice] = useState("");
  const [dragging, setDragging] = useState(false);
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [mentionOnlyFollowers, setMentionOnlyFollowers] = useState(false);
  const [lit, setLit] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [labelInput, setLabelInput] = useState<string | null>(null);
  const [found, setFound] = useState<BoardReference[]>([]);

  function insert(value: string) {
    const field = box.current;
    if (!field) return;
    const start = field.selectionStart;
    const prefix = start && !/\s/.test(text[start - 1]) ? " " : "";
    const head = text.slice(0, start) + prefix + value;
    setText(head + text.slice(field.selectionEnd));
    setCaret(head.length);
    setFocused(true);
    setDismissed(false);
    setLit(0);
    requestAnimationFrame(() => { field.focus(); field.setSelectionRange(head.length, head.length); });
  }

  /// Copies `paths` onto the board as they are picked, so the tray draws what
  /// the post will carry and a refusal arrives before the message is written.
  async function attach(paths: string[]) {
    if (!paths.length) return;
    const { accepted, refused } = admitFiles(files.length + pending.length, paths.map((path) => ({ path, name: fileName(path) })));
    const reasons = refused.map((r) => r.reason);
    setNotice(reasons.join(" "));
    if (!accepted.length) return;
    const waiting = accepted.map((file) => ({ key: `${file.path}\n${crypto.randomUUID()}`, name: file.name }));
    setPending((current) => [...current, ...waiting]);
    try {
      const answers = await invoke<BoardAttachAnswer[]>("board_attach", { paths: accepted.map((file) => file.path) }, LOCAL);
      const stored = answers.flatMap((answer) => "id" in answer ? [answer] : []);
      const failed = answers.flatMap((answer) => "error" in answer ? [`${fileName(answer.path)}: ${answer.error}`] : []);
      // Read at landing, not at the start: a remove or a send may have moved the tray meanwhile.
      const now = pinned.get(key) ?? NONE;
      const room = admitFiles(now.length, stored);
      setPinned(key, [...now, ...room.accepted]);
      setNotice([...reasons, ...failed, ...room.refused.map((r) => r.reason)].join(" "));
    } catch (reason) {
      setNotice([...reasons, String(reason)].join(" "));
    } finally {
      const done = new Set(waiting.map((file) => file.key));
      setPending((current) => current.filter((file) => !done.has(file.key)));
    }
  }
  const attachEvent = useEffectEvent((paths: string[]) => void attach(paths));

  async function pick() {
    let picked: string | string[] | null;
    try {
      picked = await openDialog({ multiple: true, title: "Attach files" });
    } catch (reason) {
      setNotice(String(reason));
      return;
    }
    if (picked) await attach(Array.isArray(picked) ? picked : [picked]);
  }

  /// A copied file or screenshot, read off the system pasteboard: the webview
  /// hands files over as bytes with no path, and the board copies from a path.
  function paste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (![...event.clipboardData.types].includes("Files")) return;
    event.preventDefault();
    void invoke<string[]>("paste_attachments").then(attach, (reason) => setNotice(String(reason)));
  }

  // Tauri takes the native drop before the page sees it, with paths rather than
  // `File`s. Two composers can be on screen, a channel's and a thread's, so a
  // drop belongs to the one whose surface it lands on.
  useEffect(() => {
    if (disabled) return;
    let webview;
    try {
      webview = getCurrentWebview();
    } catch {
      return;
    }
    let live = true;
    let unlisten: (() => void) | undefined;
    const over = (position: { x: number; y: number }) => {
      const zone = form.current?.closest("[data-board-drop]") ?? form.current;
      const target = document.elementFromPoint(position.x / devicePixelRatio, position.y / devicePixelRatio);
      return !!zone && !!target && zone.contains(target);
    };
    void webview.onDragDropEvent(({ payload }) => {
      if (payload.type === "enter" || payload.type === "over") setDragging(over(payload.position));
      else if (payload.type === "drop") {
        setDragging(false);
        if (over(payload.position)) attachEvent(payload.paths);
      } else setDragging(false);
    }).then((off) => {
      if (live) unlisten = off;
      else off();
    }, () => {});
    return () => {
      live = false;
      unlisten?.();
    };
  }, [disabled]);

  const wake = useEffectEvent(() => {
    setMentionOnlyFollowers(true);
    insert("@");
  });
  useEffect(() => {
    if (!mentionRequest) return;
    const frame = requestAnimationFrame(() => wake());
    return () => cancelAnimationFrame(frame);
  }, [mentionRequest]);

  const span = focused && !dismissed ? mentionSpan(text, caret, "@#") : null;
  const query = span?.query.toLowerCase() ?? "";
  const searching = !!span && !mentionOnlyFollowers;
  // One search per pause in typing; what arrives is ranked again against the
  // text typed since, so the list never shows a match the query has left.
  useEffect(() => {
    if (!searching) return;
    let live = true;
    const timer = setTimeout(() => {
      void invoke<BoardReference[]>("board_references", { query }, LOCAL).then((refs) => {
        if (live) setFound(refs);
      }, () => {});
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [searching, query]);

  const matches = span?.trigger === "@" ? mentions.filter((atom) => `${atom.name} ${atom.handle}`.toLowerCase().includes(query)) : [];
  const followers = matches.filter((atom) => atom.wakes);
  const others = mentionOnlyFollowers ? [] : matches.filter((atom) => !atom.wakes);
  const owner = useBoardOwner();
  const people: Option[] = span?.trigger === "@" && !mentionOnlyFollowers && owner
    && `${owner.name} @${owner.handle}`.toLowerCase().includes(query)
    ? [{ id: `owner-${owner.handle}`, type: "owner", owner }] : [];
  const refGroups = searching ? groupReferences(rankReferences(query, found).slice(0, PICKER_REFERENCES)) : [];
  const atomOption = (atom: BoardMention): Option => ({ id: `atom-${atom.id}`, type: "atom", atom });
  const refOption = (ref: BoardReference): Option => ({ id: `ref-${ref.kind}-${ref.id}`, type: "ref", ref });
  const options: Option[] = [
    ...followers.map(atomOption),
    ...others.map(atomOption),
    ...people,
    ...refGroups.flatMap((group) => group.refs.map(refOption)),
  ];
  const open = !!span && options.length > 0;
  const active = options[lit] ?? options[0];
  const canSend = !disabled && !busy && !pending.length && (!!text.trim() || files.length > 0);

  function choose(option: Option) {
    if (!span) return;
    const next = option.type === "atom" ? applyMention(text, span, option.atom.handle.replace(/^@/, ""))
      : option.type === "owner" ? applyMention(text, span, option.owner.handle)
        : applyReference(text, span, option.ref);
    setText(next.text);
    setCaret(next.caret);
    setDismissed(true);
    setMentionOnlyFollowers(false);
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(next.caret, next.caret);
    });
  }

  async function send() {
    if (!canSend || sendingDrafts.has(key)) return;
    sendingDrafts.add(key);
    setBusy(true);
    setError("");
    const sent = files;
    try {
      await onSend(text.trim(), Object.keys(labels).length ? labels : undefined, sent.length ? sent.map((file) => file.id) : undefined);
      if (readDraft(key) === text) setText("");
      const ids = new Set(sent.map((file) => file.id));
      setPinned(key, (pinned.get(key) ?? NONE).filter((file) => !ids.has(file.id)));
      setNotice("");
      setCaret(0);
      setLabels({});
      setLabelInput(null);
    } catch (reason) {
      setError(String(reason));
    } finally {
      sendingDrafts.delete(key);
      setBusy(false);
    }
  }

  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      const next = (options.indexOf(active) + direction + options.length) % options.length;
      setLit(next);
      document.getElementById(`${listId}-${options[next].id}`)?.scrollIntoView({ block: "nearest" });
    } else if (open && event.key === "Escape") {
      event.stopPropagation();
      setDismissed(true);
    } else if (open && (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey))) {
      event.preventDefault();
      choose(active);
    } else if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      void send();
    }
  }

  const row = (option: Option) => (
    <div key={option.id} role="option" aria-selected={active?.id === option.id} id={`${listId}-${option.id}`}
      className="board-mention-option" onPointerEnter={() => setLit(options.indexOf(option))}
      onMouseDown={(event) => event.preventDefault()} onClick={() => choose(option)}>
      {option.type === "atom" ? <>
        <AtomAvatar look={option.atom.look ?? "molecule"} presence="idle" size={16} />
        <span className="truncate">{option.atom.name}</span>
        <span className="truncate text-muted-foreground">{option.atom.handle}</span>
        <span className="ml-auto truncate pl-2 text-muted-foreground">{option.atom.wakes ? option.atom.role : "Doesn’t follow this channel"}</span>
      </> : option.type === "owner" ? <>
        <BoardOwnerAvatar owner={option.owner} size={16} />
        <span className="truncate">{option.owner.name}</span>
        <span className="truncate text-muted-foreground">@{option.owner.handle}</span>
      </> : <>
        <ReferenceIcon kind={option.ref.kind} />
        <span className="truncate">{option.ref.title}</span>
        {option.ref.detail && <span className="ml-auto truncate pl-2 text-muted-foreground">{option.ref.detail}</span>}
      </>}
    </div>
  );
  const group = (name: string, rows: Option[]) => rows.length > 0 && (
    <div key={name} role="group" aria-label={name} className="board-mention-group">
      <div className="board-mention-group-label">{name}</div>
      {rows.map(row)}
    </div>
  );

  return (
    <form ref={form} className="board-composer" data-dragging={dragging || undefined}
      onSubmit={(event) => { event.preventDefault(); void send(); }}>
      {open && <div className="board-mention-picker" role="listbox" aria-label={span?.trigger === "#" ? "Mention a Carbon item" : "Mention an Atom or a Carbon item"} id={listId}>
        {group("Wakes and answers here", followers.map(atomOption))}
        {group("Mention only, won’t wake", others.map(atomOption))}
        {group("People", people)}
        {refGroups.map(({ kind, refs }) => group(REFERENCE_LABELS[kind], refs.map(refOption)))}
      </div>}
      <BoardFiles files={files} pending={pending} compact onRemove={busy ? undefined : (id) => setPinned(key, files.filter((file) => file.id !== id))} />
      <textarea ref={box} aria-label={placeholder} placeholder={placeholder} value={text}
        aria-autocomplete="list" aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active ? `${listId}-${active.id}` : undefined}
        rows={1} disabled={disabled || busy}
        onFocus={(event) => { setFocused(true); setCaret(event.currentTarget.selectionStart); }} onBlur={() => { setFocused(false); setMentionOnlyFollowers(false); }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onPaste={paste}
        onChange={(event) => {
          setText(event.currentTarget.value);
          setCaret(event.currentTarget.selectionStart);
          setDismissed(false);
          setLit(0);
        }}
        onKeyDown={keyDown} />
      {notice && <p role="status" className="board-composer-notice">{notice}</p>}
      {error && <p role="alert" className="px-4 pb-1 text-xs text-destructive">{error}</p>}
      {allowLabels && (Object.keys(labels).length > 0 || labelInput !== null) && (
        <div className="flex flex-wrap items-center gap-1 px-4 pb-1 text-xs">
          {Object.entries(labels).map(([name, value]) => (
            <button type="button" className="board-chip" key={name} aria-label={`Remove label ${name}`} onClick={() => {
              const next = { ...labels };
              delete next[name];
              setLabels(next);
            }}>{name}={value}<X className="size-3" /></button>
          ))}
          {labelInput !== null && <Input autoFocus value={labelInput} aria-label="Label key and value" placeholder="key=value"
            className="h-6 w-40"
            onChange={(event) => setLabelInput(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setLabelInput(null);
              if (event.key !== "Enter") return;
              event.preventDefault();
              const separator = labelInput.indexOf("=");
              if (separator <= 0) return;
              const name = labelInput.slice(0, separator).trim();
              const value = labelInput.slice(separator + 1).trim();
              if (!name || !value) return;
              setLabels((current) => ({ ...current, [name]: value }));
              setLabelInput(null);
            }} />}
        </div>
      )}
      <div className="board-composer-actions">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Attach or insert" disabled={disabled || busy}>
              <Plus className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top">
            <DropdownMenuItem onSelect={() => void pick()}><Paperclip />Attach files…</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => insert("[label](https://)")}><Link2 />Insert a link</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {allowLabels && <Button type="button" size="sm" variant="ghost" className="text-muted-foreground"
          onClick={() => setLabelInput((value) => value === null ? "" : null)}><Tag />Labels</Button>}
        <Button type="button" size="sm" variant="ghost" className={cn("text-muted-foreground")}
          onClick={() => { setMentionOnlyFollowers(false); insert(mentions.length ? "@" : "#"); }}><AtSign />Mention</Button>
        <Button type="submit" size="icon-sm" className="board-send ml-auto rounded-full" aria-label="Send" disabled={!canSend}>
          <ArrowUp className="size-4" />
        </Button>
      </div>
    </form>
  );
}
