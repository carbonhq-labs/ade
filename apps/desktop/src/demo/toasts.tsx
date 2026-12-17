import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArrowUpRight, Check, RotateCcw } from "lucide-react";
import LogoOrb from "@/components/LogoOrb";
import { Button, buttonVariants } from "@/components/ui/button";
import { scenarios, type DemoNotice, type Example } from "./remoteToasts";
import "../App.css";
import { designs, ToastIcon, ToastStack, useToastDesign, type Design } from "@/components/workspace/ToastStack";

const general = [
  { kind: "completed", label: "Done", subject: "Review the desktop release" },
  { kind: "asking", label: "Needs an answer", subject: "Fix keyboard navigation" },
  { kind: "asking", label: "Needs permission", subject: "Test the Cloud workspace" },
  { kind: "asking", label: "Needs a secret", subject: "Deploy the docs preview" },
  { kind: "pr", label: "Ready to merge", subject: "Update the welcome screen · #49" },
  { kind: "draft-saved", label: "Saved as draft", subject: "Review the release notes" },
  { kind: "worktree", label: "Delete worktree?", subject: "Polish the activity chart",
    detail: "Nothing unsaved is in it, and the chat stays either way." },
  { kind: "worktree-failed", label: "Worktree cleanup failed", subject: "Improve the project picker",
    detail: "The branch is still checked out in another worktree." },
  { kind: "issue-failed", label: "Could not update", subject: "ADE-58",
    detail: "This status is unavailable. Refresh the issue and try again." },
  { kind: "link-refused", label: "Can’t open in a new tab",
    detail: "This opens outside Atoms. Click it without ⌘ to go there." },
] satisfies Example[];
const categories = { Threads: general, ...scenarios };
type Category = keyof typeof categories;

function Sample({ notices, design }: { notices: DemoNotice[]; design: Design }) {
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [deleted, setDeleted] = useState<string[]>([]);
  const cards = notices.filter(n => !dismissed.includes(n.sessionId)).map(notice => {
    const onDismiss = () => setDismissed(prev => [...prev, notice.sessionId]);
    return { notice, isNext: false, done: deleted.includes(notice.sessionId), onDismiss,
      onAction: () => notice.kind === "worktree" ? setDeleted(prev => [...prev, notice.sessionId]) : onDismiss() };
  });
  return <ToastStack design={design} cards={cards} preview />;
}

function Gallery() {
  const [choice, choose] = useToastDesign();
  const [notices, setNotices] = useState<DemoNotice[]>([]);
  const [category, setCategory] = useState<Category>("Threads");
  const examples = categories[category];
  const timers = useRef<number[]>([]);
  const stopReplay = () => timers.current.forEach(clearTimeout);
  function add(example: Example) {
    const notice = { ...example, sessionId: crypto.randomUUID() };
    setNotices(prev => [notice, ...prev.slice(0, 9)]);
  }
  function replay() {
    stopReplay();
    setNotices([]);
    const sequence = category === "Threads" ? [general[5], general[4], general[0]] : examples.slice(0, 3).reverse();
    timers.current = sequence.map((example, i) =>
      window.setTimeout(() => add(example), 150 + i * 800));
  }
  useEffect(() => { replay(); return stopReplay; }, [category]);

  return <main className="toast-gallery mx-auto max-w-[1376px] px-6 py-9 text-ui">
    <header className="flex flex-wrap items-center gap-2">
      <h1 className="mr-auto flex items-center gap-3 text-xl font-medium tracking-tight">
        <LogoOrb state="idle" size={24} />Toasts
      </h1>
      <Button variant="ghost" size="sm" onClick={replay}><RotateCcw />Replay stack</Button>
      <a className={buttonVariants({ size: "sm" })} href="./new-task-home.html?stream&toasts" target="_blank" rel="noreferrer">
        Open live demo<ArrowUpRight />
      </a>
    </header>
    <p className="mt-3 mb-6 text-muted-foreground">Hover to expand a stack. Select a style to use it in the live demo.</p>
    <div className="grid gap-4 min-[1024px]:grid-cols-3">
      {designs.map((design, i) => <section key={design} aria-label={design}
        className="toast-example min-w-0 overflow-hidden">
        <div className="toast-stage">
          <Sample notices={notices} design={design} />
        </div>
        <button type="button" aria-pressed={choice === design} onClick={() => choose(design)}
          className="flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left hover:bg-foreground/5 aria-pressed:bg-foreground/8">
          <span className="text-muted-foreground">0{i + 1}</span>
          <span className="font-medium">{["Reference", "Compact", "Thread first"][i]}</span>
          <Check className="toast-selected ml-auto size-4" data-hidden={choice !== design || undefined} />
        </button>
      </section>)}
    </div>
    <div className="mt-7 mb-4 flex flex-wrap items-center gap-1 border-b pb-3">
      {(Object.keys(categories) as Category[]).map(name =>
        <Button key={name} variant="ghost" size="sm" aria-pressed={category === name}
          className="rounded-full px-3 text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
          onClick={() => setCategory(name)}>{name}</Button>)}
    </div>
    <div className="flex flex-wrap gap-2">
      {examples.map(example => <Button key={example.label} size="sm" variant="outline" className="rounded-full"
        onClick={() => { stopReplay(); add(example); }}><ToastIcon notice={example} />{example.label}</Button>)}
    </div>
    <p className="mt-4 text-xs text-muted-foreground">Select an event to add it to all three stacks. Timers are paused here. Actions only affect the sample cards.</p>
  </main>;
}

const root = createRoot(document.getElementById("root")!);
root.render(<Gallery />);
import.meta.hot?.dispose(() => root.unmount());
