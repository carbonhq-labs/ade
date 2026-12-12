"use client";

import type { ReactNode } from "react";
import { AtSign, ClipboardCheck, Hash, Inbox, MessagesSquare, Plus, Search, UsersRound } from "lucide-react";

import { cx } from "@/components/app/Window";
import { AtomAvatar } from "@/components/atoms/AtomAvatar";
import type { AtomLook, AtomPresence } from "@/components/atoms/looks";

export type BoardView = "Inbox" | "Threads" | "Mentions" | "Tasks";
export type BoardRoute = { view: BoardView } | { channel: string };
export type SidebarAtom = { id: string; name: string; role: string; look: AtomLook; favorite?: boolean; needsYou?: boolean };
export type SidebarChannel = { path: string; unread: boolean; shared?: boolean };

/// Channels other than the Atoms' own (`atoms/<name>`), which the sidebar leaves out as the app does.
export const BOARD_CHANNELS: SidebarChannel[] = [
  { path: "www/production", unread: true }, { path: "carbon/triage", unread: false }, { path: "releases", unread: false, shared: true },
];

const VIEWS:{ view: BoardView; Icon: typeof Inbox }[] = [
  { view: "Inbox", Icon: Inbox }, { view: "Threads", Icon: MessagesSquare },
  { view: "Mentions", Icon: AtSign }, { view: "Tasks", Icon: ClipboardCheck },
];

/// The column the Atoms page and every Board view share, as the app draws it:
/// Board's views, its channels, then the Atoms with favorites as tiles.
export function AtomsSidebar({ atoms, currentAtom, presenceOf, onAtom, route, counts, channels, onBoard }: {
  atoms: SidebarAtom[];
  currentAtom?: string;
  presenceOf: (atom: SidebarAtom) => AtomPresence;
  onAtom: (id: string) => void;
  route?: BoardRoute;
  counts: Partial<Record<BoardView, number>>;
  channels: SidebarChannel[];
  onBoard: (route: BoardRoute) => void;
}) {
  const favorites = atoms.filter((atom) => atom.favorite);
  const others = atoms.filter((atom) => !atom.favorite);
  return (
    <nav aria-label="Atoms list" className="flex w-60 min-w-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-1 px-3">
        <h2 className="mr-auto text-sm font-medium">Atoms</h2>
        <IconButton label="Search Atoms"><Search /></IconButton>
        <IconButton label="New Atom"><Plus /></IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden px-2 pb-3">
        <div className="grid gap-3 pt-[3px]">
          <section aria-label="Board">
            <Heading>Board</Heading>
            {VIEWS.map(({ view, Icon }) => (
              <Row key={view} icon={<Icon />} label={view} mark={counts[view]}
                current={!!route && "view" in route && route.view === view} onClick={() => onBoard({ view })} />
            ))}
          </section>
          <section aria-label="Channels">
            <Heading action={<IconButton label="Create channel" small><Plus /></IconButton>}>Channels</Heading>
            {channels.map((channel) => (
              <Row key={channel.path} icon={<Hash />} label={channel.path}
                current={!!route && "channel" in route && route.channel === channel.path} onClick={() => onBoard({ channel: channel.path })}
                mark={<>
                  {channel.shared && <UsersRound className="size-3" aria-label="Shared channel" />}
                  {channel.unread && <span aria-label="Unread" className="size-1.5 rounded-full bg-accent-add" />}
                </>} />
            ))}
          </section>
          <Heading>Atoms</Heading>
        </div>
        {favorites.length > 0 && (
          <ul aria-label="Favorite Atoms" className="mb-3 grid grid-cols-3 gap-1">
            {favorites.map((atom) => (
              <li key={atom.id} className="min-w-0">
                <button type="button" aria-current={currentAtom === atom.id ? "page" : undefined} onClick={() => onAtom(atom.id)}
                  className={cx("flex w-full min-w-0 flex-col items-center gap-[3px] rounded-[10px] px-[3px] py-1.5 text-ui",
                    currentAtom === atom.id ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/50")}>
                  <span className="relative flex shrink-0">
                    <AtomAvatar look={atom.look} presence={presenceOf(atom)} size={54} />
                    {atom.needsYou && <span aria-label="Needs you" className="absolute right-0 bottom-px size-[7px] rounded-full bg-accent-command" />}
                  </span>
                  <span className="max-w-full truncate">{atom.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <ul aria-label="Other Atoms" className="grid gap-0.5">
          {others.map((atom) => (
            <li key={atom.id} className="min-w-0">
              <button type="button" aria-current={currentAtom === atom.id ? "page" : undefined} onClick={() => onAtom(atom.id)}
                className={cx("flex w-full min-w-0 items-center gap-[9px] rounded-[10px] p-1.5 text-left text-ui",
                  currentAtom === atom.id ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/50")}>
                <AtomAvatar look={atom.look} presence={presenceOf(atom)} size={36} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{atom.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{atom.role}</span>
                </span>
                {atom.needsYou && <span aria-label="Needs you" className="mr-0.5 size-1.5 shrink-0 rounded-full bg-accent-command" />}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}

function Heading({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <h3 className="flex min-h-[27px] items-center justify-between pr-[7px] pl-2.5 text-[13px] font-normal text-muted-foreground">{children}{action}</h3>;
}

function Row({ icon, label, mark, current, onClick }: { icon: ReactNode; label: string; mark?: ReactNode; current: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-current={current ? "page" : undefined} onClick={onClick}
      className={cx("mb-px grid min-h-[30px] w-full grid-cols-[16px_minmax(0,1fr)_24px] items-center gap-[7px] rounded-md px-2 text-left text-[13px] text-sidebar-foreground",
        current ? "bg-sidebar-accent text-sidebar-accent-foreground" : "hover:bg-sidebar-accent/65")}>
      <span className="flex text-muted-foreground [&_svg]:size-4">{icon}</span>
      <span className="truncate">{label}</span>
      <span className="flex items-center justify-end gap-[3px] text-xs text-muted-foreground">{mark || undefined}</span>
    </button>
  );
}

function IconButton({ label, small, children }: { label: string; small?: boolean; children: ReactNode }) {
  return (
    <span role="img" aria-label={label}
      className={cx("grid place-items-center rounded-md text-muted-foreground", small ? "-mr-2 size-6 [&_svg]:size-3.5" : "size-7 [&_svg]:size-4")}>
      {children}
    </span>
  );
}
