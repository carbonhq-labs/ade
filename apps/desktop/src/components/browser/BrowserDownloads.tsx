import { FILE_MANAGER, SHOW_IN_FILES } from "@/lib/platform";
import { ArrowDown, Check, CodeXml, Download, Ellipsis, File, FolderOpen, Image, X } from "lucide-react";
import { Popover } from "radix-ui";
import { useId, useState } from "react";

import FileIcon from "@/components/FileIcon";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useCopied } from "@/hooks/useCopied";
import {
  browserDownloadAction,
  cancelBrowserDownload,
  dismissDownloadNotice,
  refreshBrowserDownloads,
  useBrowserDownloads,
  useDownloadNotice,
  type BrowserDownload,
} from "@/lib/browserDownloads";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const surface = "bg-[color-mix(in_srgb,var(--surface-card),rgb(from_var(--background)_r_g_b_/_1)_40%)] text-popover-foreground";
const surfaceShape = "rounded-2xl p-(--downloads-inset) [--downloads-inset:var(--spacing)] [--downloads-inner-radius:calc(var(--radius-2xl)-var(--downloads-inset))]";
const itemShape = "rounded-(--downloads-inner-radius)";
const rowControlShape = "rounded-[calc(var(--downloads-inner-radius)-var(--download-row-inset))]";
const quietIcon = "text-[color:color-mix(in_srgb,var(--muted-foreground)_75%,var(--surface-card))] hover:text-foreground aria-expanded:text-foreground";

function description(entry: BrowserDownload) {
  const time = clock.format(entry.at);
  switch (entry.state) {
    case "saved": {
      const state = entry.available ? "Downloaded" : "File moved or deleted";
      const size = entry.size < 1000 ? `${entry.size} ${entry.size === 1 ? "byte" : "bytes"}` : formatBytes(entry.size);
      return `${state} · ${size} · ${time}`;
    }
    case "receiving":
      return entry.progress === null ? `Downloading… · ${time}` : `Downloading · ${entry.progress}% · ${time}`;
    case "failed":
      return `Download failed · ${time}`;
    case "canceled":
      return `Canceled · ${time}`;
  }
}

function DownloadIcon({ name }: { name: string }) {
  const extension = name.split(".").pop()?.toLowerCase();
  const Icon = /^(png|jpe?g|gif|webp|svg|avif|heic|tiff?|bmp|ico)$/.test(extension ?? "") ? Image
    : /^(html?|css|js|ts|jsx|tsx|json|xml|md|rs|py)$/.test(extension ?? "") ? CodeXml : File;
  return (
    <span aria-hidden className={cn("flex size-8 shrink-0 items-center justify-center bg-foreground/5 text-muted-foreground", rowControlShape)}>
      {extension === "pdf" ? <FileIcon path={name} className="size-4" /> : <Icon className="size-3.5" />}
    </span>
  );
}

function DownloadRow({ entry, run, copy }: {
  entry: BrowserDownload;
  run: (operation: Promise<void>) => void;
  copy: (text: string, label: string) => void;
}) {
  const saved = entry.state === "saved" ? entry : null;
  const available = !!saved?.available;
  const reveal = () => run(browserDownloadAction({ kind: "reveal", id: entry.id }));
  const open = () => run(browserDownloadAction({ kind: "open", id: entry.id }));
  const itemClass = cn("h-[27px] px-2 text-[12px]/[17px]", itemShape);

  return (
    <li className={cn("group flex h-[calc(var(--spacing)*8+var(--download-row-inset)*2)] items-center gap-3 px-(--download-row-inset) [--download-row-inset:9px] hover:bg-foreground/6 focus-within:bg-foreground/6 has-[[data-state=open]]:bg-foreground/6", itemShape)}>
      <DownloadIcon name={entry.name} />
      <div className="min-w-0 flex-1">
        <button type="button" disabled={!available} title={entry.name} onClick={open}
          className="block w-full truncate rounded text-left text-[12px]/[17px] enabled:cursor-pointer focus-visible:outline-2 focus-visible:outline-ring">
          {entry.name}
        </button>
        <p title={entry.state === "failed" ? entry.error : undefined}
          className="mt-px truncate text-[11px]/[17px] font-medium text-[color:color-mix(in_srgb,var(--muted-foreground)_80%,var(--surface-card))]">
          {description(entry)}
        </p>
      </div>
      <div className="flex items-center">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button type="button" variant="ghost" size="icon"
              className={cn(quietIcon, rowControlShape, "hover:bg-transparent dark:hover:bg-transparent")} aria-label={SHOW_IN_FILES}
              disabled={!available} onClick={reveal}>
              <FolderOpen className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" className="z-[80]">{SHOW_IN_FILES}</TooltipContent>
        </Tooltip>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon"
              className={cn(quietIcon, rowControlShape, "hover:bg-transparent aria-expanded:bg-transparent dark:hover:bg-transparent")}
              aria-label={`Actions for ${entry.name}`}>
              <Ellipsis className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" alignOffset={3} sideOffset={3} collisionPadding={8}
            className={cn("z-[70] w-[220px] max-w-[calc(100vw-16px)] min-w-0 shadow-md ring-1 ring-foreground/12 ring-inset", surface, surfaceShape)}>
            {entry.state === "receiving" ? (
              <DropdownMenuItem className={itemClass} onSelect={() => run(cancelBrowserDownload(entry.sessionId, entry.id))}>Cancel</DropdownMenuItem>
            ) : (
              <>
                <DropdownMenuItem className={itemClass} disabled={!available} onSelect={open}>Open</DropdownMenuItem>
                <DropdownMenuItem className={itemClass} disabled={!available} onSelect={reveal}>{SHOW_IN_FILES}</DropdownMenuItem>
              </>
            )}
            <DropdownMenuItem className={itemClass} disabled={!entry.url} onSelect={() => copy(entry.url, "Address copied")}>Copy address</DropdownMenuItem>
            <DropdownMenuItem className={itemClass} disabled={!saved} onSelect={() => saved && copy(saved.path, "Path copied")}>Copy path</DropdownMenuItem>
            {entry.state !== "receiving" && <>
              <DropdownMenuSeparator className="mx-2 my-[5px]" />
              <DropdownMenuItem className={itemClass} onSelect={() => run(browserDownloadAction({ kind: "remove", id: entry.id }))}>
                Remove from list
              </DropdownMenuItem>
            </>}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  );
}

export default function BrowserDownloads({ className }: { className?: string }) {
  const entries = useBrowserDownloads();
  const active = entries.find((entry) => entry.state === "receiving");
  const title = useId();
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, copy] = useCopied();

  const run = (operation: Promise<void>) => {
    setProblem(null);
    void operation.catch((error: unknown) => {
      setProblem(String(error));
      void refreshBrowserDownloads().catch(() => undefined);
    });
  };

  return (
    <Popover.Root modal onOpenChange={(open) => {
      if (!open) return;
      setProblem(null);
      setLoading(true);
      void refreshBrowserDownloads()
        .catch(() => setProblem("Couldn’t load download history."))
        .finally(() => setLoading(false));
    }}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Popover.Trigger asChild>
            <Button type="button" variant="ghost" size="icon" className={cn(className, active && "text-(--accent-mention)")}
              aria-label="Downloads">
              {active ? (
                <span className="relative grid size-4 place-items-center" aria-hidden>
                  <span className={cn("absolute inset-0 rounded-full [mask-image:radial-gradient(transparent_5.5px,black_6px)]",
                    active.progress === null && "motion-safe:animate-spin")}
                    style={{ background: `conic-gradient(currentColor ${active.progress ?? 25}%, color-mix(in srgb, currentColor 22%, transparent) 0)` }} />
                  <ArrowDown className="size-2.5" />
                </span>
              ) : <Download className="size-4" />}
            </Button>
          </Popover.Trigger>
        </TooltipTrigger>
        <TooltipContent side="top">Downloads</TooltipContent>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={5} collisionPadding={4} aria-labelledby={title}
          className={cn("z-[60] flex max-h-[min(489px,var(--radix-popover-content-available-height))] w-[360px] max-w-[calc(100vw-8px)] flex-col overflow-hidden shadow-(--shadow-surface) outline-none", surface, surfaceShape)}>
          <div className="flex h-8 shrink-0 items-center justify-between pl-2">
            <h2 id={title} className="text-[13px]/[18px] font-medium">Downloads</h2>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button type="button" variant="ghost" size="icon" className={cn(quietIcon, itemShape)} aria-label={`Show Downloads folder in ${FILE_MANAGER}`}
                  onClick={() => run(browserDownloadAction({ kind: "folder" }))}>
                  <FolderOpen className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" className="z-[80]">{`Show Downloads folder in ${FILE_MANAGER}`}</TooltipContent>
            </Tooltip>
          </div>
          {problem && <p role="alert" className="px-2 py-1 text-xs text-destructive">{problem}</p>}
          <span role="status" className="sr-only">{copied}</span>
          {entries.length ? (
            <ul className="min-h-0 space-y-1 overflow-y-auto overscroll-contain rounded-b-(--downloads-inner-radius) [scrollbar-width:none]">
              {entries.map((entry) => <DownloadRow key={entry.id} entry={entry} run={run}
                copy={(text, label) => void copy(text, label).then((ok) => { if (!ok) setProblem("Couldn’t copy to the clipboard."); })} />)}
            </ul>
          ) : !problem && (
            <p className="px-2 py-4 text-xs text-muted-foreground">{loading ? "Loading downloads…" : "No downloads yet"}</p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function BrowserDownloadNotice({ sessionId }: { sessionId: string }) {
  const notice = useDownloadNotice(sessionId);
  const [problem, setProblem] = useState<{ id: string; message: string } | null>(null);
  if (!notice) return null;

  return (
    <div role={notice.state === "failed" ? "alert" : "status"}
      className={cn("flex items-center gap-2 border-b border-border bg-card px-3 py-1 text-ui",
        notice.state === "failed" && "text-destructive")}>
      {notice.state === "saved" ? (
        <>
          <Check aria-hidden className="size-3.5 shrink-0 text-accent-add" />
          <span className="min-w-0 flex-1 truncate" title={notice.path}>
            {problem?.id === notice.id ? problem.message : `Saved to ${notice.path}`}
          </span>
          <Button type="button" variant="ghost" size="sm" onClick={() => {
            setProblem(null);
            void browserDownloadAction({ kind: "reveal", id: notice.id })
              .catch((error: unknown) => setProblem({ id: notice.id, message: String(error) }));
          }}>{SHOW_IN_FILES}</Button>
        </>
      ) : (
        <span className="min-w-0 flex-1 break-words">Couldn’t download {notice.name}. {notice.error}</span>
      )}
      <Button type="button" variant="ghost" size="icon-xs" aria-label="Dismiss download notice"
        onClick={() => dismissDownloadNotice(sessionId)}>
        <X />
      </Button>
    </div>
  );
}
