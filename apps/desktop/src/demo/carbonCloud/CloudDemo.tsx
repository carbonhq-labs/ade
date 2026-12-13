import { useEffect, useState } from "react";
import { Braces, Brush, Globe, type LucideIcon, Check, CircleAlert, Cloud, FolderClosed, Laptop, LoaderCircle, Palette, Plus, RotateCcw, SquareTerminal } from "lucide-react";
import { Popover } from "radix-ui";
import CarbonIcon from "@/components/CarbonIcon";
import ChatInput from "@/components/ChatInput";
import PermissionSelector from "@/components/composer/PermissionSelector";
import GitBranchIcon from "@/components/icons/GitBranchIcon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuLabel,
  DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { ApprovalPolicy } from "@/types/events";
import CloudMark from "./CloudMark";
import ProjectMenu from "@/components/projects/ProjectMenu";
import DemoThemeBar from "../ThemeBar";

type SampleProject = {
  name: string;
  icon: LucideIcon;
  detail?: string;
  color?: string;
  muted?: boolean;
};

const samples: SampleProject[] = [
  { name: "carbonhq", icon: Braces, detail: "carbon" },
  { name: "forge-app", icon: SquareTerminal },
  { name: "atrium-crm", icon: SquareTerminal },
  { name: "wondertale", icon: Brush, color: "text-(--profile-blue)" },
  { name: "nex-tech", icon: Globe, muted: true },
];

const stages = ["Creating a fresh machine", "Cloning the repository", "Running project setup", "Connecting the agent"];
const showProjects = new URLSearchParams(location.search).get("menu") === "project";
const trigger = "gap-1.5 rounded-full px-2 text-xs font-normal aria-expanded:bg-foreground/[0.065] dark:aria-expanded:bg-foreground/10";
const row = "h-[27px] cursor-pointer gap-[7px] rounded-full pl-[9px] pr-8 text-xs focus:bg-foreground/[0.065] dark:focus:bg-foreground/[0.075] [&_svg]:size-3.5";
const failFirst = new URLSearchParams(location.search).has("fail");

type Setup = { id: number; step: number | "failed" };

export default function CloudDemo() {
  const [items, setItems] = useState(samples);
  const [current, setCurrent] = useState<SampleProject | null>(showProjects ? null : samples[0]);
  const [open, setOpen] = useState<"machine" | "project" | null>(showProjects ? "project" : "machine");
  const [creating, setCreating] = useState<string | null>(null);
  const [theme, setTheme] = useState(false);
  const [mode, setMode] = useState<ApprovalPolicy>("auto");
  const [setup, setSetup] = useState<Setup | null>(null);
  const [count, setCount] = useState(0);
  const [sent, setSent] = useState("");
  const step = setup?.step ?? null;
  const failed = step === "failed";
  const ready = step === stages.length;
  const busy = typeof step === "number" && !ready;
  const machine = setup ? `Machine ${String(setup.id).padStart(2, "0")}` : "This computer";

  useEffect(() => {
    if (!setup || setup.step === "failed" || setup.step === stages.length) return;
    const { id, step } = setup;
    const timer = window.setTimeout(() => {
      setSetup({ id, step: failFirst && id === 1 && step === 1 ? "failed" : step + 1 });
    }, 1350);
    return () => window.clearTimeout(timer);
  }, [setup]);

  function start() {
    setCount(count + 1);
    setSetup({ id: count + 1, step: 0 });
  }

  function selectProject(item: SampleProject | null) {
    setOpen(null);
    if (item === current) return;
    setCurrent(item);
    if (!item) setSetup(null);
    else if (setup) start();
  }

  function toggleMenu(menu: "machine" | "project", show: boolean) {
    setOpen((active) => show ? menu : active === menu ? null : active);
  }

  const machineName = setup ? "Cloud" : "This computer";
  const ProjectIcon = current?.icon ?? FolderClosed;
  const pickers = (
    <>
      <DropdownMenu modal={false} open={open === "machine"} onOpenChange={(show) => toggleMenu("machine", show)}>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="sm" className={trigger} aria-label={`Run on, ${machineName}`}>
            {setup ? <Cloud /> : <Laptop />}{machineName}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent aria-label="Run on" side="top" sideOffset={0} className="w-[303px] rounded-2xl p-1.5 shadow-lg" collisionPadding={8}>
          <DropdownMenuLabel className="mx-2 mb-1 border-b border-hairline px-px pb-2">Run on</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={setup ? "cloud" : "local"}>
            <DropdownMenuRadioItem className={row} value="local" onSelect={() => setSetup(null)}>
              <Laptop />This computer
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem className={cn(row, "data-disabled:opacity-75")} value="cloud" disabled={!current} onSelect={() => { if (current && (!setup || failed)) start(); }}>
              <Cloud />Cloud
              <span className="text-xs text-muted-foreground/80">
                {!current ? "Choose a project first" : !setup ? "Included in your plan" : failed ? "Retry setup" : ready ? machine : "Setting up…"}
              </span>
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <Popover.Root open={open === "project"} onOpenChange={(show) => toggleMenu("project", show)}>
        <Popover.Trigger asChild>
          <Button type="button" variant="ghost" size="sm"
            className={cn(trigger, "min-w-0 max-w-52 shrink", !current && "text-muted-foreground/80")}
            aria-label={current ? `Project, ${current.name}` : "Choose project"}>
            <ProjectIcon className={current?.color} /><span className="truncate">{current?.name ?? "Choose project"}</span>
          </Button>
        </Popover.Trigger>
        {open === "project" && <ProjectMenu items={items} current={current} onPick={selectProject}
          icon={(item) => <item.icon className={cn("size-3.5 shrink-0 text-muted-foreground", item.color)} strokeWidth={1.75} />}
          onCreate={(name) => { setOpen(null); setCreating(name); }} />}
      </Popover.Root>
    </>
  );

  return (
    <div className="flex min-h-dvh flex-col text-foreground">
      <header className="flex items-center gap-1 p-4 text-ui text-muted-foreground sm:px-6">
        <span className="mr-auto flex items-center gap-2">
          <CarbonIcon className="size-5 text-foreground" />
          <span className="font-medium text-foreground">Carbon</span>
          <span aria-hidden className="text-muted-foreground/50">/</span> Cloud demo
        </span>
        <Button variant="ghost" size="sm" aria-pressed={theme} onClick={() => setTheme(!theme)}>
          <Palette />Theme
        </Button>
        <Button variant="ghost" size="sm" onClick={() => location.reload()}><RotateCcw />Reset</Button>
      </header>
      <div hidden={!theme}><DemoThemeBar /></div>
      <main className={cn("mx-auto w-full max-w-[712px] flex-1 pb-8", open && "[&_form>div:last-child>div:first-child]:invisible")}
        style={{ paddingTop: "clamp(1rem, 50dvh - 315px, 13rem)" }}>
        <div className="mb-7 px-4 text-center">
          <CloudMark busy={busy} />
          <h1 className="text-2xl font-medium tracking-tight">Cloud</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Every task gets a fresh machine that keeps running while your Mac sleeps.
          </p>
        </div>
        {sent ? (
          <section className="mx-4 rounded-2xl border border-hairline bg-card p-4 shadow-(--shadow-card)">
            <p className="text-prompt break-words whitespace-pre-wrap">{sent}</p>
            <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
              <span role="status" className="flex min-w-0 items-center gap-2 text-ui break-words">
                <Check className="size-4 shrink-0 text-accent-add" />
                <span className="min-w-0">Task started{current && ` in ${current.name}`} · {setup && "Cloud · "}{machine}</span>
              </span>
              <Button size="sm" onClick={() => { setSetup(null); setSent(""); setOpen("machine"); }}>
                <Plus />New task
              </Button>
            </div>
          </section>
        ) : (
          <ChatInput isNewTask cwd={current ? `~/Code/${current.name}` : null}
            held={busy ? "You can send once setup finishes" : failed ? "Retry setup or switch to this computer" : null}
            onSend={(text, files) => setSent([text, ...files.map((file) => file.name)].filter(Boolean).join("\n"))}
            toolbar={
              <div data-composer-toolbar className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-1">
                {pickers}
                <PermissionSelector harness="claude_code" value={mode} onChange={setMode} />
                {current && <span className="ml-auto hidden items-center gap-1.5 px-2 text-ui text-muted-foreground sm:flex">
                  <GitBranchIcon className="size-3.5" />main
                </span>}
              </div>
            }
          />
        )}
        {current && step !== null && !sent && (
          <section className="mx-4 rounded-xl border border-hairline bg-card px-4 py-3 text-ui shadow-(--shadow-card)">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div role="status" className="flex min-w-0 items-center gap-3">
                {busy ? <LoaderCircle className="size-4 shrink-0 text-accent-mention motion-safe:animate-spin" />
                  : failed ? <CircleAlert className="size-4 shrink-0 text-destructive" />
                  : <Check className="size-4 shrink-0 text-accent-add" />}
                <div className="min-w-0">
                  <h2 className="truncate font-medium">{current.name} · {machine}</h2>
                  <p className="text-muted-foreground">
                    {ready ? "Ready to run on Cloud" : failed ? "Couldn’t clone the repository."
                      : `${stages[step]}…`}
                  </p>
                </div>
              </div>
              {failed ? <Button size="sm" onClick={start}>Retry</Button>
                : busy ? <Button size="sm" variant="ghost" onClick={() => setSetup(null)}>Cancel</Button>
                : <span className="text-xs text-muted-foreground">Included in your plan</span>}
            </div>
            {busy && <div className="mt-3 flex gap-1" aria-hidden>
              {stages.map((stage, i) => (
                <div key={stage} className={`h-1 flex-1 rounded-full ${i <= step ? "bg-accent-mention" : "bg-muted"}`} />
              ))}
            </div>}
          </section>
        )}
      </main>
      <footer className="pb-5 text-center text-xs text-muted-foreground">
        This demo simulates setup and tasks. No charges apply.
      </footer>
      <Dialog open={creating !== null} onOpenChange={(show) => { if (!show) setCreating(null); }}>
        <DialogContent className="max-w-[min(25rem,92vw)]">
          <DialogTitle>New project</DialogTitle>
          <DialogDescription>Give the demo a project name. No files leave your Mac.</DialogDescription>
          <form className="flex gap-2" onSubmit={(event) => {
            event.preventDefault();
            const input = event.currentTarget.querySelector("input")!;
            const name = input.value.trim();
            if (!name || items.some((item) => item.name.toLowerCase() === name.toLowerCase())) {
              input.setCustomValidity("Enter a new project name.");
              input.reportValidity();
              return;
            }
            const item = { name, icon: SquareTerminal };
            setItems([...items, item]);
            selectProject(item);
            setCreating(null);
          }}>
            <Input required defaultValue={creating?.slice(0, 36)} aria-label="Project name" placeholder="Project name" maxLength={36}
              onInput={(event) => event.currentTarget.setCustomValidity("")} />
            <Button type="submit">Create</Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
