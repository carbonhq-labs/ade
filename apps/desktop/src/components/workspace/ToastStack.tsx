import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CircleAlert, CircleCheck, FilePenLine, GitPullRequest, KeyRound, Link2Off, LockKeyhole,
  MessageCircleQuestion, Trash2, TriangleAlert, X } from "lucide-react";
import { ACTION, CONFIRM_MS, WithShortcut } from "@/components/NoticeStack";
import type { PreviewNotice } from "@/components/WorkspacePreview";
import { noticeKey, NOTICE_TTL_MS } from "@/hooks/useNotices";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { symbols, type WorkspaceNotice } from "./noticeSymbols";
import "./toasts.css";

export const designs = ["Stack", "Compact", "Thread"] as const;
export type Design = typeof designs[number];
type Toast = PreviewNotice & { notice: WorkspaceNotice; context?: string };

export function useToastDesign() {
  const [choice, choose] = useLocalStorage<Design>("demo.thread.toastDesign", "Stack");
  return [designs.includes(choice) ? choice : "Stack", choose] as const;
}

const icons = {
  completed: CircleCheck, asking: MessageCircleQuestion, pr: GitPullRequest, worktree: Trash2,
  "draft-saved": FilePenLine, "worktree-failed": TriangleAlert, "issue-failed": CircleAlert, "link-refused": Link2Off,
};

export function ToastIcon({ notice, done = false }: { notice: Pick<WorkspaceNotice, "kind" | "label" | "symbol">; done?: boolean }) {
  const { kind, label } = notice;
  const Icon = notice.symbol ? symbols[notice.symbol] : kind !== "asking" ? icons[kind] : label === "Needs a secret" ? KeyRound :
    label === "Needs permission" ? LockKeyhole : icons.asking;
  return <span aria-hidden className="toast-symbol" data-kind={notice.symbol ?? (done ? "completed" : kind)}>
    <Icon size={16} data-hidden={done || undefined} />
    {kind === "worktree" && <CircleCheck size={16} data-hidden={!done || undefined} />}
  </span>;
}

function Card({ card, design }: { card: Toast; design: Design }) {
  const { notice, context, done, isNext, onDismiss, onAction } = card;
  const { label, kind, detail, subject } = notice;
  const action = notice.action ?? ACTION[kind];
  const worktree = kind === "worktree";
  const title = done ? "Deleted" : label;
  const subtitle = subject || context;
  const threadFirst = design === "Thread" && subtitle && !detail && !notice.onTake;
  const [leaving, setLeaving] = useState(false);
  const clock = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    setLeaving(false);
    for (const animation of clock.current?.getAnimations() ?? []) animation.currentTime = 0;
  }, [notice, done]);

  const icon = <ToastIcon notice={notice} done={done} />;
  return <div className="toast-slot" data-leaving={leaving || undefined}
    onAnimationEnd={e => { if (e.animationName === "toast-out") onDismiss(); }}>
    <div className="toast-card" data-kind={kind} data-detail={!!detail || !!notice.onTake || undefined} data-file={notice.onTake ? "" : undefined}>
      <span key={done ? "confirmation" : "notice"} aria-hidden ref={clock} className="toast-clock" data-done={done || undefined}
        style={{ animationDuration: (done ? CONFIRM_MS : NOTICE_TTL_MS[kind]) + "ms" }}
        onAnimationEnd={() => setLeaving(true)} />
      {design !== "Stack" && icon}
      <div className="toast-copy" role="status">
        <strong>{design === "Stack" && icon}{threadFirst ? subtitle : title}</strong>
        {subtitle && <span>{threadFirst ? title : subtitle}</span>}
        {detail && !done && <span>{detail}</span>}
      </div>
      {!done && action !== "Dismiss" &&
        <WithShortcut ids={isNext ? [worktree ? "notice.delete" : "notice.take"] : []}>
          <button type="button" className="toast-action" onClick={onAction} disabled={leaving}>{action}</button>
        </WithShortcut>}
      <WithShortcut ids={isNext && (worktree || action === "Dismiss") ? ["notice.take"] : []}>
        <button type="button" className="toast-close" aria-label={worktree && !done ? "Skip" : "Dismiss " + title}
          onClick={() => setLeaving(true)}><X size={16} /></button>
      </WithShortcut>
    </div>
  </div>;
}

export function ToastStack({ cards, design, preview = false }: { cards: Toast[]; design: Design; preview?: boolean }) {
  const track = useRef<HTMLDivElement>(null);
  const keys = cards.map(card => noticeKey(card.notice)).join("|");
  // Measure only when cards change size or order. Expansion and collapse just transition transforms.
  useLayoutEffect(() => {
    const el = track.current!;
    const slots = Array.from(el.children) as HTMLElement[];
    function layout() {
      const heights = slots.map(slot => slot.offsetHeight);
      let lift = 0;
      slots.forEach((slot, i) => {
        slot.style.setProperty("--lift", -lift + "px");
        lift += heights[i] + 12;
      });
      el.style.setProperty("--open-height", Math.max(0, lift - 12) + "px");
      el.style.setProperty("--front", (heights[0] ?? 0) + "px");
      el.style.setProperty("--fold-height", ((heights[0] ?? 0) + Math.min(2, Math.max(0, slots.length - 1)) * 12) + "px");
      el.querySelector(":focus-visible")?.closest(".toast-slot")?.scrollIntoView({ block: "nearest" });
    }
    layout();
    const observer = new ResizeObserver(layout);
    slots.forEach(slot => observer.observe(slot));
    return () => observer.disconnect();
  }, [keys]);

  useEffect(() => {
    const el = track.current!;
    const update = () => el.toggleAttribute("data-paused", preview || document.hidden);
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, [preview]);

  return <section aria-label="Notifications" className="toast-stack" data-design={design}>
    <div className="toast-track" ref={track}>
      {cards.map(card => <Card key={noticeKey(card.notice)} card={card} design={design} />)}
    </div>
  </section>;
}
