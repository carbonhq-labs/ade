import { useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent, type FormEvent, type MutableRefObject, type ReactNode } from "react";
import Segmented from "@/components/Segmented";
import type { Viewport } from "@ui-sdk/core";
import { CanvasTheme } from "../CanvasTheme";
import { Layers } from "lucide-react";
import { SidebarFrame } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { TitleInput } from "@/components/layout/ViewTabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CanvasCommentTarget, CanvasComposerSlot, CanvasInspectorSlot } from "@/lib/canvasChat";
import { canvasKey, type CanvasFile } from "@/lib/canvasFile";
import { EmbeddedCanvas, useEditorStatus } from "@/lib/canvasWindow";
import type { Project } from "@/types/events";
import { useCanvasDocument } from "../useCanvasDocument";
import { EditorInspector, EditorNav, EditorNotice, EditorRoot, EditorStage, useEditorPages, useEditorState, type CanvasSdkApi } from "./parts";
import { EditorTransfer, ImportTool, TransferActions, TransferNotice } from "./Transfer";
import { useAgentPresence, usePreviewAgent, useSteadyDraft } from "./useAgentPresence";
import { useViewCommands } from "./useViewCommands";

/**
 * The canvas editor as the app mounts it (CBN-267): a canvas file, opened and saved through its
 * `CanvasSession`, inside the shell's sidebar, stage and inspector. The editing itself is
 * [parts.tsx](./parts.tsx); this is the file, the chrome and the notices around it.
 */
export function CanvasEditor({
  file,
  projects,
  collapsed,
  controlsOpen = true,
  sidebarStyle,
  onPeekHover,
  onPeekNavigate,
  resizeHandle,
  libraryError,
  onRename,
  onUse,
  apiRef,
  rememberView = true,
}: {
  file: CanvasFile;
  projects: Project[];
  collapsed: boolean;
  controlsOpen?: boolean;
  sidebarStyle?: CSSProperties;
  onPeekHover?: (over: boolean) => void;
  onPeekNavigate?: () => void;
  resizeHandle?: ReactNode;
  libraryError?: string;
  /** Absent where the file cannot be renamed, as in the demos. */
  onRename?: (name: string) => void;
  onUse?: () => void;
  apiRef?: MutableRefObject<CanvasSdkApi | null>;
  /**
   * Reopens each page at the view it last had, and the layers panel with the same layers open.
   * The demo turns it off, so its checks start alike, with every layer open.
   */
  rememberView?: boolean;
}) {
  const embedded = useContext(EmbeddedCanvas);
  const { doc, preview, previewOwner, error, saving, conflict, session } = useCanvasDocument(file);
  const target = useContext(CanvasCommentTarget);
  const composer = useContext(CanvasComposerSlot);
  useEditorStatus(canvasKey(file), !!doc, doc ? "" : error);
  const root = useRef<HTMLElement>(null);
  const focused = useRef<Element | null>(null);
  const [renaming, setRenaming] = useState(false);
  useEffect(() => {
    if (!embedded) root.current?.focus({ preventScroll: true });
  }, [!!doc, embedded]);

  // An agent's draft is what the board shows while it lasts, and nothing of the reader's lands
  // on it: the server refuses a draft whose file moved, so an edit here would end the agent's work.
  const own = useRef<CanvasSdkApi | null>(null);
  const api = apiRef ?? own;
  const draft = useSteadyDraft(doc ? preview : null);
  const agent = usePreviewAgent(draft ? previewOwner : null, file.project);
  useAgentPresence(api, doc, draft, previewOwner, agent);
  const [mode, setMode] = useState<"Design" | "Theme">("Design");
  // Each page's last view, kept on this machine: a huge page must not open fitted, which draws
  // every layer, so it reopens where the reader left it.
  const viewKey = "canvas-view:" + canvasKey(file);
  const views = useMemo<Record<string, Viewport>>(() => {
    try {
      return JSON.parse(localStorage.getItem(viewKey) ?? "{}");
    } catch {
      return {};
    }
  }, [viewKey]);
  useEffect(() => {
    const editor = api.current;
    if (!rememberView || !doc || !editor) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = editor.camera.subscribe(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const { page, viewport } = editor.view();
        views[page] = viewport;
        try {
          localStorage.setItem(viewKey, JSON.stringify(views));
        } catch {
          /* a full store only loses the reopen view */
        }
      }, 400);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!doc, rememberView, viewKey, views]);
  // Which layers are open in the panel, kept on this machine like the view: folding is the
  // reader's, so it never reaches the document or the agents reading it.
  const foldKey = "canvas-layers-open:" + canvasKey(file);
  const openLayers = useMemo<string[] | "all">(() => {
    if (!rememberView) return "all";
    try {
      const saved = JSON.parse(localStorage.getItem(foldKey) ?? "[]");
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  }, [foldKey, rememberView]);
  const keepOpenLayers = (open: string[]) => {
    if (!rememberView) return;
    try {
      localStorage.setItem(foldKey, JSON.stringify(open));
    } catch {
      /* a full store only loses what was open */
    }
  };
  useViewCommands({ api, root, focusedField: focused, session, mode, setMode, hasNavigation: !embedded && (!collapsed || !!onPeekHover) });

  const nav = (content: ReactNode) =>
    (!collapsed || onPeekHover) && (
      <SidebarFrame onPeekHover={onPeekHover}>
        <aside
          className="cs-nav"
          style={sidebarStyle}
          aria-label="Canvas navigation"
          onClickCapture={
            onPeekNavigate &&
            ((event) => {
              if (event.target instanceof Element && event.target.closest("button, input, select, textarea, label")) onPeekNavigate();
            })
          }
        >
          {!collapsed && resizeHandle}
          <header className="cs-title">
            <Layers size={15} />
            {renaming && onRename ? (
              <strong className="cs-title-field">
                <TitleInput title={file.name} label="Canvas name" onSave={onRename} onDone={() => setRenaming(false)} />
              </strong>
            ) : onRename ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button type="button" className="cs-title-name" onClick={() => setRenaming(true)}>
                    <strong>{file.name}</strong>
                  </button>
                </TooltipTrigger>
                <TooltipContent>Rename</TooltipContent>
              </Tooltip>
            ) : (
              <strong>{file.name}</strong>
            )}
          </header>
          {doc && <Segmented label="Canvas navigation mode" className="ce-tabs" value={mode}
            options={[{ value: "Design", label: "Design" }, { value: "Theme", label: "Theme" }]} onPick={setMode} />}
          <div className="cs-scroll">{content}</div>
        </aside>
      </SidebarFrame>
    );
  // `ce-editor` stays on the root: composerFocus.ts reads it to leave typing in the editor alone.
  const frame = {
    className: "ce-editor cs-app",
    "aria-label": "Canvas: " + file.name,
    tabIndex: -1,
    "data-canvas-key": canvasKey(file),
    onFocusCapture: (e: FocusEvent) => { focused.current = e.target; },
    onInputCapture: (e: FormEvent) => {
      if (e.target instanceof Element && e.target.matches("textarea,input[type=color]")) session.groupInput(e.target);
    },
    onPointerDownCapture: onUse,
    onKeyDownCapture: onUse,
  };
  // The composer floats over the stage inside the editor's root, so its keys stop here
  // rather than reaching the editor's shortcuts.
  const floating = composer && <div onKeyDown={(e) => e.stopPropagation()}>{composer}</div>;

  if (!doc)
    return (
      <section ref={root} {...frame}>
        {nav(null)}
        <div className="cs-stage">
          <div className="cs-load" role={error ? "alert" : "status"}>
            {error || "Opening canvas…"}
            {error && (
              <Button size="sm" onClick={() => void session.load()}>
                Retry
              </Button>
            )}
          </div>
          {floating && <div className="cs-hud cs-hud-end">{floating}</div>}
        </div>
      </section>
    );

  const notices = (
    <>
      <EditorNotice />
      <TransferNotice />
      {draft && (
        <p className="cs-notice" role="status" data-testid="canvas-agent-notice">
          <span className="cs-agent-dot" style={{ background: agent?.color }} />
          {agent?.name || "An agent"} is editing. The canvas unlocks when its edits are saved or dropped.
        </p>
      )}
      {libraryError && (
        <p className="cs-notice" role="alert">
          {libraryError}
        </p>
      )}
      {error && (
        <div role="alert" className="cs-notice">
          {error}
          <Button size="sm" disabled={saving} onClick={() => void (conflict ? session.keepMine() : session.flush())}>
            {conflict ? "Keep my edits" : "Retry save"}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              if (window.confirm("Discard unsaved edits and reload this canvas?")) void session.load();
            }}
          >
            Reload from disk
          </Button>
        </div>
      )}
    </>
  );
  const inspector = !embedded && controlsOpen;
  return (
    <EditorRoot
      ref={root}
      {...frame}
      apiRef={api}
      document={draft ?? doc}
      locked={!!draft}
      canAsk={!!target}
      view={rememberView ? (page) => views[page] : undefined}
      openLayers={openLayers}
      onOpenLayersChange={keepOpenLayers}
      // The session's document can move under the editor, on an agent's edit or another window's.
      // An edit made from the older one is refused, and the editor then shows what the session has.
      onDocumentChange={(next, { base, group }) => {
        session.change((current) => (current === base ? next : current), group);
        return session.get().doc === next;
      }}
      onUndo={() => void session.travel(false)}
      onRedo={() => void session.travel(true)}
    >
      <EditorTransfer root={root} session={session}>
      {nav(mode === "Theme" ? (
        <div className="cs-theme" inert={!!draft} key={draft ? "locked" : "editable"}>
          <CanvasTheme readOnly={!!draft} doc={draft ?? doc} project={file.project} projects={projects}
            change={apply => api.current?.write(apply)} />
        </div>
      ) : <EditorNav />)}
      <div className="cs-stage">
        <EditorStage file={session.file} history={{ undo: session.canTravel(false), redo: session.canTravel(true) }} extra={<ImportTool />} />
        <div className="cs-hud">
          {embedded && <PageSwitch name={file.name} />}
          {!inspector && <div className="cs-stage-notices">{notices}</div>}
          <span className="cs-hud-fill" />
          {floating}
        </div>
      </div>
      {!embedded && (
        <aside className="cs-inspector" hidden={!controlsOpen} aria-label="Canvas inspector">
          <header className="cs-inspector-head">
            <span aria-live="polite">{saving ? "Saving…" : "Inspector"}</span>
          </header>
          {controlsOpen && notices}
          <div className="cs-scroll">
            <EditorInspector actions={<TransferActions />} />
            <IdleInspector />
          </div>
        </aside>
      )}
      </EditorTransfer>
    </EditorRoot>
  );
}

/** The host's slot under Page, outside the inspector's lock so it stays usable while an agent edits. */
function IdleInspector() {
  const slot = useContext(CanvasInspectorSlot);
  const { selected } = useEditorState();
  return slot && !selected.length ? <div className="cs-inspector-idle">{slot}</div> : null;
}

/** A session's Design tab has no sidebar, so the file's name and its pages sit on the stage. */
function PageSwitch({ name }: { name: string }) {
  const { pages, page, setPage } = useEditorPages();
  return (
    <div className="cs-page-switch">
      <span>{name}</span>
      {pages.length > 1 && (
        <SelectField
          label="Canvas page"
          value={page}
          options={pages.map((p) => ({ value: p.id, label: p.name }))}
          onChange={setPage}
          size="sm"
          className="max-w-52 shrink"
        />
      )}
    </div>
  );
}
