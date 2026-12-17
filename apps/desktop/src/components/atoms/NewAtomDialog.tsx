import { useState } from "react";
import { ChevronDown } from "lucide-react";

import AgentIcon from "@/components/AgentIcon";
import { AGENT_NAMES } from "@/components/settings/agentConfig";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useAgentAvailability } from "@/hooks/useAgentAvailability";
import { useBoardOverview } from "@/hooks/useBoard";
import { referenceMarkdown } from "@/lib/board/context";
import { acpLabel } from "@/lib/acpAgents";
import { cloudDialog, openCloudSettings, useCloudAccount } from "@/lib/workspaceCloud";
import { LOCAL } from "@/lib/transport";
import type { Harness, SessionIndexItem } from "@/types/events";
import AtomAppearance from "./AtomAppearance";
import NewAtomBoardStep from "./NewAtomBoardStep";
import { boardStep, followsToSave, hasBoardStep, identityNotice, NEW_FOLLOW_MODE, pickedIn, type NewFollow } from "./newAtomFollows";

/** New Atom: name, look and agent, then the Board channels it follows while Board is on. */
export default function NewAtomDialog({ act, harness, agents, onClose, onCreated, source }: {
  act: <T>(command: string, args: Record<string, unknown>) => Promise<T>;
  source?: Pick<SessionIndexItem, "title" | "sessionId" | "projectPath">;
  harness: Harness;
  agents: Harness[];
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { plan, ready: cloudReady } = useCloudAccount();
  const availability = useAgentAvailability(LOCAL);
  const missing = (h: Harness) => availability?.some((a) => a.harness === h && !a.available) ?? false;
  const [name, setName] = useState(source?.title ?? "");
  const [created, setCreated] = useState<string>();
  const [look, setLook] = useState("carbon-blue");
  const [pick, setPick] = useState(harness);
  const agent = agents.includes(pick) && !missing(pick) ? pick : agents.find(h => !missing(h));
  const agentName = (h: Harness) => AGENT_NAMES[h] ?? acpLabel(h, LOCAL);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [onBoardStep, setOnBoardStep] = useState(false);
  const [channels, setChannels] = useState<string[]>([]);
  const [mode, setMode] = useState(NEW_FOLLOW_MODE);
  // The channel the server will give this name, asked on Next since the name can change until then.
  const [own, setOwn] = useState<string | null>(null);
  const overview = useBoardOverview();
  const step = boardStep(overview.data, overview.error, own);
  // Board's answer decides whether step one ends in Next or Create, so it waits for one.
  const boardOn = hasBoardStep(overview.data);
  const settled = overview.data !== undefined || !overview.loading;
  const notice = onBoardStep ? null : identityNotice(overview.data, overview.error);
  const ready = Boolean(name.trim() && agent);
  const picked = pickedIn(step, channels);
  const follows = followsToSave(channels, mode, step);
  const create = async (follows: NewFollow[]) => {
    if ((!created && !ready) || busy) return;
    let id = created;
    setBusy(true);
    setError("");
    try {
      id ??= await act<string>("atom_create", { name: name.trim(), look, harness: agent, follows });
      if (source) {
        await act("atom_write_memory", {
          id, path: `memory/${new Date().toISOString().slice(0, 10)}-source-thread.md`, expected: null,
          text: `# Source thread

${referenceMarkdown({ kind: "session", id: source.sessionId, title: source.title })} in ${JSON.stringify(source.projectPath)}.

Read the original conversation for context with \`carbon session read ${source.sessionId}\`.
`,
        });
      }
      onCreated(id);
    } catch (e) {
      setCreated(id);
      setError(String(e));
      setBusy(false);
    }
  };
  const next = async () => {
    setBusy(true);
    setError("");
    // A server from before this command answers unknown command; the server still drops that pick on adoption.
    setOwn(await act<string | null>("atom_own_channel", { name: name.trim() }).catch(() => null));
    setBusy(false);
    setOnBoardStep(true);
  };
  if (created) return (
    <Dialog open onOpenChange={open => !open && !busy && onClose()}>
      <DialogContent aria-describedby={undefined} className="max-w-sm" dismissible={!busy} showClose={!busy}>
        <DialogTitle>Save thread context</DialogTitle>
        <p className="text-ui">The Atom was created. Its link to the original thread could not be saved.</p>
        <p role="alert" className="text-ui text-destructive">{error}</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={busy} onClick={() => onCreated(created)}>Open Atom</Button>
          <Button disabled={busy} onClick={() => void create([])}>Retry</Button>
        </div>
      </DialogContent>
    </Dialog>
  );

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent aria-describedby={undefined} className="max-h-[90dvh] max-w-sm overflow-y-auto" dismissible={!busy} showClose={!busy}>
        <DialogTitle>{onBoardStep ? "Board channels" : source ? "Transform into Atom" : "New Atom"}</DialogTitle>
        <form className="grid gap-4" onSubmit={event => {
          event.preventDefault();
          if (onBoardStep) {
            if (follows.length) void create(follows);
          } else if (ready && settled && !busy) {
            if (boardOn) void next();
            else void create([]);
          }
        }}>
          {onBoardStep ? (
            <fieldset disabled={busy} className="grid min-w-0 gap-4">
              <NewAtomBoardStep step={step} picked={picked} mode={mode} onPick={setChannels} onMode={setMode} />
            </fieldset>
          ) : (
            <fieldset disabled={busy} className="grid min-w-0 gap-4">
              <AtomAppearance look={look} onChange={setLook}>
                <Input required autoFocus aria-label="Atom name" placeholder="Name your Atom" className="text-center"
                  value={name} onChange={event => setName(event.target.value)} />
              </AtomAppearance>
              <div className="flex items-center justify-between gap-2">
                <span className="text-ui font-medium">Agent</span>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button type="button" variant="outline" aria-label={agent ? "Agent: " + agentName(agent) : "Select agent"}>
                      {agent && <AgentIcon harness={agent} brand server={LOCAL} />}
                      {agent ? agentName(agent) : "Select agent"}<ChevronDown />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-max">
                    <DropdownMenuRadioGroup value={agent} aria-label="Agent">
                      {agents.map(h => (
                        <DropdownMenuRadioItem key={h} value={h} textValue={agentName(h)} disabled={missing(h)} onSelect={() => setPick(h)}>
                          <AgentIcon harness={h} brand server={LOCAL} />
                          {agentName(h)}
                          {missing(h) && <span className="text-muted-foreground">Not installed</span>}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              {source && <p className="text-ui text-muted-foreground">
                The Atom gets its own workspace and a reference to this conversation in memory. The original thread stays here.
              </p>}
              {!source && plan && <Button type="button" variant="outline" onClick={() => {
                onClose();
                if (!cloudReady) return openCloudSettings.emit("accounts");
                cloudDialog.emit({ kind: "atom", name: name.trim() });
              }}>Create in Carbon Cloud</Button>}
              {notice && <p role="note" className="text-ui text-muted-foreground">{notice}</p>}
            </fieldset>
          )}
          {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
          <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
            {(boardOn || onBoardStep) && <span className="mr-auto text-ui text-muted-foreground">Step {onBoardStep ? 2 : 1} of 2</span>}
            {onBoardStep ? (
              <>
                <Button type="button" variant="ghost" disabled={busy} onClick={() => { setError(""); setOnBoardStep(false); }}>Back</Button>
                <Button type="button" variant="outline" autoFocus={step.state !== "ready"} disabled={busy || !ready} onClick={() => void create([])}>Skip</Button>
                <Button key="create" type="submit" disabled={busy || !ready || !follows.length}>{busy ? "Creating…" : "Create"}</Button>
              </>
            ) : (
              <>
                <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
                <Button key="next" type="submit" disabled={busy || !ready || !settled}>
                  {boardOn ? "Next" : busy ? "Creating…" : "Create"}
                </Button>
              </>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
