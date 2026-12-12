import { useRef, useState } from "react";
import { LockKeyhole } from "lucide-react";

import CarbonIcon from "@/components/CarbonIcon";
import ChatInput from "@/components/ChatInput";
import ComposerToolbar from "@/components/composer/ComposerToolbar";
import DemoThemeBar from "@/demo/ThemeBar";
import { MachineAction } from "@/components/projects/Machine";
import ProjectsSidebar from "./ProjectsSidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { attachmentKey, restoreAttachments } from "@/hooks/useAttachments";
import { cn } from "@/lib/utils";
import type { ApprovalPolicy, Effort, Model } from "@/types/events";
import DestinationPicker from "./DestinationPicker";
import { chats, demoMachine, type StudioControls, lastUsed, project, projects, type Chat, type DemoProject, type Destination } from "./data";

const models: Model[] = ["Fable 5.2", "Opus 5.5"].map((label) => ({
  id: label, label, arg: label, provider: "anthropic", efforts: ["low", "medium", "high"],
  defaultEffort: "medium", acceptsImages: true, secondary: false, supportsFast: false,
}));

const noop = () => {};

export default function ProjectMachinesDemo() {
  const [items, setItems] = useState(projects);
  const [recent, setRecent] = useState(chats);
  const [destination, setDestination] = useState(() => lastUsed(projects[0], chats));
  const [expanded, setExpanded] = useState<string[]>(["Carbon"]);
  const [session, setSession] = useState<string | null>(null);
  const [picker, setPicker] = useState(true);
  const [studio, setStudio] = useState<StudioControls["studio"]>("asleep");
  const [activity, setActivity] = useState(false);
  const [branch, setBranch] = useState("main");
  const [base, setBase] = useState<string | null>(null);
  const [worktree, setWorktree] = useState(false);
  const [model, setModel] = useState(models[0].id);
  const [effort, setEffort] = useState<Effort | null>("medium");
  const [mode, setMode] = useState<ApprovalPolicy>("auto");
  const files = useRef<HTMLInputElement>(null);
  const chat = recent.find((c) => c.id === session);
  const { location, project: name } = chat ?? destination;
  const sleeping = location.machine === "Studio" && studio !== "online";
  const branches = { current: branch, branches: ["main", "release", "preview"], worktreeBases: ["main", "release", "preview", "origin/main"], defaultBase: "origin/main", dirty: 0 };

  function wake() {
    setStudio("waking");
    window.setTimeout(() => setStudio("online"), 850);
  }

  function expand(projectName: string) {
    setExpanded((prev) => prev.includes(projectName) ? prev : [...prev, projectName]);
  }

  function pick(next: Destination) {
    setDestination(next);
    setBranch("main");
    setBase(null);
    setPicker(false);
    setSession(null);
    expand(next.project);
  }

  function newTask(item: DemoProject) {
    pick(lastUsed(item, recent));
    setActivity(false);
  }

  function link(next: Destination) {
    setItems(items.some((item) => item.name === next.project)
      ? items.map((item) => item.name === next.project ? { ...item, locations: [...item.locations, next.location] } : item)
      : [...items, project(next.project, [next.location])]);
    pick(next);
  }

  function openChat(item: Chat) {
    setRecent(recent.map((c) => c.id === item.id && c.activity === "completed" ? { ...c, activity: undefined } : c));
    setPicker(false);
    setSession(item.id);
  }

  function send(message: string) {
    const next = {
      ...(chat ?? { ...destination, id: crypto.randomUUID() }),
      messages: [...(chat?.messages ?? []), message],
      settled: false,
      activity: chat?.activity === "asking" ? "working" as const : chat?.activity,
      modified: new Date().toISOString(),
    };
    setRecent([next, ...recent.filter((c) => c.id !== next.id)]);
    expand(next.project);
    setSession(next.id);
    setPicker(false);
  }

  const controls = chat ? (
    <span className="flex items-center gap-1.5 px-1 text-ui text-muted-foreground"><LockKeyhole className="size-3.5" />{location.machine}</span>
  ) : (
    <DestinationPicker projects={items} value={destination} open={picker} onOpen={setPicker}
      remembered={(item) => lastUsed(item, recent)} onPick={pick} onLink={link} studio={studio} wake={wake} />
  );

  return (
    <TooltipProvider>
      <DemoThemeBar />
      <div className="grid h-dvh grid-rows-[30%_1fr] bg-background text-foreground sm:flex">
        <ProjectsSidebar studio={studio} wake={wake} items={items} recent={recent} session={session} current={name} expanded={expanded}
          onNew={newTask} onOpen={openChat} destination={destination} onResume={() => pick(destination)}
          onSettle={(project) => setRecent(recent.map((c) => c.project === project ? { ...c, activity: undefined, settled: true } : c))}
          onToggle={(key) => setExpanded(expanded.includes(key) ? expanded.filter((n) => n !== key) : [...expanded, key])}
          onUpdate={(updated) => {
            setItems(items.map((item) => item.name === updated.name ? updated : item));
            if (updated.name === destination.project) {
              setDestination({ project: updated.name, location: updated.locations.find((l) => l.machine === destination.location.machine)! });
            }
          }} />
        <main className="flex min-h-0 min-w-0 flex-1 flex-col items-center overflow-y-auto">
          <div className={cn(
            "w-full max-w-[712px] py-5 [&_[data-composer-toolbar]]:flex-wrap",
            chat ? "flex min-h-full flex-col" : "my-auto sm:pb-28",
            picker && "[&_form>div:last-child>div:first-child]:invisible",
          )}>
            {chat && (
              <section className="flex-1 px-5 pb-10 text-ui">
                <h1 className="truncate font-medium">{chat.messages[0]}</h1>
                <p className="mt-1 break-all text-muted-foreground">{name} · {location.machine} · {location.path}</p>
                {chat.messages.map((message, index) => (
                  <p key={index} className="mt-5 ml-auto w-fit max-w-[85%] rounded-xl bg-muted px-3 py-2 break-words whitespace-pre-wrap">{message}</p>
                ))}
                <p role="status" className="mt-4 text-center text-xs text-muted-foreground">
                  Demo chat on {location.machine} · {chat.activity === "working" ? "Simulating work" : chat.activity === "asking" ? "Waiting for your reply" : "No agent started"}
                </p>
              </section>
            )}
            {sleeping && !picker && (
              <div className="mx-5 mb-3 flex items-center gap-3 text-ui" role="status">
                Studio is asleep
                <MachineAction machine={demoMachine({ project: name, location }, { studio, wake })} />
              </div>
            )}
            <input ref={files} hidden type="file" multiple onChange={(event) => {
              const attachments = Array.from(event.target.files ?? [], ({ name, size }) => ({
                name, path: name, size, isImage: false, preview: null, mimeType: null,
              }));
              restoreAttachments(attachmentKey(session, location.path), attachments);
              event.target.value = "";
            }} />
            <ChatInput key={session ?? "new"} isNewTask={!chat} sessionId={session} cwd={location.path}
              heading={<h1 className="mb-3 flex items-center gap-1 text-2xl font-semibold">
                <CarbonIcon className="size-6" />Carbon
              </h1>}
              held={sleeping ? "Wake Studio to send" : null}
              activity={{ open: activity, toggle: () => setActivity(!activity) }}
              onSend={(message, attachments) => send([message, ...attachments.map((file) => file.name)].filter(Boolean).join("\n"))}
              toolbar={
                <ComposerToolbar server="local" harness="claude_code" onHarnessChange={noop}
                  models={models} modelId={model} effort={effort} fast={false} onFastChange={noop} fastNote={null}
                  onModelChange={(id, level) => { setModel(id); setEffort(level); }}
                  onRefreshModels={noop} onReloadModels={noop} onSeedProvider={noop} loadingModels={false}
                  permissionMode={mode} onPermissionModeChange={setMode}
                  projects={items} projectPath={location.path} onSelectProject={noop} onAttachProject={noop}
                  branches={branches} branch={worktree ? base : branch} onSelectBranch={worktree ? setBase : setBranch} onOpenBranches={noop}
                  pendingBranch={null} onConfirmBranchSwitch={noop} onCancelBranchSwitch={noop}
                  useWorktree={worktree} onToggleWorktree={() => setWorktree(!worktree)}
                  onAttach={() => files.current?.click()} contextUsage={null}
                  isNewSession={!chat} busy={false} modelLast projectPicker={controls} extra={chat && controls} />
              } />
            {activity && !chat && (
              <div className="mx-5 mt-5 text-ui">
                {recent.filter((c) => !c.settled).slice(0, 5).map((c) => (
                  <button type="button" key={c.id} className="flex w-full gap-3 rounded-lg p-2 hover:bg-muted" onClick={() => openChat(c)}>
                    <span className="flex-1 truncate text-left">{c.messages[0]}</span>
                    <span className="text-muted-foreground">{c.project} · {c.location.machine}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </main>
      </div>
    </TooltipProvider>
  );
}
