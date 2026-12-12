import { useCallback, useEffect, useState, type ReactNode } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { ImagePlus, Check, ChevronDown, ExternalLink, MessageSquare, Plus, X } from "lucide-react";
import ComposerToolbar from "@/components/composer/ComposerToolbar";
import { invoke, serverOfPath } from "@/lib/transport";
import { GENERATION_DISCLOSURE, submitCanvasGeneration } from "@/lib/canvasGeneration";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import ChatInput from "@/components/ChatInput";
import { DEFAULT_FLOATING_SIZE, FloatingComposerCard } from "@/components/chat/FloatingComposer";
import { useCanvasWindowPart } from "@/lib/canvasWindow";
import { restoreAnnotations, useAnnotations, type PendingAnnotation } from "@/hooks/useAnnotations";
import { HeaderIconButton } from "@/components/layout/IssueTabs";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { CanvasFile } from "@/hooks/useCanvasLibrary";
import {
  addAttachmentPaths,
  droppedAttachmentPaths,
  pickAttachments,
  sendWithAttachments,
} from "@/hooks/useAttachments";
import { readDraft, writeDraft } from "@/hooks/useDraft";
import { useSlashCommands } from "@/hooks/useSlashCommands";
import { useMcpMentions } from "@/hooks/useMcpMentions";
import type { Connected } from "@/lib/issueTracker";
import { useHotkey } from "@/hooks/useHotkey";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import {
  canvasDraftKey,
  registerCanvasComposer,
  tabTitle,
  useCanvasConversationChoices,
  type CanvasChatDock,
  type CanvasPick,
} from "@/lib/canvasChat";
import type { ApprovalPolicy, Attachment, Effort, Harness, Model, ModelId, PromptDelivery, SessionIndexItem } from "@/types/events";

/// A conversation's place is fixed once it exists, and a canvas has no branch to
/// pick, so the row's project, branch and worktree controls never render. Their
/// props are required all the same.
export const NO_PLACE = {
  projects: [], branches: null, branch: null, pendingBranch: null, useWorktree: false,
  onSelectProject: () => {}, onAttachProject: () => {}, onSelectBranch: () => {}, onOpenBranches: () => {},
  onConfirmBranchSwitch: () => {}, onCancelBranchSwitch: () => {}, onToggleWorktree: () => {},
};

export type CanvasPicker = {
  models: Model[];
  modelId: ModelId;
  effort: Effort | null;
  fast: boolean;
  fastNote: string | null;
  permissionMode: ApprovalPolicy;
  contextUsage: { used: number; max: number } | null;
  loadingModels: boolean;
  onPick: (pick: CanvasPick) => void;
  onRefreshModels: () => void;
  onReloadModels: () => void;
  onSeedProvider: (provider: string) => void;
};

export function CanvasComposer({
  file,
  dock,
  items,
  modelTakesImages,
  harness,
  cwd,
  issueTrackers,
  busy,
  send,
  onStop,
  onOpenInTasks,
  transcript,
  dictation,
  dictating,
  onCancelRecording,
  appError,
  onDismissAppError,
  picker,
}: {
  file: CanvasFile;
  dock: CanvasChatDock;
  items: SessionIndexItem[];
  modelTakesImages: boolean;
  harness: Harness;
  cwd: string;
  issueTrackers: Connected;
  busy: boolean;
  send: (text: string, attachments: Attachment[], annotations: PendingAnnotation[], delivery?: PromptDelivery) => Promise<string>;
  onStop: () => Promise<void>;
  /// Opens the active conversation in Tasks. Absent until it has been sent to.
  onOpenInTasks?: () => void;
  transcript: () => ReactNode;
  dictation: ReactNode;
  dictating: boolean;
  onCancelRecording: () => boolean;
  /// The app's own error slot — dictation reports there — drawn here since the
  /// session composer that normally shows it is hidden.
  appError: string | null;
  onDismissAppError: () => void;
  /// The model, effort and stance this conversation will send with.
  picker: CanvasPicker;
}) {
  const active = dock.tabs.find((t) => t.id === dock.active) ?? dock.tabs[0];
  const title = tabTitle(active, dock, items);
  const key = canvasDraftKey(file, dock);
  const { commands, loading } = useSlashCommands(cwd, harness);
  const mcpServers = useMcpMentions(cwd, harness);
  const [size, setSize] = useLocalStorage("carbon.canvas.composerSize", DEFAULT_FLOATING_SIZE);
  useCanvasWindowPart("chat", ({ command }) => {
    if (command.group === "view" && command.args.op === "width") {
      const width = command.args.pixels;
      setSize(previous => ({ ...previous, width }));
    }
  });
  const [generating, setGenerating] = useState(false);
  const [imageSubmittedFor, setImageSubmittedFor] = useState<string | null>(null);
  const [imagePrompt, setImagePrompt] = useState("");
  const [imageError, setImageError] = useState("");
  const [submittingImage, setSubmittingImage] = useState(false);
  const [picking, setPicking] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [sending, setSending] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const setError = useCallback((error: string) => setErrors(prev => ({ ...prev, [key]: error })), [key]);
  const { setMinimized } = dock;
  const { choices, error: pickerError } = useCanvasConversationChoices(file.project, picking);
  const annotations = useAnnotations(key);
  useEffect(() => {
    if (dictating || annotations.length) setMinimized(false);
  }, [dictating, annotations.length, setMinimized]);

  const attachFiles = () => {
    setMinimized(false);
    void pickAttachments(key).catch((e) => setError(String(e)));
  };
  useHotkey("attach", attachFiles, { page: true });

  // The window is the drop target, as in the session composer: while a canvas
  // is open that composer is hidden and stands down, so the file lands here.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let live = true;
    let webview;
    try {
      webview = getCurrentWebview();
    } catch {
      return;
    }
    void webview
      .onDragDropEvent((event) => {
        if (!live) return;
        const kind = event.payload.type;
        setDragging(kind === "enter" || kind === "over");
        if (kind === "drop") {
          const attachments = droppedAttachmentPaths(event.payload);
          if (!attachments.length) return;
          setMinimized(false);
          void addAttachmentPaths(key, attachments).catch((e) => setError(String(e)));
        }
      })
      .then((off) => {
        if (live) unlisten = off;
        else off();
      });
    return () => {
      live = false;
      unlisten?.();
    };
  }, [key, setMinimized, setError]);

  const openTabs = new Set(dock.tabs.map(t => t.id));
  const others = choices?.filter(c => !openTabs.has(c.sessionId));
  const heading = (
    <>
      <MessageSquare className="pointer-events-none relative size-4 shrink-0 text-muted-foreground" />
      <span className="pointer-events-none relative ml-1 min-w-0 truncate text-ui font-medium">{title}</span>
      <DropdownMenu open={picking} onOpenChange={setPicking}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`Conversation: ${title}`}
            className="relative shrink-0 text-muted-foreground"
          >
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-80 w-72 overflow-y-auto">
          <DropdownMenuLabel>Conversations on this canvas</DropdownMenuLabel>
          {dock.tabs.map((tab) => (
            <DropdownMenuItem key={tab.id} onSelect={() => dock.select(tab.id)}>
              <MessageSquare />
              <span className="truncate">{tabTitle(tab, dock, items)}</span>
              {tab.id === active.id && <Check className="ml-auto" />}
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem onSelect={() => dock.add(crypto.randomUUID(), true)}>
            <Plus />
            New conversation
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>Open existing conversation</DropdownMenuLabel>
          {pickerError ? (
            <DropdownMenuItem disabled>{pickerError}</DropdownMenuItem>
          ) : !others ? (
            <DropdownMenuItem disabled>Loading conversations…</DropdownMenuItem>
          ) : others.length ? (
            others.map((i) => (
              <DropdownMenuItem key={i.sessionId} onSelect={() => dock.add(i.sessionId, false)}>
                <span className="truncate">{i.title}</span>
              </DropdownMenuItem>
            ))
          ) : (
            <DropdownMenuItem disabled>No other conversations in this project</DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!onOpenInTasks} onSelect={() => onOpenInTasks?.()}>
            <ExternalLink /> Open in Tasks
          </DropdownMenuItem>
          {active.id !== dock.tabs[0].id && (
            <DropdownMenuItem onSelect={() => dock.close(active.id)}><X /> Close conversation tab</DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );

  async function sendMessage(message: string, annotations: PendingAnnotation[], delivery?: PromptDelivery) {
    const draft = readDraft(key);
    try {
      setSending(prev => ({ ...prev, [key]: true }));
      setError("");
      await sendWithAttachments(key, async attachments => { await send(message, attachments, annotations, delivery); });
    } catch (e) {
      const next = readDraft(key);
      writeDraft(key, [draft, next].filter(Boolean).join("\n"));
      restoreAnnotations(key, annotations);
      setError(String(e));
    } finally {
      setSending(prev => ({ ...prev, [key]: false }));
    }
  }

  async function generateImage() {
    setSubmittingImage(true);
    setImageError("");
    try {
      const receipt = await submitCanvasGeneration(() => invoke("canvas_generate_image", {
        sessionId: active.id, project: file.project, folder: file.folder, canvas: file.name,
        prompt: imagePrompt, harness, acceptPlanUsage: true, layer: null, fill: null,
      }), task => send(task, [], []));
      setImageSubmittedFor(receipt.sessionId);
      dock.setOpen(true);
      setMinimized(false);
      setGenerating(false);
      setImagePrompt("");
    } catch (e) {
      setImageError(String(e));
    } finally {
      setSubmittingImage(false);
    }
  }

  return <><Dialog open={generating} onOpenChange={open => { if (!submittingImage) setGenerating(open); }}>
    <DialogContent dismissible={!submittingImage} showClose={!submittingImage}>
      <DialogHeader><DialogTitle>Generate an image</DialogTitle>
        <DialogDescription>{GENERATION_DISCLOSURE}</DialogDescription>
      </DialogHeader>
      <label className="grid gap-2 text-sm">Describe your image
        <textarea className="min-h-28 rounded-md border bg-transparent p-3" value={imagePrompt} onChange={e => setImagePrompt(e.target.value)} disabled={submittingImage} />
      </label>
      {imageError && <p role="alert" className="text-sm text-destructive">{imageError}</p>}
      <div className="flex justify-end"><Button disabled={busy || submittingImage || !imagePrompt.trim()} onClick={() => void generateImage()}>{submittingImage ? "Submitting…" : "Generate image"}</Button></div>
    </DialogContent>
  </Dialog><FloatingComposerCard
    canvas heading={heading} busy={busy} transcript={transcript} session={active.id}
    hidden={!!dock.minimized} setHidden={setMinimized} expanded={dock.open} setExpanded={dock.setOpen}
    stored={size} setStored={setSize}
    composer={<div className="relative">
      {imageSubmittedFor === active.id && <p role="status" className="px-3 pt-3 text-sm text-muted-foreground">Image task submitted. The image is saved only after the agent reports successful placement.</p>}
      {dragging && <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-b-2xl bg-background/80">Drop to attach</div>}
      <ChatInput floating sessionId={active.id} draftKey={key} canvasInputRef={registerCanvasComposer}
        cwd={cwd} sessions={items} commands={commands} commandsLoading={loading} mcpServers={mcpServers}
        issueTrackers={issueTrackers} issuesConnected={issueTrackers.linear || issueTrackers.github}
        placeholder={busy ? "Steer this turn…" : "Ask about this canvas…"}
        held={sending[key] ? "Sending message…" : null}
        busy={busy} modelTakesImages={modelTakesImages}
        onSend={(text, _pins, annotations, delivery) => void sendMessage(text, annotations, delivery)} onStop={() => void onStop().catch(e => setError(String(e)))}
        dictating={dictating} dictation={dictation} onCancelRecording={onCancelRecording}
        error={errors[key] || appError} onDismissError={() => errors[key] ? setError("") : onDismissAppError()}
        toolbar={<ComposerToolbar
          {...NO_PLACE}
          server={serverOfPath(file.project)} projectPath={file.project} harness={harness} onHarnessChange={() => {}}
          models={picker.models} modelId={picker.modelId} effort={picker.effort}
          fast={picker.fast} fastNote={picker.fastNote}
          onFastChange={fast => picker.onPick({ fast })}
          onModelChange={(modelId, effort) => picker.onPick({ modelId, effort })}
          onRefreshModels={picker.onRefreshModels} onReloadModels={picker.onReloadModels}
          onSeedProvider={picker.onSeedProvider} loadingModels={picker.loadingModels}
          permissionMode={picker.permissionMode} onPermissionModeChange={permissionMode => picker.onPick({ permissionMode })}
          onAttach={attachFiles} contextUsage={picker.contextUsage}
          isNewSession={false} busy={busy} sessionId={active.draft ? null : active.id}
          extra={<HeaderIconButton label="Generate an image" onClick={() => setGenerating(true)}><ImagePlus className="size-4" /></HeaderIconButton>}
        />}
      />
    </div>}
  /></>;
}
