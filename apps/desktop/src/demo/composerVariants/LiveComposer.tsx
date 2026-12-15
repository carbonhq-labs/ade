import { useState } from "react";
import ChatInput from "@/components/ChatInput";
import { MoveProgress } from "@/components/composer/ConversationMachine";
import AutoContinueNotice from "@/components/composer/AutoContinueNotice";
import ComposerToolbar, { AddContext } from "@/components/composer/ComposerToolbar";
import DictateControl from "@/components/composer/DictateControl";
import HandoffRow from "@/components/composer/HandoffRow";
import { nextEffort } from "@/components/composer/ModelSelector";
import PageMentionPicker from "@/components/spaces/PageMentionPicker";
import { pickAttachments, readAttachments, restoreAttachments } from "@/hooks/useAttachments";
import { readAnnotations, restoreAnnotations, type PendingAnnotation } from "@/hooks/useAnnotations";
import { appendToDraft, readDraft, writeDraft } from "@/hooks/useDraft";
import { useEnabledAgents } from "@/hooks/useEnabledAgents";
import { useHotkey } from "@/hooks/useHotkey";
import { useChord } from "@/hooks/useShortcuts";
import { focusComposerEnd } from "@/lib/composerFocus";
import { offersFast } from "@/lib/fastMode";
import { handoffActions } from "@/lib/handoff";
import { lockedMidTurn } from "@/lib/liveControls";
import { nextHarness } from "@/lib/model";
import { pagePromptContext } from "@/lib/pages";
import { formatChord } from "@/lib/shortcuts";
import { cycledModels } from "@/lib/starredModels";
import type { ApprovalPolicy, Attachment, Effort, Harness, PromptDelivery } from "@/types/events";
import { branches, commands, describeFiles, draftKey as previewKey, models, projects, servers, sessions } from "./fixtures";
import WorkspaceBar from "@/components/composer/WorkspaceBar";
import type { ExistingWorktree } from "@/hooks/useDrafts";
import { ProjectControls } from "./WorkspaceBar";

export type Scenario = "new" | "idle" | "busy" | "error" | "waiting" | "archived";
const reset = new Date(Date.now() + 3_600_000).toISOString();
type Message = { text: string; attachments: Attachment[]; annotations: PendingAnnotation[] };

export default function LiveComposer({ state, changeState, layout, floating, atomName, initialHarness = "claude_code", onAgentChange }: {
  state: Scenario;
  changeState: (state: Scenario) => void;
  layout: string;
  floating?: boolean;
  atomName?: string;
  initialHarness?: Harness;
  onAgentChange?: (agent: Harness) => void;
}) {
  const workspace = layout === "workspace";
  const fresh = state === "new";
  const busy = state === "busy";
  const draftKey = floating ? `floating-preview-${fresh ? "new" : atomName ?? "chat"}` : previewKey;
  const [projectList, setProjectList] = useState(projects);
  const [path, setPath] = useState(projects[0].path);
  const [branch, setBranch] = useState("main");
  const [base, setBase] = useState("main");
  const [cloud, setCloud] = useState(false);
  const [remote, setRemote] = useState(false);
  const [progress, setProgress] = useState("");
  const [destinationName, setDestinationName] = useState("");
  const previewMove = async (name: string) => {
    setDestinationName(name);
    for (const stage of [remote ? "Preparing device" : "Waking", "Capturing", "Restoring"]) {
      setProgress(stage);
      await new Promise(resolve => setTimeout(resolve, 800));
    }
    setProgress("");
    setRemote(!remote);
  };
  const [worktree, setWorktree] = useState(true);
  const [tree, setTree] = useState<ExistingWorktree | null>(null);
  const chooseCheckout = (create: boolean) => { setTree(null); setWorktree(create); };
  const toggleWorktree = () => chooseCheckout(!worktree);
  const attach = (list: typeof projects) => {
    setProjectList(list);
    setPath(list.at(-1)?.path ?? "");
  };
  const [harness, setHarness] = useState<Harness>(initialHarness);
  const [catalog, setCatalog] = useState(models[initialHarness]);
  const [model, setModel] = useState(catalog[0]);
  const [effort, setEffort] = useState<Effort | null>(model.defaultEffort);
  const [fast, setFast] = useState(false);
  const [permission, setPermission] = useState<ApprovalPolicy>("auto");
  const [recording, setRecording] = useState(false);
  const [pickingPage, setPickingPage] = useState(false);
  const [activity, setActivity] = useState(false);
  const [resume, setResume] = useState(true);
  const [queue, setQueue] = useState<Message[]>([]);
  const [receipt, setReceipt] = useState("");
  const [saved, setSaved] = useState<Message | null>(null);
  const agents = useEnabledAgents();
  const draftChord = useChord("composer.draft");

  function selectAgent(agent: Harness, provider = "gateway") {
    const list = agent === "fx"
      ? models[provider === "grok" || provider === "codex" ? provider : "fx"].map(m => ({ ...m, provider }))
      : models[agent];
    setHarness(agent);
    onAgentChange?.(agent);
    setCatalog(list);
    setModel(list[0]);
    setEffort(list[0].defaultEffort);
    setFast(false);
  }

  function dictate() {
    if (recording) {
      appendToDraft(draftKey, "Check the layout in dark mode too.");
      focusComposerEnd();
    }
    setRecording(!recording);
  }

  function send(text: string, attachments: Attachment[] = [], annotations: PendingAnnotation[] = [], delivery: PromptDelivery = "steer") {
    const queued = busy && delivery === "queue";
    if (queued) setQueue(items => [...items, { text, attachments, annotations }]);
    setReceipt([queued ? "Queued" : busy ? "Steered" : "Sent", text, ...attachments.map(a => a.name),
      ...annotations.map(a => a.note)].filter(Boolean).join(" · "));
    changeState("busy");
  }

  function restore(message: Message) {
    restoreAttachments(draftKey, message.attachments);
    restoreAnnotations(draftKey, message.annotations);
  }

  useHotkey("dictate", dictate, { enabled: state !== "archived" });
  useHotkey("composer.draft", () => {
    setSaved({ text: readDraft(draftKey), attachments: readAttachments(draftKey), annotations: readAnnotations(draftKey) });
    setReceipt("Draft saved in this preview");
  }, { enabled: fresh });
  useHotkey("harness.next", () => selectAgent(nextHarness(harness, agents)), { enabled: fresh });
  useHotkey("worktree.toggle", toggleWorktree, { enabled: fresh && !!path && !(workspace && cloud) });
  useHotkey("project.next", () => {
    const index = projectList.findIndex(p => p.path === path);
    setPath(projectList[(index + 1) % projectList.length].path);
  }, { enabled: fresh });
  useHotkey("model.next", () => {
    const list = cycledModels(catalog, harness, model.id);
    const next = list[(list.indexOf(model) + 1) % list.length];
    if (next) { setModel(next); setEffort(next.defaultEffort); }
  }, { enabled: !lockedMidTurn(harness, "model", busy) });
  useHotkey("effort.next", () => setEffort(nextEffort(model, effort)), {
    enabled: !lockedMidTurn(harness, "effort", busy),
  });
  useHotkey("composer.fast", () => setFast(!fast), {
    enabled: offersFast(harness, model) && !lockedMidTurn(harness, "fast", busy),
  });

  const contextActions = { onAttach: () => void pickAttachments(draftKey), onMentionPage: () => setPickingPage(true) };
  const destination = { projects: projectList, path, selectProject: setPath, onAttach: attach, cloud, setCloud };
  return (
    <div
      onDragOver={e => e.preventDefault()}
      onDrop={e => {
        e.preventDefault();
        restoreAttachments(draftKey, describeFiles(e.dataTransfer.files));
      }}
      onPasteCapture={e => {
        if (!e.clipboardData.files.length) return;
        e.preventDefault();
        e.stopPropagation();
        restoreAttachments(draftKey, describeFiles(e.clipboardData.files));
      }}
    >
      <ChatInput
        floating={floating}
        draftKey={draftKey}
        sessionId={fresh ? null : draftKey}
        isNewTask={fresh}
        inlineContext={!fresh && layout === "current" && <AddContext {...contextActions} />}
        heading={workspace && (
          <WorkspaceBar projects={projectList} projectPath={path || null} draftKey={draftKey}
            onSelectProject={next => { setPath(next ?? ""); setTree(null); }}
            onAttachProject={(_, list) => attach(list)}
            cloud={{ state: cloud ? { project: path, ready: { server: "demo", path, branch: base } } : null,
              start: () => setCloud(true), cancel: () => setCloud(false) }}
            existingWorktree={tree} selectExistingWorktree={next => { setWorktree(false); setTree(next); }}
            useWorktree={worktree} setUseWorktree={chooseCheckout}
            branches={{ current: branch, branches, worktreeBases: [...branches, "origin/main"], defaultBase: "main", dirty: 0 }}
            branch={worktree ? base : branch} onSelectBranch={worktree ? setBase : setBranch}
            onOpenBranches={() => {}} pendingBranch={null} onConfirmBranchSwitch={() => {}} onCancelBranchSwitch={() => {}} />
        )}
        workspace={workspace && fresh}
        placeholder={atomName ? `Message ${atomName}…` : workspace && fresh ? "Ask anything, / for commands, @ for context" : undefined}
        cwd={path}
        busy={busy}
        archived={state === "archived"}
        onUnarchive={() => changeState("idle")}
        error={state === "error" ? "The connection closed before the message was sent. Try again." : null}
        onDismissError={() => changeState("idle")}
        held={progress || null}
        pending={progress ? <MoveProgress name={destinationName} /> : state === "waiting" && <AutoContinueNotice at={reset} off={!resume} onToggle={setResume} />}
        onSend={send}
        onStop={() => { changeState("idle"); setReceipt("Stopped"); }}
        queuedCount={queue.length}
        onCancelQueued={async () => {
          const last = queue.at(-1);
          if (!last) return null;
          setQueue(queue.slice(0, -1));
          restore(last);
          setReceipt("Returned to draft");
          return {
            id: crypto.randomUUID(), sessionId: draftKey, text: last.text, from: null, steer: false,
            attachmentPaths: last.attachments.map(a => a.path), issues: [], mcpServers: [], annotations: last.annotations,
          };
        }}
        sessions={sessions}
        commands={commands}
        mcpServers={servers}
        issuesConnected
        issueTrackers={{ github: true, linear: false }}
        draftHint={draftChord && `${formatChord(draftChord).join("")} to save as draft`}
        activity={{ open: activity, toggle: () => setActivity(!activity) }}
        handoff={
          <HandoffRow actions={handoffActions({
            branch, dirty: 2, upstream: null, ahead: 1, defaultBranch: "main", aheadOfBase: 1,
          }, false, true)} onSend={prompt => send(prompt, [], [], "queue")} />
        }
        modelTakesImages={model.acceptsImages}
        dictating={recording}
        onCancelRecording={() => { setRecording(false); return recording; }}
        dictation={
          <DictateControl state={recording ? "recording" : "idle"} level={0.4} savedAudio={null}
            onStart={dictate} onStop={dictate} onCancel={() => setRecording(false)}
            onRetry={dictate} onReveal={() => {}} />
        }
        toolbar={
          <ComposerToolbar
            server={!fresh && remote ? "demo" : "local"} harness={harness} onHarnessChange={selectAgent}
            models={catalog} modelId={model.id} effort={effort} fast={fast} onFastChange={setFast} fastNote={null}
            onModelChange={(id, level) => {
              const next = catalog.find(m => m.id === id) ?? model;
              setModel(next);
              setEffort(level ?? next.defaultEffort);
            }}
            onRefreshModels={() => {}} onReloadModels={() => {}} loadingModels={false}
            onSeedProvider={provider => selectAgent("fx", provider)}
            permissionMode={permission} onPermissionModeChange={setPermission}
            projects={projectList} projectPath={path} destinationAbove={workspace} onSelectProject={next => setPath(next ?? "")}
            projectPicker={layout === "prism" ? <ProjectControls {...destination} /> : undefined}
            onAttachProject={(_, list) => attach(list)}
            branches={{ current: branch, branches, worktreeBases: [...branches, "origin/main"], defaultBase: "origin/main", dirty: 0 }}
            branch={worktree ? base : branch} onSelectBranch={worktree ? setBase : setBranch}
            onOpenBranches={() => {}} pendingBranch={null} onConfirmBranchSwitch={() => {}} onCancelBranchSwitch={() => {}}
            useWorktree={worktree} onToggleWorktree={toggleWorktree}
            {...(!fresh && layout === "current" ? { conversation: { branch, tokens: 2_600_000, machine: {
              progress: progress || undefined,
              blocked: busy ? "Wait for this turn to finish before moving." : undefined,
              choices: [{ name: remote ? "This computer" : "Cloud", local: remote, select: previewMove }],
            } } } : contextActions)}
            contextUsage={fresh ? null : { used: 74000, max: 200000 }}
            sessionId={fresh ? null : draftKey} isNewSession={fresh} busy={busy} modelLast={fresh}
          />
        }
      />
      {!floating && <div className="mx-4 flex flex-wrap items-center gap-2 text-ui text-muted-foreground" role="status">
        {receipt && <span className="min-w-0 flex-1 truncate">{receipt}</span>}
        {queue.length > 0 && <span>{queue.length} queued · Esc to edit</span>}
        {saved && <button className="underline" onClick={() => {
          writeDraft(draftKey, saved.text);
          restore(saved);
          setSaved(null);
          setReceipt("");
          focusComposerEnd();
        }}>Restore draft</button>}
      </div>}
      {fresh && activity && (
        <div id="new-task-activity" className="mx-4 mt-4 rounded-xl border border-border bg-card p-4 text-ui">
          <h2 className="mb-2 font-medium">Recent tasks</h2>
          {sessions.map(item => <p key={item.sessionId} className="text-muted-foreground">{item.title}</p>)}
        </div>
      )}
      <PageMentionPicker open={pickingPage} onOpenChange={setPickingPage} visibleProjects={null}
        onSelect={page => { appendToDraft(draftKey, pagePromptContext(page, "local")); focusComposerEnd(); }} />
    </div>
  );
}
