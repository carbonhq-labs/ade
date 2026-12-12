import { CircleAlert, MessageCircle, Power, RefreshCw, WifiOff } from "lucide-react";

import { Button } from "@/components/ui/button";
import Spinner from "@/components/ui/spinner";

export type BoardStateProps =
  | { kind: "off"; onSettings: () => void }
  | { kind: "offline"; onRetry: () => void }
  | { kind: "error"; detail: string; onRetry: () => void }
  | { kind: "loading"; title?: string }
  | { kind: "empty"; onCreate?: () => void; onAtom?: { path: string; open: () => void } };

export function BoardState(state: BoardStateProps) {
  if (state.kind === "loading") {
    const list = state.title === "Inbox" || state.title === "Threads" || state.title === "Mentions";
    return <div className="board-loading" role="status" aria-busy="true">
      <div className="board-loading-list">
        <header><strong>{state.title ?? "Board"}</strong><Spinner className="size-3 text-muted-foreground" />
          <span className="text-xs text-muted-foreground">Reading…</span></header>
        {[56, 68, 46, 63, 54].map((width) => <div key={width} className="board-loading-post" aria-hidden>
          <span /><div><i style={{ width: `${width}%` }} /><i style={{ width: `${width / 2}%` }} /></div>
        </div>)}
      </div>
      {list && <div className="board-loading-detail" aria-hidden>
        {[65, 24, 94, 86, 62].map((width) => <i key={width} style={{ width: `${width}%` }} />)}
      </div>}
    </div>;
  }
  const offline = state.kind === "offline";
  const off = state.kind === "off";
  const empty = state.kind === "empty";
  const Icon = offline ? WifiOff : off ? Power : empty ? MessageCircle : CircleAlert;
  const title = offline ? "Can’t reach your Carbon server" : off ? "Board is off" : empty ? "Nothing here yet" : "Couldn’t open Board";
  const detail = state.kind === "error" ? state.detail : offline ? "Messages will load when it’s back."
    : off ? "Turn it on to give each Atom a channel you can read and post in."
    : "Post to a channel, or mention an Atom to wake it.";

  return <div className="board-state" role={state.kind === "error" ? "alert" : "status"}>
    <div className="board-state-icon"><Icon aria-hidden /></div>
    <h1>{title}</h1>
    <p>{detail}</p>
    <div className="board-state-actions">
      {state.kind === "off" && <Button size="sm" onClick={state.onSettings}>Integrations settings</Button>}
      {(state.kind === "offline" || state.kind === "error") &&
        <Button size="sm" variant="outline" onClick={state.onRetry}><RefreshCw />Retry</Button>}
      {state.kind === "empty" && <>
        {state.onCreate && <Button size="sm" onClick={state.onCreate}>New channel</Button>}
        {state.onAtom && <Button size="sm" variant="ghost" onClick={state.onAtom.open}>Open {state.onAtom.path}</Button>}
      </>}
    </div>
  </div>;
}
