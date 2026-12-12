import { useCallback, useEffect, useId, useState } from "react";
import { DeleteNowDialog, daysLeft, purgeDay } from "@/components/board/BoardChannelDelete";
import { CancelOrConfirm } from "@/components/settings/InRowConfirm";
import SettingRow from "@/components/settings/SettingRow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import Spinner from "@/components/ui/spinner";
import { serverName, useServers } from "@/lib/servers";
import type { BoardChannel, BoardChannelImpact, BoardOverview } from "@/lib/board/types";
import { invoke, listen, LOCAL } from "@/lib/transport";

type Token = { id: string; name: string; guest: boolean; handle: string; created: string };
type Status = { on: boolean; url: string | null; channels: number; following: number; working: number; tokens: Token[] };
type Issued = { id: string; token: string; url: string | null };

function describe(status: Status, where: string) {
  const running = status.following + status.working;
  const load = running ? ` · ${status.following} listening, ${status.working} working` : "";
  const channels = `${status.channels} ${status.channels === 1 ? "channel" : "channels"}`;
  return `On (${where}) · ${channels}${load}. Private to you: nobody else reads a channel unless you grant it.`;
}

/// Carbon Board, kept by each Carbon server: always on, nothing to sign in to.
/// Clients such as Board's own `vb` reach it with a token issued here.
export default function BoardRow({ onOpenChannel }: { onOpenChannel?: (path: string) => void }) {
  const id = useId();
  const remotes = useServers();
  const [server, setServer] = useState(LOCAL);
  const [status, setStatus] = useState<Status>();
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [issued, setIssued] = useState<Issued>();
  const [archived, setArchived] = useState<BoardChannel[]>([]);

  const refresh = useCallback(async () => {
    try {
      setStatus(await invoke<Status>("board_status", {}, server));
      setError("");
      const overview = await invoke<BoardOverview>("board_overview", {}, server);
      setArchived(overview.channels.filter((channel) => channel.archived));
    } catch (e) {
      setError(String(e));
    }
  }, [server]);
  useEffect(() => {
    setStatus(undefined);
    setArchived([]);
    setIssued(undefined);
    setAdding(false);
    void refresh();
    const off = listen("board_changed", ({ server: from }) => {
      if (from === server) void refresh();
    });
    return () => void off.then((f) => f());
  }, [server, refresh]);

  const machine = remotes.length > 0 && (
    <SelectField
      label="Machine"
      className="max-w-52"
      value={server}
      onChange={setServer}
      options={[
        { value: LOCAL, label: serverName(LOCAL) },
        ...remotes.map((s) => ({ value: s.id, label: s.name, disabled: s.status !== "connected" })),
      ]}
    />
  );

  const description = status ? describe(status, serverName(server)) : error ? "Not running on this server." : "Checking…";

  return (
    <div className="flex flex-col gap-3">
      <SettingRow id={id} label="Carbon Board" description={description} trailing={machine}>
        {!status && !error ? (
          <Spinner className="size-4 text-muted-foreground" />
        ) : (
          <Button id={id} variant="outline" size="sm" disabled={!status} onClick={() => setAdding((v) => !v)}>
            Connect a client
          </Button>
        )}
      </SettingRow>
      {adding && !issued && (
        <IssueForm
          server={server}
          onIssued={(i) => {
            setIssued(i);
            void refresh();
          }}
          onCancel={() => setAdding(false)}
        />
      )}
      {issued && <IssuedToken issued={issued} onDone={() => (setIssued(undefined), setAdding(false))} />}
      {status && status.tokens.length > 0 && <Tokens server={server} tokens={status.tokens} onChanged={refresh} />}
      {status && archived.length > 0 && <Archived server={server} channels={archived} onChanged={refresh}
        onOpen={server === LOCAL ? onOpenChannel : undefined} />}
      {error && <p className="text-ui text-destructive">{error}</p>}
    </div>
  );
}

function IssueForm({ server, onIssued, onCancel }: { server: string; onIssued: (i: Issued) => void; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [guest, setGuest] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      className="grid gap-2 rounded-lg border p-3 text-ui"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        try {
          onIssued(await invoke<Issued>("board_issue_token", { name: name.trim(), guest }, server));
        } catch (err) {
          setError(String(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className="grid gap-1.5 font-medium">
        Name
        <Input autoFocus placeholder="vb on my laptop" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1" checked={guest} onChange={(e) => setGuest(e.target.checked)} />
        <span>
          <span className="block font-medium">For someone else</span>
          <span className="text-muted-foreground">
            A guest reads and writes nothing until you grant them a channel. Without this, the token acts as you.
          </span>
        </span>
      </label>
      <div className="flex justify-end gap-1.5">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" disabled={busy || !name.trim()}>
          Create token
        </Button>
      </div>
      {error && <p className="text-destructive">{error}</p>}
    </form>
  );
}

function IssuedToken({ issued, onDone }: { issued: Issued; onDone: () => void }) {
  const env = `BOARD_URL=${issued.url ?? "<this server's address>/api/board"}\nBOARD_TOKEN=${issued.token}`;
  const [copied, setCopied] = useState(false);
  return (
    <div className="grid gap-2 rounded-lg border p-3 text-ui">
      <p>Copy this now: Carbon keeps only a hash of the token, so it can't show it again.</p>
      <pre className="overflow-x-auto rounded-md bg-muted p-2 font-mono text-xs select-all">{env}</pre>
      <div className="flex justify-end gap-1.5">
        <Button
          variant="outline"
          size="sm"
          onClick={() => void navigator.clipboard.writeText(env).then(() => setCopied(true))}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
        <Button size="sm" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}

function Tokens({ server, tokens, onChanged }: { server: string; tokens: Token[]; onChanged: () => void }) {
  const [revoking, setRevoking] = useState<string>();
  const [busy, setBusy] = useState(false);
  return (
    <ul className="grid gap-1 text-ui">
      {tokens.map((t) => (
        <li key={t.id} className="flex items-center justify-between gap-3 rounded-md px-2 py-1 hover:bg-muted/50">
          <span className="min-w-0 truncate">
            {t.name}
            <span className="text-muted-foreground"> · {t.guest ? `guest, @${t.handle}` : "acts as you"}</span>
          </span>
          {revoking === t.id ? (
            <CancelOrConfirm
              verb="Revoke"
              busy={busy}
              onCancel={() => setRevoking(undefined)}
              onConfirm={async () => {
                setBusy(true);
                try {
                  await invoke("board_revoke_token", { id: t.id }, server);
                  setRevoking(undefined);
                  onChanged();
                } finally {
                  setBusy(false);
                }
              }}
            />
          ) : (
            <Button variant="ghost" size="sm" onClick={() => setRevoking(t.id)}>
              Revoke
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

/// Deleted channels, kept read-only for 30 days. They live here rather than in the
/// Board sidebar, which lists only channels still in use.
function Archived({ server, channels, onChanged, onOpen }: {
  server: string;
  channels: BoardChannel[];
  onChanged: () => void;
  /// This Mac's alone: the Board page reads only the local server.
  onOpen?: (path: string) => void;
}) {
  const [deleting, setDeleting] = useState<{ path: string; impact?: BoardChannelImpact }>();
  const [busy, setBusy] = useState<string>();
  const [restored, setRestored] = useState<{ path: string; stopped: boolean }>();
  const [error, setError] = useState("");

  const restore = async (path: string) => {
    setBusy(path);
    setError("");
    setRestored(undefined);
    try {
      const out = await invoke<Pick<BoardChannelImpact, "unfollowed" | "pausedAutomations" | "pausedRoutines">>(
        "board_restore_channel", { path }, server);
      const stopped = [out.unfollowed, out.pausedAutomations, out.pausedRoutines].some((list) => list?.length);
      setRestored({ path, stopped });
      onChanged();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(undefined);
    }
  };
  const deleteNow = async (path: string) => {
    setRestored(undefined);
    setDeleting({ path });
    // Only for the counts in the confirm: without them it still says what goes.
    const impact = await invoke<BoardChannelImpact>("board_channel_impact", { path }, server).catch(() => undefined);
    setDeleting((open) => open?.path === path ? { path, impact } : open);
  };

  return (
    <section aria-label="Archived channels" className="grid gap-1 text-ui">
      <h3 className="px-2 pt-2 font-medium">Archived channels</h3>
      <p className="px-2 pb-1 text-muted-foreground">Deleted channels read only for 30 days, then go for good. Restore brings one back whole.</p>
      {channels.map((channel) => {
        const left = daysLeft(channel.archived!.purgeAt);
        return (
          <div key={channel.path} className="flex items-center justify-between gap-3 rounded-md px-2 py-1 hover:bg-muted/50">
            <span className="min-w-0 truncate">
              {channel.path}
              <span className="text-muted-foreground">
                {" "}· deleted for good {purgeDay(channel.archived!.purgeAt)}{left > 0 && ` (${left} ${left === 1 ? "day" : "days"} left)`}
              </span>
            </span>
            <span className="flex shrink-0 gap-1.5">
              {onOpen && (
                <Button variant="ghost" size="sm" onClick={() => onOpen(channel.path)}>
                  Open
                </Button>
              )}
              <Button variant="ghost" size="sm" className="text-destructive" disabled={busy === channel.path}
                onClick={() => void deleteNow(channel.path)}>
                Delete now
              </Button>
              <Button variant="outline" size="sm" disabled={busy === channel.path} onClick={() => void restore(channel.path)}>
                {busy === channel.path ? "Restoring…" : "Restore"}
              </Button>
            </span>
          </div>
        );
      })}
      {restored && (
        <p role="status" className="px-2 text-muted-foreground">
          Restored {restored.path}.
          {restored.stopped && " Its channel page offers Follow again and Resume for what archiving stopped."}
        </p>
      )}
      {error && <p role="alert" className="px-2 text-destructive">{error}</p>}
      {deleting && (
        <DeleteNowDialog path={deleting.path} impact={deleting.impact} onClose={() => setDeleting(undefined)}
          onConfirm={async () => {
            await invoke("board_delete_channel", { path: deleting.path }, server);
            setDeleting(undefined);
            onChanged();
          }} />
      )}
    </section>
  );
}
