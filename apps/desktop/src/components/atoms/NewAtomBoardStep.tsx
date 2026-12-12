import { useEffect, useId, useRef, useState } from "react";
import { Check, Lock, UsersRound, X } from "lucide-react";
import { Popover } from "radix-ui";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { cn } from "@/lib/utils";
import { BOARD_FOLLOW_MODES, MAX_FOLLOWS, matchChannels, sharedPicks, toggleChannel, type BoardStep } from "./newAtomFollows";
import type { BoardFollowMode } from "./types";

/// New Atom's second step: the Board channels the Atom follows besides its
/// own, and one mode for all of them. Never blocks Create.
export default function NewAtomBoardStep({ step, picked, mode, onPick, onMode }: {
  step: BoardStep;
  picked: string[];
  mode: BoardFollowMode;
  onPick: (picked: string[]) => void;
  onMode: (mode: BoardFollowMode) => void;
}) {
  const shared = sharedPicks(step, picked);
  const isShared = (path: string) => step.state === "ready" && step.channels.some((c) => c.path === path && c.shared);
  return (
    <div className="grid min-w-0 gap-3">
      <p className="text-ui text-muted-foreground">
        It always follows its own private channel. Pick other channels for it to follow.
      </p>
      {step.state === "loading" && <p role="status" className="text-ui text-muted-foreground">Loading Board channels…</p>}
      {(step.state === "unavailable" || step.state === "empty") && (
        <p role="status" className="rounded-lg border border-border bg-card px-3 py-2 text-ui text-muted-foreground">{step.notice}</p>
      )}
      {step.state === "ready" && (
        <>
          <ChannelPicker channels={step.channels} picked={picked} onChange={onPick} />
          {picked.length > 0 && (
            <ul aria-label="Followed channels" className="flex min-w-0 flex-wrap gap-1.5">
              {picked.map((channel) => (
                <li key={channel} className="flex min-w-0 max-w-full items-center gap-1 rounded-md border border-border bg-card py-0.5 pr-0.5 pl-2 text-ui">
                  <AccessMark shared={isShared(channel)} />
                  <span className="truncate" title={channel}>{channel}</span>
                  <Button type="button" variant="ghost" size="icon-xs" aria-label={`Don't follow ${channel}`}
                    onClick={() => onPick(toggleChannel(picked, channel))}><X /></Button>
                </li>
              ))}
            </ul>
          )}
          {shared.length > 0 && (
            <p role="note" className="flex gap-1.5 text-ui text-muted-foreground">
              <UsersRound aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span>
                Others can read {shared.join(", ")}. It can follow {shared.length > 1 ? "them" : "it"}, but won't post there until you allow posting in that channel.
              </span>
            </p>
          )}
          <div className="grid min-w-0 gap-1.5">
            <div className="flex min-w-0 items-center justify-between gap-2">
              <span aria-hidden className="shrink-0 text-ui font-medium">Wakes on</span>
              <SelectField
                label="Messages that wake this Atom in these channels"
                value={mode}
                options={BOARD_FOLLOW_MODES}
                onChange={onMode}
                className="max-w-full gap-2.5"
              />
            </div>
            <p className="text-ui text-muted-foreground">
              Applies to every channel picked. Follow-ups are new replies in threads this Atom has replied to. Change any channel later in the Atom's panel.
            </p>
          </div>
        </>
      )}
    </div>
  );
}

/// A searchable multi-select: the list stays open while channels are toggled,
/// the way `TimezoneField` keeps one open for a single pick.
function ChannelPicker({ channels, picked, onChange }: {
  channels: { path: string; shared: boolean }[];
  picked: string[];
  onChange: (picked: string[]) => void;
}) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const activeRow = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const matches = matchChannels(channels, query);
  const expanded = open && matches.length > 0;
  const chosen = new Set(picked);
  const full = picked.length >= MAX_FOLLOWS;
  const activeChannel = active === null ? undefined : matches[active];

  // Clears the search too, so a closed picker shows how many are selected.
  const close = () => {
    setOpen(false);
    setActive(null);
    setQuery("");
  };
  const toggle = (path: string) => {
    if (full && !chosen.has(path)) return;
    onChange(toggleChannel(picked, path));
  };
  useEffect(() => {
    activeRow.current?.scrollIntoView({ block: "nearest" });
  }, [active, expanded]);

  return (
    <div className="grid min-w-0 gap-1">
      <Popover.Root open={expanded} onOpenChange={(next) => next ? setOpen(true) : close()}>
        <Popover.Anchor asChild>
          <Input
            ref={inputRef}
            autoFocus
            role="combobox"
            aria-label="Channels to follow"
            aria-autocomplete="list"
            aria-expanded={expanded}
            aria-controls={expanded ? id : undefined}
            aria-activedescendant={expanded && activeChannel ? `${id}-${active}` : undefined}
            placeholder={picked.length ? `${picked.length} selected · search channels` : "Search channels"}
            value={query}
            onClick={() => setOpen(true)}
            onBlur={close}
            onChange={(event) => {
              setQuery(event.target.value);
              setOpen(true);
              setActive(null);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              if (matches.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                setOpen(true);
                setActive((index) => ((index ?? (step > 0 ? -1 : 0)) + step + matches.length) % matches.length);
              } else if (event.key === "Enter" && expanded) {
                // An open list owns Enter, so a pick never submits the form.
                event.preventDefault();
                if (activeChannel) toggle(activeChannel.path);
              }
            }}
          />
        </Popover.Anchor>
        <Popover.Portal>
          <Popover.Content
            sideOffset={4}
            collisionPadding={8}
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onInteractOutside={(event) => {
              if (event.target === inputRef.current) event.preventDefault();
            }}
            onEscapeKeyDown={(event) => {
              event.preventDefault();
              close();
            }}
            className="z-50 w-(--radix-popover-trigger-width) max-w-(--radix-popover-content-available-width) overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 backdrop-blur-xl"
          >
            <div id={id} role="listbox" aria-label="Board channels" aria-multiselectable="true"
              className="max-h-[min(15rem,var(--radix-popover-content-available-height))] overflow-y-auto p-1">
              {matches.map((channel, index) => {
                const selected = chosen.has(channel.path);
                return (
                  <div
                    key={channel.path}
                    id={`${id}-${index}`}
                    ref={active === index ? activeRow : undefined}
                    role="option"
                    aria-selected={selected}
                    aria-disabled={full && !selected ? true : undefined}
                    data-active={active === index || undefined}
                    className={cn(
                      "flex cursor-default items-center gap-2 rounded-md px-2 py-1 text-ui select-none hover:bg-accent hover:text-accent-foreground data-active:bg-accent data-active:text-accent-foreground",
                      full && !selected && "opacity-50",
                    )}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => toggle(channel.path)}
                  >
                    <Check aria-hidden className={cn("size-3.5 shrink-0", !selected && "invisible")} />
                    <AccessMark shared={channel.shared} />
                    <span className="min-w-0 flex-1 break-words">{channel.path}</span>
                  </div>
                );
              })}
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {open && query && matches.length === 0 && (
        <p role="status" className="px-1 text-ui text-muted-foreground">No channel matches “{query}”.</p>
      )}
      {full && <p role="status" className="px-1 text-ui text-muted-foreground">An Atom follows {MAX_FOLLOWS} channels at most.</p>}
    </div>
  );
}

/// The Board page's mark for who reads a channel: a lock when only the user
/// does, people when someone else does too.
function AccessMark({ shared }: { shared: boolean }) {
  const Mark = shared ? UsersRound : Lock;
  // Text rather than an icon label, since an option's name skips an SVG's.
  return (
    <>
      <Mark aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      <span className="sr-only">{shared ? "Shared channel, " : "Private channel, "}</span>
    </>
  );
}
