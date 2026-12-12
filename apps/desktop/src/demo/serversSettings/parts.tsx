import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { CheckOutline18, CircleArrowUpOutline18, CopyOutline18, QrcodeOutline18, ArrowRotateClockwiseOutline18 } from "@/components/icons/nucleo";
import CommandChip from "@/components/settings/CommandChip";
import { CancelOrConfirm } from "@/components/settings/InRowConfirm";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import Spinner from "@/components/ui/spinner";
import { useCopied } from "@/hooks/useCopied";
import { cn } from "@/lib/utils";
import { WAKE_HINT, WAKE_PLACEHOLDER } from "@/lib/wake";
import type { Fix, RemoteAccess, ServerInfo } from "@/types/events";
import { act, TOKEN, type Tone } from "./world";

/// A raised surface's edge as a shadow, not a border: a 1px ring plus lift in
/// light, one white ring in dark where layered depth is invisible. Borders stay
/// for what divides — rows, sections, the strip's segments.
export const SURFACE =
  "bg-card shadow-[0_0_0_1px_oklch(0_0_0/0.06),0_1px_2px_-1px_oklch(0_0_0/0.06),0_2px_4px_0_oklch(0_0_0/0.04)] dark:shadow-[0_0_0_1px_oklch(1_0_0/0.08)]";

/// Something that turns up mid-page — a failure, an offer, an opened row —
/// fades in 4px from above. Exits are instant: the reader's eye has moved on.
/// Reduced motion keeps the fade and drops the travel.
export const ENTER =
  "transition-[opacity,translate] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] starting:-translate-y-1 starting:opacity-0 motion-reduce:starting:translate-y-0";

/// `ENTER` once the calling component has painted, and nothing before. What is
/// on screen at mount — page load, a variant switch, picking another machine —
/// starts settled; only what turns up afterwards fades in. A class added to an
/// element already drawn never triggers `@starting-style`, so nothing replays.
export function useEnter(): string {
  const [settled, setSettled] = useState(false);
  useEffect(() => setSettled(true), []);
  return settled ? ENTER : "";
}

/// Press feedback for this demo's own pressables. The app's `Button` keeps its
/// own 1px press, which is the language everything else on the page speaks.
export const PRESS = "transition-[scale,background-color,color] duration-150 ease-out motion-safe:active:scale-[0.96]";

/// Where the demo writes what a control would have done beyond the page.
export const pageLog = (line: string) => window.dispatchEvent(new CustomEvent("demo-log", { detail: line }));

export function Dot({ tone, className }: { tone: Tone; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        // Colour moves at hover speed, so Connecting… to Connected reads as one dot changing.
        "size-1.5 shrink-0 rounded-full transition-[background-color] duration-150 ease-out",
        tone === "ok" && "bg-accent-add",
        tone === "busy" && "animate-pulse bg-accent-command",
        tone === "bad" && "bg-destructive",
        tone === "off" && "bg-muted-foreground/40",
        className,
      )}
    />
  );
}

export function toneText(tone: Tone) {
  return cn(tone === "bad" ? "text-destructive" : tone === "ok" ? "text-foreground" : "text-muted-foreground");
}

// 4px: the strip's 8px less the 3px inset and its 1px border, so the end
// button's hover hugs the strip's corner.
const STRIP_ICON = cn(
  "mx-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[4px] text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
  PRESS,
);

/// Copy turning into a check and back: both glyphs stay mounted and cross-fade,
/// so the swap animates both ways with no motion library.
export function CopyGlyph({ done }: { done: boolean }) {
  const swap = "transition-[opacity,filter,scale] duration-300 ease-[cubic-bezier(0.2,0,0,1)]";
  const shown = "scale-100 opacity-100 blur-0";
  const hidden = "scale-[0.25] opacity-0 blur-[4px]";
  return (
    <span className="relative flex size-3.5">
      <CheckOutline18 aria-hidden className={cn("absolute inset-0 size-3.5", swap, done ? shown : hidden)} />
      <CopyOutline18 aria-hidden className={cn("size-3.5", swap, done ? hidden : shown)} />
    </span>
  );
}

/// The address, the token and the phone's QR in one bordered strip, as the
/// current page draws it — every variant keeps the shape, only where it sits moves.
export function RemoteStrip({ remote, className }: { remote: RemoteAccess; className?: string }) {
  const [copied, copy] = useCopied<"address" | "token">();
  const [qr, setQr] = useState(false);
  if (!remote.address) return null;
  return (
    <div className={cn("flex h-8 w-full min-w-0 items-center rounded-md border border-border dark:border-input", className)}>
      <code className="flex-1 truncate pl-3 font-mono text-code text-foreground">{remote.address}</code>
      <button type="button" aria-label={copied === "address" ? "Address copied" : "Copy address"} className={STRIP_ICON} onClick={() => void copy(remote.address!, "address")}>
        <CopyGlyph done={copied === "address"} />
      </button>
      <span aria-hidden className="h-full w-px bg-border dark:bg-input" />
      <code className="w-24 shrink-0 truncate pl-3 font-mono text-code text-muted-foreground">••••••••••</code>
      <button type="button" aria-label={copied === "token" ? "Token copied" : "Copy token"} className={STRIP_ICON} onClick={() => void copy(TOKEN, "token")}>
        <CopyGlyph done={copied === "token"} />
      </button>
      <span aria-hidden className="h-full w-px bg-border dark:bg-input" />
      <button type="button" aria-label="Pair a phone" className={STRIP_ICON} onClick={() => setQr(true)}>
        <QrcodeOutline18 className="size-3.5" />
      </button>
      <QrDialog open={qr} onClose={() => setQr(false)} />
    </div>
  );
}

function QrDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  // A pattern, not a code: the demo has no pairing payload to encode.
  const cells = Array.from({ length: 21 * 21 }, (_, i) => {
    const [x, y] = [i % 21, Math.floor(i / 21)];
    const finder = (x < 7 && y < 7) || (x > 13 && y < 7) || (x < 7 && y > 13);
    if (finder) return Math.max(Math.abs((x % 14) - 3), Math.abs((y % 14) - 3)) !== 2;
    return (x * 7 + y * 13 + x * y) % 5 < 2;
  });
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-80">
        <DialogHeader>
          <DialogTitle>Pair a phone</DialogTitle>
          <DialogDescription>Point the iPhone's Camera at this. Anyone holding it can use this Mac.</DialogDescription>
        </DialogHeader>
        <div className="grid aspect-square grid-cols-21 gap-0 rounded-lg bg-white p-3">
          {cells.map((on, i) => (
            <span key={i} className={on ? "bg-black" : ""} />
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/// A wake command, edited in place.
export function WakeEditor({
  serverId,
  initial,
  onDone,
  autoFocus = true,
  compact = false,
}: {
  serverId: string;
  initial: string | null;
  onDone: () => void;
  autoFocus?: boolean;
  /// No hint under it, for a variant whose row already says what the field is.
  compact?: boolean;
}) {
  const [text, setText] = useState(initial ?? "");
  const save = (e: FormEvent) => {
    e.preventDefault();
    act.setWake(serverId, text);
    onDone();
  };
  return (
    <form onSubmit={save} onKeyDown={(e) => e.key === "Escape" && onDone()} className="flex flex-col gap-1.5">
      <div className="flex gap-1.5">
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={WAKE_PLACEHOLDER}
          aria-label="Wake command"
          autoFocus={autoFocus}
          className="font-mono text-code"
          spellCheck={false}
        />
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" variant="secondary" size="sm">
          Save
        </Button>
      </div>
      {!compact && <p className="text-ui text-muted-foreground">{WAKE_HINT}</p>}
    </form>
  );
}

/// The offer an update makes, and its restart once it landed. `tight` drops
/// the sentence to a word for a variant drawing it in a narrow column.
export function UpdateActions({ server, tight = false }: { server: ServerInfo; tight?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  if (server.status !== "connected") return null;
  if (server.restarting) {
    return asking ? (
      <CancelOrConfirm verb="Restart" autoFocus onCancel={() => setAsking(false)} onConfirm={() => { setAsking(false); act.restartNow(server.id); }}>
        <span className="text-ui text-muted-foreground">Stops running agents.</span>
      </CancelOrConfirm>
    ) : (
      <Button variant="ghost" size="sm" onClick={() => setAsking(true)}>
        <ArrowRotateClockwiseOutline18 data-icon="inline-start" className="size-3.5" />
        Restart now
      </Button>
    );
  }
  if (!server.latest) return null;
  return (
    <div className="flex items-center gap-1.5">
      {!tight && (
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => act.ignore(server.id)}>
          Ignore
        </Button>
      )}
      <Button
        variant="secondary"
        size="sm"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void act.update(server.id).finally(() => setBusy(false));
        }}
      >
        {/* The spinner carries the same mark, so the label doesn't shift 2px when it swaps in. */}
        {busy ? <span data-icon="inline-start" className="flex"><Spinner className="size-3.5" /></span> : <CircleArrowUpOutline18 data-icon="inline-start" className="size-3.5" />}
        {busy ? "Updating…" : `Update to v${server.latest}`}
      </Button>
    </div>
  );
}

/// What a row's problem asks of the reader: a command to run, a key to check,
/// or a retry.
export function FixAction({ server, fix }: { server: ServerInfo; fix: Fix | null }) {
  const [checking, setChecking] = useState(false);
  if (fix?.kind === "copy") return <CommandChip command={fix.command} />;
  if (fix?.kind === "trust_host") {
    return (
      <>
        <Button variant="secondary" size="sm" onClick={() => setChecking(true)}>
          Check the host key
        </Button>
        <Dialog open={checking} onOpenChange={setChecking}>
          <DialogContent className="grid-cols-[minmax(0,1fr)]">
            <DialogHeader>
              <DialogTitle>Is this the right server?</DialogTitle>
              <DialogDescription>
                This Mac has never connected to {fix.host}. Its {fix.keyType} key fingerprint is:
              </DialogDescription>
            </DialogHeader>
            <code className="rounded-md border border-border px-2 py-1.5 font-mono text-code break-all dark:border-input">{fix.fingerprint}</code>
            <p className="text-ui text-muted-foreground">To check it, run this on the server and compare:</p>
            <CommandChip command={`ssh-keygen -lf /etc/ssh/ssh_host_${fix.keyType.toLowerCase()}_key.pub`} />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setChecking(false)}>Cancel</Button>
              <Button autoFocus onClick={() => { setChecking(false); void act.trust(server.id); }}>Trust and connect</Button>
            </div>
          </DialogContent>
        </Dialog>
      </>
    );
  }
  if (server.on && server.status === "disconnected") {
    return (
      <Button variant="ghost" size="sm" onClick={() => void act.setOn(server.id, true)}>
        Try again
      </Button>
    );
  }
  return null;
}

/// A label over a value, the way a detail pane lists facts.
export function Fact({ label, children, action }: { label: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex min-h-8 items-center gap-3">
      <span className="w-28 shrink-0 text-ui text-muted-foreground">{label}</span>
      <div className="min-w-0 flex-1 truncate text-ui">{children}</div>
      {action}
    </div>
  );
}

export const Mono = ({ children, muted = false }: { children: ReactNode; muted?: boolean }) => (
  <code className={cn("truncate font-mono text-code", muted ? "text-muted-foreground" : "text-foreground")}>{children}</code>
);

/// The release a server runs and its channel, as one phrase.
export const releaseOf = (s: ServerInfo) =>
  s.release ? `v${s.release}${s.beta ? " · Beta" : ""}` : s.beta ? "Beta" : "Unknown until it connects";
