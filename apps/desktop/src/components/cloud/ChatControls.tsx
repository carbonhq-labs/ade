import { useEffect, useState, type RefObject } from "react";
import PermissionRequest from "@/components/chat/PermissionRequest";
import QuestionRequest from "@/components/chat/QuestionRequest";
import { Button } from "@/components/ui/button";
import { questionDrafts } from "@/lib/questionDrafts";
import { request, type Chat, type PendingPrompt } from "@/lib/workspaceCloud";

export type Control =
  | { op: "interrupt" }
  | { op: "cancelQueued" | "steerQueued"; messageId: string }
  | { op: "permission"; requestId: string; optionId: string }
  | { op: "answer"; requestId: string; answers: Record<string, string> };

export function usePresence(log: RefObject<HTMLDivElement | null>, workspace: string, id: string, enabled: boolean, justActive = false) {
  useEffect(() => {
    const pane = log.current;
    if (!enabled || !pane) return;
    let timer: number;
    let last = justActive ? Date.now() : -Infinity;
    function sync() {
      clearInterval(timer);
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      const pulse = () => {
        if (document.visibilityState !== "visible" || !document.hasFocus() || !pane?.getClientRects().length ||
            pane.closest('[aria-hidden="true"], [inert]')) return;
        if (justActive && Date.now() - last < 45000) return;
        last = Date.now();
        void request("presence", { workspace, id, kind: "interactive" }).catch(() => {});
      };
      pulse();
      timer = window.setInterval(pulse, 45000);
    }
    sync();
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("focus", sync);
    window.addEventListener("blur", sync);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("focus", sync);
      window.removeEventListener("blur", sync);
    };
  }, [log, workspace, id, enabled, justActive]);
}

type Act = (data: Control) => Promise<boolean>;
type Ask = NonNullable<Chat["asks"]>[number];

function AskCard({ ask, control, draftId }: { ask: Ask; control: Act; draftId: string }) {
  useEffect(() => () => { questionDrafts.delete(draftId); }, [draftId]);
  const { requestId } = ask;
  if (ask.type === "questions_asked") return <QuestionRequest requestId={draftId} autoFocus={false}
    questions={ask.questions} onAnswer={answers => control({ op: "answer", requestId, answers })} />;
  const input = ask.input;
  const command = input && typeof input === "object" && "command" in input && typeof input.command === "string" && Object.keys(input).length === 1
    ? input.command : JSON.stringify(input, null, 2);
  return <PermissionRequest description={ask.description || ask.title || ask.displayName || ask.toolName}
    argument={`${ask.toolName} · ${command}`} options={ask.options}
    onRespond={optionId => control({ op: "permission", requestId, optionId })} />;
}

export function ChatControls({ chat, owner, scope, control }: { chat: Chat; owner: boolean; scope: string; control: Act }) {
  const { asks = [], queued = [] } = chat;
  if (!asks.length && !queued.length) return null;
  return <div className="grid grid-cols-1 gap-2 select-text">
    {owner ? asks.map(ask => <AskCard key={ask.requestId} ask={ask} control={control} draftId={`cloud:${scope}:${ask.requestId}`} />)
      : !!asks.length && <p role="status" className="text-muted-foreground">Waiting for the machine owner to respond.</p>}
    {!!queued.length && <section aria-label="Queued messages" className="grid gap-1 text-xs">
      {queued.map(({ id, text }, index) => <div key={id} className="flex items-center gap-1">
        <span className="text-muted-foreground">Queued</span>
        <span className="mx-1 min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere">{text}</span>
        <Button variant="outline" size="xs" onClick={() => control({ op: "steerQueued", messageId: id })}>Steer now</Button>
        {index === queued.length - 1 &&
          <Button variant="ghost" size="xs" onClick={() => control({ op: "cancelQueued", messageId: id })}>Cancel</Button>}
      </div>)}
    </section>}
  </div>;
}

export function RecoveredPrompts({ workspace, id, task, copy }: {
  workspace: string; id: string; task: string; copy?: (text: string) => void;
}) {
  const [prompts, setPrompts] = useState<PendingPrompt[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    request<{ prompts: PendingPrompt[] }>("pending", { workspace, id, ...task && { task } }).then(data => {
      if (live) setPrompts(data.prompts.filter(p => p.state !== "queued"));
    }).catch(e => { if (live) setError(String(e)); });
    return () => { live = false; };
  }, [workspace, id, task]);
  async function dismiss(promptId: string) {
    setBusy(true);
    setError("");
    try {
      await request("dismissPending", { workspace, id, promptId });
      setPrompts(rows => rows.filter(p => p.id !== promptId));
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  if (!prompts.length && !error) return null;
  return <fieldset disabled={busy} className="grid min-w-0 gap-2 text-xs">
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {prompts.map(p => <div key={p.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-border p-2">
      <div className="min-w-0 flex-[1_1_12rem]">
        <p className="font-medium">{p.state === "uncertain" ? "Delivery uncertain" : "Queue interrupted"} · Check before resending</p>
        <p className="whitespace-pre-wrap wrap-anywhere text-muted-foreground select-text">{p.text}</p>
      </div>
      <Button size="xs" variant="outline" disabled={!copy} onClick={() => copy?.(p.text)}>Copy to composer</Button>
      <Button size="xs" variant="ghost" onClick={() => dismiss(p.id)}>Dismiss</Button>
    </div>)}
  </fieldset>;
}
