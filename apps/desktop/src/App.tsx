import { AtomConversation, useAtomConversation } from "@/components/atoms/AtomConversation";
import { useDesktopWorkspace, WorkspaceData } from "@/components/workspace/DesktopWorkspace";
import { WorkspacePreview, PreviewNavigation, useInspectedThread, useWorkspacePreview, type PreviewSearchProps } from "@/components/WorkspacePreview";
import TaskControls from "@/components/composer/TaskControls";
import { MachineSetupLaunch } from "@/components/cloud/MachineSetupLaunch";
import { useComposerTask } from "@/hooks/useComposerTask";
import { hasTaskAccess, isCloudConversation, openCloudSettings, openCloudTask, useCloudAccount, type ProjectSetup } from "@/lib/workspaceCloud";
import { CloudTaskChat, CloudTaskRows } from "@/components/cloud/CloudTaskChat";
import { useConversationMove } from "@/components/composer/useConversationMove";
import CloudSetup from "@/components/composer/CloudSetup";
import { IS_MAC } from "@/lib/platform";
import { useCanvasDesktop } from "@/hooks/useCanvasDesktop";
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";

import { displayPath, invoke, listen, LOCAL, noteSession, serverOfPath } from "@/lib/transport";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { ExternalLink, FileDiff, MessageSquare, Minimize2, Plus } from "lucide-react";
import { SessionToolBody, SessionToolIcon } from "@/components/layout/SessionToolTab";
import { EMPTY_DOCK, dockTab, closeDockTab, expandTab, isTerminalView, terminalView, terminalLabel, reconcileTerminals, type TerminalView, type TerminalTab, type SessionDock } from "@/lib/sessionDock";

import { Button } from "@/components/ui/button";
import SubscriptionUsageButton from "@/components/SubscriptionUsageButton";
import ProfileMenu from "@/components/profile/ProfileMenu";
import ProfilePage from "@/components/profile/ProfilePage";

import "./App.css";
import { openPage, pagePromptContext, setPageChatHandler, setPageOpener, setPageTaskHandler, type LocatedPage, type Page, type PageTarget } from "@/lib/pages";
import { setVideoOpener, type VideoTarget } from "@/lib/videos";
import Chat from "@/components/Chat";
import ChatInput from "@/components/ChatInput";
import DiffWorkerPool from "@/components/DiffWorkerPool";
import NoticeStack from "@/components/NoticeStack";
import WorkspaceDialog from "@/components/cloud/WorkspaceDialog";
import LinkDialog from "@/components/chat/LinkDialog";
import QuitDialog from "@/components/QuitDialog";
import type { SettingsTab } from "@/components/SettingsPage";
import WorktreeDialog, { type WorktreePrompt } from "@/components/WorktreeDialog";
import { useInstallWithServers } from "@/components/ServerUpdateDialog";
import MorePanel from "@/components/MorePanel";
import PinnedSummary, { PinnedSummaryToggle } from "@/components/PinnedSummary";
import { summarySources } from "@/lib/pinnedSummary";
import { CanvasSummary } from "@/components/canvases/CanvasSummary";
import { usePinnedSummary } from "@/hooks/usePinnedSummary";
import { TerminalOutline18 } from "@/components/icons/nucleo/TerminalOutline18";
import PlanPanel from "@/components/PlanPanel";

// Nothing here is on first paint, so each is its own chunk, fetched the first
// time its view opens (`MountOnce`) rather than parsed on every launch. The
// `preloadable` pages are also fetched once the app is idle, so a first switch
// to one is not a beat late.
import type { TerminalControls } from "@/components/terminal/TerminalPane";
import { preloadable } from "@/lib/preloadable";
const TerminalPane = lazy(() => import("@/components/terminal/TerminalPane"));
const ChangesView = preloadable(() => import("@/components/changes/ChangesView"));
const FilesView = preloadable(() => import("@/components/files/FilesView"));
const DocsPanel = lazy(() => import("@/components/DocsPanel"));
const SettingsPage = lazy(() => import("@/components/SettingsPage"));

/// How far the titlebar's tabs start past the separator over the sidebar's
/// edge. Flush, the lit tab's pill was drawn over the line and hid it.
const TABS_PAST_SEPARATOR = 8;
/// Stands in for the active list until it has been read, one object so the
/// memos keyed on it hold.
const NO_ITEMS: SessionIndexItem[] = [];
const IssuePanel = lazy(() => import("@/components/IssuePanel"));
const PageMentionPicker = lazy(() => import("@/components/spaces/PageMentionPicker"));
const SpacesView = preloadable(() => import("@/components/spaces/SpacesView"));
const IssuesView = preloadable(() => import("@/components/IssuesView"));
const IssueTabView = lazy(() => import("@/components/IssueTabView"));
const PrPanel = lazy(() => import("@/components/PrPanel"));
const BrowserPane = lazy(() => import("@/components/browser/BrowserPane"));
import {
  activateTab,
  clearOpenError,
  closeTab,
  navigate,
  openInBackground,
  openInBrowser,
  reachableUrl,
  setPendingTab,
  trackBrowserOpen,
  closeBlankTab,
  useBlankTabs,
  setAnnotateHandler,
  useBrowserTabs,
} from "@/lib/browser";
import { boardLinkRoute, linkRoute } from "@/lib/linkRoute";
import { setLinkOpener } from "@/lib/openLink";
import { setSurfaceOpener } from "@/lib/surfaceOpen";
import { repoChanged } from "@/lib/prSync";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useAllSessions } from "@/hooks/useAllSessions";
import { useChanges } from "@/hooks/useChanges";
import { usePrMarks } from "@/hooks/usePrMarks";
import { usePrReady } from "@/hooks/usePrReady";
import { useWorkStatus } from "@/hooks/useWorkStatus";
import HandoffRow from "@/components/composer/HandoffRow";
import HomeCards, { type ProfileHeatmap } from "@/components/home/HomeCards";
import WorkspaceBar, { type DestinationProps } from "@/components/composer/WorkspaceBar";
import { trackFeature } from "@/lib/analytics";
import { handoffActions } from "@/lib/handoff";
import { prTabVisible, usePullRequest } from "@/hooks/usePullRequest";
import RightPanel, {
  MountOnce,
  PANEL_LABELS,
  PanelToggle,
  TabBody,
  tabOrder,
  type PanelSide,
  type PanelTab,
} from "@/components/RightPanel";
import {
  SIDEBAR_MIN,
  useChatColumnFloor,
  usePaneWidth,
} from "@/components/ResizeHandle";
import Sidebar, {
  SEARCH_INPUT_ID,
  SidebarToggle,
  filterSessions,
} from "@/components/Sidebar";
import { useChord } from "@/hooks/useShortcuts";
import { type Chord, formatChords } from "@/lib/shortcuts";
import Crew from "@/components/Crew";
import SplitView, { DragGhost, DropZone, type PaneChat } from "@/components/SplitView";
import { DROP_ATTR, useSessionDrag, type DropTarget } from "@/lib/dragSession";
import {
  closePane,
  dropLabel,
  EMPTY_VIEW,
  GROUPS_KEY,
  groupName,
  members,
  groupOf,
  openBeside,
  paneOrder,
  pruneGroups,
  type SplitGroup,
} from "@/lib/groups";
import ComposerToolbar, { AddContext } from "@/components/composer/ComposerToolbar";
import FloatingComposer from "@/components/chat/FloatingComposer";
import DictateControl from "@/components/composer/DictateControl";
import AppShell, { FloatingSidebar } from "@/components/layout/AppShell";
import AutomationsPage from "@/components/automations/AutomationsPage";
import { useLegacyFavorites } from "@/components/atoms/useAtomFavorites";
import { FAVORITES_FULL, favoritesFull, toggleFavorite } from "@/components/atoms/atomOrder";
import AtomPanel from "@/components/atoms/AtomPanel";
import AtomTools, { AtomToolButtons } from "@/components/atoms/AtomTools";
import { BoardChannel } from "@/components/board/BoardChannel";
import type { BoardLink } from "@/components/board/BoardPostRow";
import { BOARD_LABELS, BoardRouteIcon, BoardSidebar, CreateBoardChannelDialog, type BoardRoute } from "@/components/board/BoardSidebar";
import { BoardTools, BOARD_TOOL_ROW } from "@/components/board/BoardTools";
import { BoardOwnerContext } from "@/components/board/BoardOwner";
import { BoardView } from "@/components/board/BoardView";
import { BoardState } from "@/components/board/BoardState";
import { useBoardOverview } from "@/hooks/useBoard";
import { useOwnerProfile } from "@/hooks/useOwnerProfile";
import type { BoardChannel as BoardChannelData, BoardThread } from "@/lib/board/types";
import { acknowledgeFocus, parseReferenceHref, referencedThreadView, settingsFocusFor, type ParsedReference, type SettingsFocus } from "@/lib/board/context";
import type { Inventory as AutomationInventory, Prefill as AutomationPrefill } from "@/components/automations/types";
import { automationFromSession } from "@/lib/automateSession";

import { expandAtomTab, showAtomLink, showAtomTool, toggleAtomDetails as atomDetailsToggled, toggleAtomPane, toggleAtomTerminal, useAtomDocks, type AtomDock, type AtomRef } from "@/components/atoms/atomDock";
import AtomsPage, { AtomList, atomNeedsYou } from "@/components/atoms/AtomsPage";
import { activate as activateAtomsTab, ATOMS_INBOX, closeTab as closeAtomsTabIn, editAtomsTabs, giveBack, lendSelection, moveTab as moveAtomsTab, land as landAtomsLink, newTabDocument, newTabToAtom, openTab as openAtomsTabIn, readAtomsTabs, sessionDestination, viewKey as atomsViewKey, activeView as activeAtomsView, reorderRow, returnsToLoan, sessionTabsPlace, settle as settleAtoms, settleLoan, stepTab as stepAtomsTab, useAtomsTabs, viewOf, type AtomsClick, type AtomsDestination, type AtomsTab, type AtomsView, type SelectionLoan } from "@/lib/atomTabs";
import { installNewTabIntent, wantsNewTab } from "@/lib/newTabIntent";
import { atomPresence, rosterPresence, isAtomSession, type Atom, type AtomTask } from "@/components/atoms/types";
import { useAtoms } from "@/hooks/useAtoms";
import Rail, { RAIL_W, useSidebarPeek } from "@/components/layout/Rail";
import IssueTabs, { HeaderIconButton } from "@/components/layout/IssueTabs";
import IssuesSidebar from "@/components/IssuesSidebar";
import { applyIssueView, type SavedIssueView } from "@/lib/issueViews";
import { beginIssueConversation, cancelPendingIssueConversation, usePendingIssueConversation } from "@/lib/issueDraft";
import { setIssueTracker } from "@/lib/issueTracker";
import SpaceTabs from "@/components/layout/SpaceTabs";
import { useSpaceTabs } from "@/lib/spaceTabs";
import NavButtons from "@/components/layout/NavButtons";
import { CanvasLibrary, CanvasTabs } from "@/components/canvases/CanvasLibrary";
import {
  CanvasCommentTarget,
  CanvasComposerSlot,
  CanvasInspectorSlot,
  canvasDraftKey,
  focusCanvasComposer,
  replaceDeletedCanvasChat,
  useCanvasChat,
  type CanvasPick,
} from "@/lib/canvasChat";
import { CanvasComposer, NO_PLACE } from "@/components/canvases/CanvasComposer";
import { EmbeddedCanvas } from "@/lib/canvasWindow";
import { canvasPath, type CanvasFile } from "@/lib/canvasFile";
import { canvasKey, canvasRoot, useCanvasLibrary } from "@/hooks/useCanvasLibrary";
import AttachProjectDialog from "@/components/composer/AttachProjectDialog";
import WindowToolbar from "@/components/layout/WindowToolbar";
import { placeKey, step as stepHistory, visit as visitPlace, type NavHistory, type PagePlace, type Place } from "@/lib/navHistory";
import { addListTab, closeIssueTab, editIssueTabs, newListTabId, openIssueTab, updateListTab, useIssueTabs } from "@/lib/issueTabs";
import { CaretMaximizeDiagonalOutline12 } from "@/components/icons/nucleo";
import { fastNotice, offersFast } from "@/lib/fastMode";
import { contextUsageOf } from "@/lib/contextUsage";
import { lockedMidTurn } from "@/lib/liveControls";
import { nextEffort } from "@/components/composer/ModelSelector";
import { nextHarness } from "@/lib/model";
import { cycledModels } from "@/lib/starredModels";
import ViewTabs, { closeActiveTab, dropNewTab, isNewTabView, settleNewTab, type RowSiblings, type SiblingTab, type ViewTab } from "@/components/layout/ViewTabs";
import DocTabBodies from "@/components/layout/DocTabBodies";
import { isDocView } from "@/lib/docTabs";
import { newDocTab } from "@/lib/newDoc";
import NewTab, { type NewTabAction } from "@/components/layout/NewTab";
import { PlusOutline18 } from "@/components/icons/nucleo/PlusOutline18";
import { ChatBubbleOvalLeftIcon } from "@heroicons/react/16/solid";
import Orb from "@/components/Orb";
import AtomAvatar from "@/components/atoms/AtomAvatar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { attachmentKey, clearAttachments, pickAttachments, restoreAttachments } from "@/hooks/useAttachments";
import { addAnnotations, restoreAnnotations, type PendingAnnotation } from "@/hooks/useAnnotations";
import { useCodeTheme } from "@/hooks/useCodeTheme";
import { openIsFor, refreshActiveDoc, saveActiveDoc, useDocs } from "@/hooks/useDocs";
import { closeFile, linkCanvas, openInFiles, useOpenFiles } from "@/hooks/useOpenFiles";
import { useFullscreen } from "@/hooks/useFullscreen";
import { useGlass } from "@/hooks/useGlass";
import { warmHighlighter } from "@/hooks/useHighlighter";
import {
  hotkeysSuspended,
  setHotkeysSuspended,
  useDigitHotkey,
  useHotkey,
} from "@/hooks/useHotkey";
import { stepZoom } from "@/lib/zoom";
import { cycleTheme, toggleMode } from "@/hooks/useTheme";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import {
  digitSlot,
  heldMods,
  jumpBadges,
  modsFor,
  registryHolder,
  sameMods,
  showJumpBadges,
} from "@/lib/digitChords";
import { dismissNotice, getNotices, pushNotice } from "@/hooks/useNotices";
import { useCloudNotifications } from "@/hooks/useCloudNotifications";
import { checkChangelog, markChangelogSeen, type Release } from "@/lib/changelog";
import WhatsNewCard from "@/components/WhatsNewCard";
import { useFeatureFlags } from "@/hooks/useFeatureFlags";
import { useIntegrations } from "@/hooks/useIntegrations";
import { useSessionIssues } from "@/hooks/useIssues";
import { useSessions } from "@/hooks/useSessions";
import { useAgentAvailability, useMissingAgent } from "@/hooks/useAgentAvailability";
import AgentMissingNotice from "@/components/composer/AgentMissingNotice";
import ServerOfflineNotice from "@/components/composer/ServerOfflineNotice";
import TranscriptSkeleton from "@/components/chat/TranscriptSkeleton";
import { serverName, useLocalServer, useServers } from "@/lib/servers";
import AgentUpdateLine from "@/components/composer/AgentUpdateLine";
import { useAgentUpdates } from "@/hooks/useAgentUpdates";
import LoginExpiredNotice from "@/components/composer/LoginExpiredNotice";
import AutoContinueNotice from "@/components/composer/AutoContinueNotice";
import RecoveryNotice from "@/components/composer/RecoveryNotice";
import type { AgentEvent, Attachment, ChangeSet, Harness, IssueQuery, IssueRef, PromptDelivery, SessionIndexItem, SessionSnapshot, WorktreeDisposition } from "@/types/events";
import { useSlashCommands } from "@/hooks/useSlashCommands";
import { useMcpMentions } from "@/hooks/useMcpMentions";
import { useRecorder } from "@/hooks/useTranscription";
import { updateFailure, useUpdater } from "@/hooks/useUpdater";
import UpdateRailButton from "@/components/UpdateRailButton";
import { readAtomReply, setAtomReply } from "@/hooks/useAtomReply";
import { formatAtomReply } from "@/lib/atomReply";
import { appendToDraft, onDraftWrite, readDraft, useHasDraft, writeDraft } from "@/hooks/useDraft";
import { draftKey, useDrafts } from "@/hooks/useDrafts";
import { issueTag, openIssue, rememberIssueTitle, setIssueOpener } from "@/lib/issue";
import { loadOlder } from "@/lib/olderPages";
import { authFailedTurn } from "@/lib/auth";
import { getSession, similar, useSessionDerived } from "@/lib/sessionStore";
import { focusComposer, focusComposerEnd, focusComposerOnMount, revealFloatingComposer } from "@/lib/composerFocus";
import { changeRange, lastToolResult } from "@/lib/changes";
import { usePlan } from "@/lib/plan";
import { sessionBranch } from "@/lib/pr";
import { crewAnchor, crewRows, crewSeen, inSidebar, withHiddenAsks } from "@/lib/crew";
import { atomAskSessions, atomChildAsks, sameChildAsks, uncoveredAsks, type ChildAsk } from "@/lib/atomAsks";
import { usePendingSecretSessions } from "@/lib/secrets";
import { panelMove } from "@/lib/sidebarAuto";
import { playCelebration, playNotification } from "@/lib/sound";
import {
  activeSpace,
  allowedInSpace,
  inSpace,
  projectMove,
  moveSpace,
  sessionInSpace,
  spaceNames,
  SPACE_KEY,
  SPACE_LIST_KEY,
} from "@/lib/space";
import { PROFILE_APPEARANCE_KEY, moveProfileAppearance, type ProfileAppearance, type ProfileAppearances } from "@/lib/profileAppearance";
import { worktreeNoticeDetail } from "@/lib/worktree";
import { useEnabledAgents } from "@/hooks/useEnabledAgents";
import { useHandoffConfig } from "@/hooks/useHandoffConfig";
import { buildTranscript, sessionMedia } from "@/lib/transcript";
import { cn } from "@/lib/utils";
import { draftRuns, sessionUnits } from "@/lib/sessionGroups";
import NewAtomDialog from "@/components/atoms/NewAtomDialog";
import { matchesThread, useThreadView } from "@/hooks/useThreadView";
import { groupFor, preferredPath } from "@/lib/projectMachines";
import { newTaskProject } from "@/lib/newTaskProject";
import { projectNameOf } from "@/lib/projectFolders";

/// Commits only with its Suspense siblings, so its layout effect says the lazy
/// settings page is drawn, before paint.
const latestChangeRange = (events: AgentEvent[], session: SessionSnapshot | null) => changeRange(events, session?.tailBaseline, "latest");
const sessionChangeRange = (events: AgentEvent[], session: SessionSnapshot | null) => changeRange(events, session?.tailBaseline);

function SettingsReady({ onReady }: { onReady: (ready: boolean) => void }) {
  useLayoutEffect(() => onReady(true), [onReady]);
  return null;
}

const SessionCanvasEditor = lazy(() => import("@/components/canvases/sdk/CanvasEditor").then(m => ({ default: m.CanvasEditor })));
/// One empty set, so clearing the rail's open rows twice is one state change.
const NO_ROWS: ReadonlySet<string> = new Set();

function App() {
  const demoUI = useWorkspacePreview();
  const [designOpen, setDesignOpen] = useState(false);
  const {
    selectedSessionId,
    selectedSession,
    newTaskId,
    sessions,
    sessionIndexItems,
    statusBySession,
    askingSessions,
    asksBySession,
    archivedShown,
    archivedRequested,
    setShowArchived,
    models,
    refreshModels,
    reloadModels,
    seedFxModels,
    loadingModels,
    harness,
    setHarness,
    switchAgent,
    switchingAgents,
    modelId,
    effort,
    fast,
    setFast,
    fastNote,
    permissionMode,
    projects,
    machineProjects,
    continueSession, moving, mergeProjects,
    cloud,
    projectPath,
    branches,
    branch,
    worktreeBase,
    existingWorktree,
    selectExistingWorktree,
    setWorktreeBase,
    useWorktree,
    busy,
    backgroundTasks,
    liveTaskIds,
    contextUsage,
    error,
    setError,
    handleModelChange,
    loadModelsFor,
    setPermissionMode,
    handleAttachProject,
    handleSelectProject,
    handleRemoveProject,
    updateProject,
    setProjectAppearance,
    setProjectPinned,
    setProjectSpace,
    moveProject,
    retagSpace,
    canAnnounce,
    handleSelectBranch,
    refreshBranches,
    pendingBranch,
    setPendingBranch,
    runCheckout,
    setUseWorktree,
    handleSendMsg,
    sendCanvasMessage,
    canvasModelFor,
    handleInterrupt,
    handleStopTask,
    queuedMessages,
    handleCancelQueued,
    handleSteerQueued,
    handleRespondPermission,
    handleAnswerQuestions,
    handleSelectSessionIndexItem,
    navGen,
    handleNewSession: resetSession,
    restoreDraftControls,
    markSessionRead,
    markSessionUnread,
    setSessionFlags,
    forkSession,
    unlinkIssue,
    detachSession,
    deleteSession,
    removeWorktree,
    ensureLoaded,
    setNeighbours,
    dropNeighbours,
    setOnScreen,
    setCrewSeen,
    setQuietSessions,
    paneState,
    indexSide,
    activeServer,
  } = useSessions();

  // Tasks saved to start later. One is open while the new-task composer shows
  // it: its text sits under `draftKey(id)` rather than the new-task key, and
  // edits to the text and the picks save back as they happen.
  const {
    drafts,
    save: saveDraft,
    update: updateDraft,
    remove: removeDraft,
    get: getDraft,
    discardIfEmpty,
  } = useDrafts((e) => setError(String(e)));
  const [openDraftId, setOpenDraftId] = useState<string | null>(null);
  // The sidebar's third view beside active and settled, in memory only.
  const [draftsShown, setDraftsShown] = useState(false);
  // Read from the text listener, which registers once, and written ahead of
  // state on send — see `sendFromComposer`.
  const openDraftRef = useRef(openDraftId);
  openDraftRef.current = openDraftId;
  useEffect(() => {
    if (selectedSessionId) setOpenDraftId(null);
  }, [selectedSessionId]);
  // `carbon draft rm` or `start` can take the open draft away; leave it then.
  useEffect(() => {
    if (openDraftId && !drafts.some((d) => d.id === openDraftId)) setOpenDraftId(null);
  }, [drafts, openDraftId]);
  const composerKey = selectedSessionId ?? (openDraftId ? draftKey(openDraftId) : null);

  const { w: cloudTeam, overview: cloudOverview } = useCloudAccount("tasks");
  const [cloudTaskId, selectCloudTask] = useState("");
  const taskAccess = cloudTeam && hasTaskAccess(cloudTeam, cloudOverview);
  const cloudTask = !selectedSessionId && taskAccess && cloudTeam.machines.find(m => m.id === cloudTaskId && isCloudConversation(m, cloudOverview, cloudTeam));
  useEffect(() => {
    if (selectedSessionId || openDraftId || !taskAccess || !cloudTeam.machines.some(m => m.id === cloudTaskId)) selectCloudTask("");
  }, [selectedSessionId, openDraftId, cloudTeam, cloudTaskId, taskAccess]);
  const task = useComposerTask({
    harness, onStarted: openCloudTask.emit,
    projects: machineProjects, path: projectPath, branches, draft: openDraftId ? getDraft(openDraftId) : undefined,
    update: updateDraft, local: activeServer === LOCAL && !cloud.state, error: setError,
  });
  const managedTask = !selectedSessionId && task.destination.active;
  function finishTask(message: string) {
    if (task.options.pinned) void setSessionFlags(newTaskId, { pinned: true });
    void task.sentLocal(newTaskId, message);
  }

  useEffect(
    () =>
      onDraftWrite(() => {
        const id = openDraftRef.current;
        if (id) updateDraft(id, { prompt: readDraft(draftKey(id)) });
      }),
    [updateDraft],
  );
  useEffect(() => {
    if (!openDraftId || !projectPath) return;
    updateDraft(openDraftId, {
      harness,
      model: modelId,
      effort,
      permissionMode,
      fast,
      useWorktree,
      existingWorktree: existingWorktree ?? undefined,
      base: useWorktree ? worktreeBase ?? undefined : undefined,
      projectPath,
    });
  }, [openDraftId, harness, modelId, effort, permissionMode, fast, useWorktree, worktreeBase, existingWorktree, projectPath, updateDraft]);

  // A draft emptied and then left says nothing, so it goes rather than sitting
  // in the list as an empty row. Every way out lands here, since each one
  // moves `openDraftId`.
  const leftDraft = useRef(openDraftId);
  useEffect(() => {
    const left = leftDraft.current;
    leftDraft.current = openDraftId;
    if (left && left !== openDraftId) discardIfEmpty(left);
  }, [openDraftId, discardIfEmpty]);

  /// The composer's send. On an open draft the draft is closed *before* the
  /// send, since the composer clears its text straight after handing it over
  /// and that clear would otherwise be saved as the draft's prompt. It goes
  /// once a session exists, and comes back open if none was made.
  const sendFromComposer = async (message: string, attachments: Attachment[], annotations: PendingAnnotation[] = [], delivery?: PromptDelivery) => {
    const id = openDraftRef.current;
    if (!id || selectedSessionId) {
      const trayKey = attachmentKey(selectedSessionId, composerProject);
      const quote = readAtomReply(selectedSessionId);
      const inAtom = !!selectedSessionId && isAtomSession({ projectPath: composerCwd ?? "" }, atomRoot);
      const prompt = quote || inAtom ? formatAtomReply(quote, message) : message;
      const sending = handleSendMsg(prompt, attachments, worktreeBase, undefined, annotations, undefined, delivery);
      const nav = navGen.current;
      // The composer cleared both on handing them over, and a failed upload
      // is no reason to type the message or pick the files again.
      const sent = await sending;
      if (sent && !selectedSessionId) finishTask(message);
      if (!sent && nav === navGen.current) {
        if (!readDraft(selectedSessionId) && !readAtomReply(selectedSessionId)) {
          writeDraft(selectedSessionId, message);
          if (selectedSessionId && quote) setAtomReply(selectedSessionId, quote);
        }
        restoreAttachments(trayKey, attachments);
        restoreAnnotations(trayKey, annotations);
      }
      return;
    }
    const prompt = getDraft(id)?.prompt ?? message;
    openDraftRef.current = null;
    // A send is not leaving: an attachment-only prompt has no text, and the
    // empty-draft sweep would delete a draft whose send may yet fail.
    leftDraft.current = null;
    setOpenDraftId(null);
    const sending = handleSendMsg(message, attachments, worktreeBase, undefined, annotations);
    // Taken after the send's own bump, so only a move the reader makes while
    // it is out counts as leaving.
    const nav = navGen.current;
    if (await sending) {
      finishTask(message);
      removeDraft(id);
      writeDraft(draftKey(id), "");
    } else if (nav === navGen.current) {
      // The composer cleared both on handing them over.
      writeDraft(draftKey(id), prompt);
      restoreAttachments(draftKey(id), attachments);
      restoreAnnotations(draftKey(id), annotations);
      setOpenDraftId(id);
    }
  };

  // ⌘S inside a draft has nothing to do, so the "Changes auto-saved" hint
  // lights up for a moment to say why.
  const [draftNudge, setDraftNudge] = useState(false);
  const nudgeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  /// ⌘S on any composer: its text and picks become a draft in the sidebar, and
  /// the composer empties for the next task. From a session the draft is a new
  /// task on that session's settings — the picks already mirror it — started
  /// from the default branch like any other, never from the session's work.
  const saveAsDraft = async () => {
    if (openDraftId) {
      setDraftNudge(true);
      clearTimeout(nudgeTimer.current);
      nudgeTimer.current = setTimeout(() => setDraftNudge(false), 2500);
      return;
    }
    const key = selectedSessionId;
    const source = key ? sessionIndexItems.find((i) => i.sessionId === key) : null;
    if (key && !source) return;
    const prompt = readDraft(key);
    const draftProject = source ? source.projectPath : projectPath;
    if (!draftProject || !prompt.trim()) return;
    const id = crypto.randomUUID();
    const saved = await saveDraft({
      id,
      prompt,
      projectPath: draftProject,
      taskOptions: source ? undefined : task.options,
      harness,
      model: modelId,
      effort,
      permissionMode,
      fast,
      existingWorktree: source ? undefined : existingWorktree ?? undefined,
      base: source || !useWorktree ? undefined : worktreeBase ?? undefined,
      useWorktree: source ? !!source.worktreeName || source.worktreeRemoved : useWorktree,
      created: new Date().toISOString(),
    });
    if (!saved) return;
    if (!source) task.reset();
    // Only what was saved leaves: text typed while the write was out stays.
    const now = readDraft(key);
    writeDraft(key, now.startsWith(prompt) ? now.slice(prompt.length) : now);
    pushNotice({ sessionId: id, kind: "draft-saved", label: "Saved as draft" });
    playNotification();
  };
  const draftChord = useChord("composer.draft");

  // Whether the agent the composer is pointed at can actually be run. Null
  // while the first read is out and null when it is installed — both mean
  // there is nothing to say, so the composer sends as it always did.
  const missingAgent = useMissingAgent(harness, activeServer);
  // The open session's server, while it cannot be reached. Shown in place of
  // the error a read or send would raise, and cleared by the reconnect itself.
  const currentServer = useServers().find((server) => server.id === activeServer);
  const offlineServer = selectedSessionId && currentServer?.status !== "connected" ? currentServer : undefined;
  // Held on a new task for every agent, so the session starts on the new
  // version. A live session only for pi and fx, whose update overwrites files
  // its child reads; the other three install beside the running binary.
  // Keyed on the running update alone, never on the update list, which a
  // check landing mid-update may already have cleared.
  const agentUpdates = useAgentUpdates();
  const agentLabel = useAgentAvailability(activeServer)?.find((a) => a.harness === harness)?.label ?? harness;
  const switchingTo = selectedSessionId ? switchingAgents[selectedSessionId] : undefined;
  const move = useConversationMove({
    source: selectedSession, harness, projects: machineProjects, busy: busy || queuedMessages.length > 0 || !!switchingTo,
    moving, continueSession, mergeProjects, settings: () => openSettings("servers"),
  });
  const sendHeld = switchingTo ? "Switching agent…" : move.progress ?? (!selectedSessionId && task.held ? task.held : managedTask ? null :
    !selectedSessionId && cloud.state && !cloud.state.ready
      ? cloud.state.error ? "Retry Cloud setup or switch to this computer" : "You can send once setup finishes"
      : agentUpdates.running === harness &&
        activeServer === LOCAL &&
        (!selectedSessionId || harness === "pi" || harness === "fx")
        ? `Updating ${agentLabel}. Send once it finishes.`
        : null);
  // A new CLI version can ship new models, and every list but Claude's table is
  // cached for the life of the process.
  const updatedHarness = agentUpdates.done;
  useEffect(() => {
    if (updatedHarness) refreshModels();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fires on a landed update alone
  }, [updatedHarness]);

  // The turn that died for want of a login, and whether the reader has already
  // been handed the cure for that one. Held by event id rather than by session:
  // a second failure mints a new id, so the notice comes back on its own
  // without anything having to clear a flag.
  const authTurn = useSessionDerived(selectedSession?.sessionId, authFailedTurn);
  const [loginHandled, setLoginHandled] = useState<string | null>(null);
  // `useAgentAvailability` rather than `useMissingAgent`: that one answers only
  // for a CLI that is absent, and this agent's CLI ran well enough to report
  // being logged out.
  const agents = useAgentAvailability(activeServer);
  const loggedOutAgent =
    authTurn && authTurn !== loginHandled
      ? (agents?.find((agent) => agent.harness === harness) ?? null)
      : null;

  const [collapsed, setCollapsed] = useLocalStorage("ade.sidebarCollapsed", false);
  // The Browser view takes the right pane with it and gives it back on the way
  // out, since a page is somebody else's content and wants the width. The
  // sidebar is never taken: pages are tabs of the titlebar now, flipped as
  // often as any other, and a sidebar that came and went with them jumped.
  const [autoHidePanel, setAutoHidePanel] = useLocalStorage("ade.autoHidePanelInBrowser", true);
  // Owned here for the same reason: `RightPanel`, the shell and the settings
  // row all read it.
  const [panelSide, setPanelSide] = useLocalStorage<PanelSide>("ade.panelSide", "right");
  // The sidebar's scope: a space is a tag on a project, so
  // this narrows the project list itself and everything reading it follows.
  // Stored under the key `announce` reads, since notifications answer to the
  // same scope and there is only one right answer to which space is up.
  const [storedSpace, setStoredSpace] = useLocalStorage<string | null>(SPACE_KEY, null);
  // Spaces the reader has made but not yet filled. Membership is the tag on the
  // project, so this list only has to carry the ones no project names yet —
  // `spaceNames` reads the two as one set.
  const [declaredSpaces, setDeclaredSpaces] = useLocalStorage<string[]>(
    SPACE_LIST_KEY,
    [],
  );
  const [profileAppearances, setProfileAppearances] = useLocalStorage<ProfileAppearances>(PROFILE_APPEARANCE_KEY, {});
  const setProfileAppearance = (name: string, appearance: ProfileAppearance) =>
    setProfileAppearances((prev) => ({ ...prev, [name]: appearance }));
  const spaces = useMemo(
    () => spaceNames(projects, declaredSpaces),
    [projects, declaredSpaces],
  );
  // Derived rather than corrected in place: a space that was removed takes its
  // stored name with it, and rewriting that from a render would be a write
  // nobody asked for.
  const space = activeSpace(projects, storedSpace, declaredSpaces);
  const sidebarProjects = useMemo(() => inSpace(machineProjects, space), [machineProjects, space]);
  const spaceProjects = useMemo(() => inSpace(projects, space), [projects, space]);
  const {
    channel: updateChannel,
    setBetaUpdates,
    status: updateStatus,
    manual: updateManual,
    install: installAppUpdate,
    checkNow: checkForUpdates,
  } = useUpdater();
  const { request: installUpdate, dialog: serverUpdateDialog } = useInstallWithServers(installAppUpdate, updateChannel);

  // Every session the app has started this run, not the open one: the install
  // relaunches the app, so any live child is one this would kill mid-turn. A
  // session from a previous run cannot still be running — no child survives a
  // restart — so the live map answers this on its own.
  //
  // The turn alone, never outstanding background tasks: a `local_bash` task
  // never ends, so a session running a dev server blocked the update for the
  // rest of its life with nothing saying why. Same reading Stop and fork take.
  const anyRunning = Object.values(statusBySession).some((s) => s === "in_progress");

  const [selectedSubagentId, setSelectedSubagentId] = useState<string | null>(null);

  // Per session and not persisted: which view you were last on is working
  // context for one session rather than a standing preference, and reopening
  // the app onto a repo view for every session would be wrong more often than
  // right.
  const [docks, setDocks] = useState<Record<string, SessionDock>>({});
  const dock = (selectedSessionId && docks[selectedSessionId]) || EMPTY_DOCK;
  const changeDock = useCallback((update: (d: SessionDock) => SessionDock, id = selectedSessionId) => {
    if (id) setDocks((all) => ({ ...all, [id]: update(all[id] ?? EMPTY_DOCK) }));
  }, [selectedSessionId]);
  const [viewTabs, setViewTabs] = useState<Record<string, ViewTab>>({});
  // Whether the issues page is what the main column is showing. Not a session
  // and not a per-session tab, so it is neither in `viewTabs` nor in the
  // selection: it is a place the reader goes and comes back from, and the
  // session they were in is still there when they do.
  const Automations = demoUI?.Automations ?? AutomationsPage;
  const [fullPage, setFullPage] = useState<"automations" | "atoms" | null>(demoUI?.startOnAutomations ? "automations" : null);
  const setAutomationPlace = (on: boolean) => setFullPage(on ? "automations" : null);
  const automationsOpen = !designOpen && fullPage === "automations";
  const automationSidebar = automationsOpen;
  const atomsOpen = !designOpen && fullPage === "atoms";
  // The Atoms page's tabs, each a trail of what it showed (atomTabs.ts). The
  // lit tab's view is what the page shows: the Board on a view or channel —
  // its Inbox at rest — an Atom's chat, or a task.
  const atomsTabs = useAtomsTabs();
  const litAtomsTab = atomsTabs.tabs.find((t) => t.id === atomsTabs.active) ?? atomsTabs.tabs[0];
  const atomsView = viewOf(litAtomsTab);
  const boardRoute = atomsView.kind === "board" ? atomsView.route : undefined;
  const lastBoardTab = useRef<string>(null);
  useLayoutEffect(() => {
    if (boardRoute) lastBoardTab.current = litAtomsTab.id;
  }, [boardRoute, litAtomsTab.id]);
  const [boardToolView, setBoardToolView] = useState<ViewTab | null>(null);
  const [boardTerminalRequest, setBoardTerminalRequest] = useState<string>();
  const [creatingBoardChannel, setCreatingBoardChannel] = useState(false);
  const [createdBoardChannel, setCreatedBoardChannel] = useState<BoardChannelData>();
  const boardOverview = useBoardOverview();
  const localBoardServer = useLocalServer();
  const boardOffline = localBoardServer?.status === "disconnected"
    || /could not reach carbon-serve|connection to carbon-serve closed/.test(boardOverview.error ?? "");
  const boardShown = atomsOpen && (!!boardRoute || !!boardToolView);
  // The unified New tab, the lit tab's place until a card or a URL moves it on.
  const newTabShown = atomsOpen && atomsView.kind === "new" && !boardToolView;
  const refreshBoard = boardOverview.refresh;
  useEffect(() => {
    if (atomsOpen && !boardOffline) refreshBoard();
  }, [atomsOpen, boardOffline, refreshBoard]);
  useEffect(() => {
    if (!atomsOpen) return;
    const subscription = listen("live_state", ({ server }) => {
      if (server === LOCAL) refreshBoard();
    });
    return () => { void subscription.then((remove) => remove(), () => {}); };
  }, [atomsOpen, refreshBoard]);
  const clearBoardSelection = () => {
    // The Board's tools are one row for every tab, so a New tab left behind
    // would show in the next tab's row.
    if (isNewTabView(boardToolView)) dropNewTab(BOARD_TOOL_ROW, boardToolView);
    setBoardToolView(null);
    setBoardTerminalRequest(undefined);
  };
  /// The click being handled, as the Atoms tabs need it. Read before any
  /// `await`: past one the intent is gone and the lit tab may have changed.
  const atomsClick = (): AtomsClick => {
    const s = readAtomsTabs();
    return { newTab: wantsNewTab(), tab: s.active, at: atomsViewKey(activeAtomsView(s)) };
  };
  /// Follows a link clicked on the Atoms page (`land`): into the tab clicked
  /// in, a tab of its own behind it on ⌘-click and middle-click, or off the
  /// page when it leads elsewhere and the reader is still where they clicked.
  const landAtoms = (to: AtomsDestination, click: AtomsClick) => {
    const state = readAtomsTabs();
    const landing = landAtomsLink(state, to, click, atomsShown.current);
    if (landing.kind === "tabs") {
      if (!click.newTab && click.tab === state.active) clearBoardSelection();
      editAtomsTabs(() => landing.state);
    } else if (landing.kind === "away") {
      if (landing.to === "automations") openAutomations();
      else goToSession(() => void selectAndLeaveCrew(landing.sessionId));
    } else if (landing.kind === "refused") {
      pushNotice({ sessionId: "atoms-link", kind: "link-refused", label: "Can’t open in a new tab",
        detail: `This opens outside Atoms. Click it without ${IS_MAC ? "⌘" : "Ctrl"} to go there.` });
    }
  };
  const goAtoms = (view: AtomsView, click = atomsClick()) => landAtoms({ kind: "view", view }, click);
  const pickBoard = (route: BoardRoute) => {
    refreshBoard();
    goAtoms({ kind: "board", route });
  };
  // A task hands the column to the ordinary session view, so the task draws
  // exactly as it does in the Tasks view: transcript, composer and rail.
  const atomTaskId = !boardShown && atomsView.kind === "task" ? atomsView.sessionId : null;
  // The Atoms page showing an Atom's own chat, rather than one of its tasks.
  const atomChatOpen = atomsOpen && !atomTaskId;
  // A page that takes the whole column, with no session tools around it.
  const fullPageOpen = automationsOpen || atomChatOpen;
  const [codingIssuesOpen, setIssuesOpen] = useState(false);
  const [codingSpacesOpen, setSpacesOpen] = useState(false);
  const [designPlace, setDesignPlace] = useState<"home" | "spaces" | "issues">("home");
  const [canvasAttach, setCanvasAttach] = useState<{ onPicked?: (path: string) => void } | null>(null);
  const [canvasControlsOpen, setCanvasControlsOpen] = useLocalStorage("carbon.canvas.controlsOpen", true);
  const [canvasHomeVisit, setCanvasHomeVisit] = useState(0);
  const issuesOpen = designOpen ? designPlace === "issues" : codingIssuesOpen;
  const spacesOpen = designOpen ? designPlace === "spaces" : codingSpacesOpen;
  const canvasHome = designOpen && designPlace === "home";
  const { peek, hoverPeek, closePeek } = useSidebarPeek();
  const preview = collapsed ? peek : null;
  const [pagePickerOpen, setPagePickerOpen] = useState(false);
  const [pageRequest, setPageRequest] = useState<{ target: PageTarget; serial: number } | null>(null);
  const [videoRequest, setVideoRequest] = useState<{ target: VideoTarget; title: string; serial: number } | null>(null);

  /// The issues page's own refresh, so ⌘R can reach it. A ref rather than
  /// state: the page owns the read and hands its handle up, and re-rendering
  /// the whole app every time that handle is re-made would be a render per
  /// keystroke in the page's search box.
  const issuesRefreshRef = useRef<(() => void) | null>(null);

  /// The issue the pane is showing while the issues page has the column.
  ///
  /// Kept as a whole row rather than an identifier: the list already read every
  /// field a header draws, so the pane can be complete before its own detail
  /// read lands — the same bargain the session panel makes with a session's
  /// links. A *link* rather than an `Issue`, since a tag clicked in a prompt
  /// carries one of those and nothing more, and every field this holds for is
  /// on it.
  // The issues page's tabs. Each list tab keeps its own pane pick, so moving
  // between lists does not carry one list's open issue onto another.
  const issueTabs = useIssueTabs();
  const spaceTabs = useSpaceTabs();
  // The docked Spaces sidebar's width, which the tab strip lines up past.
  const [canvasSidebarWidth, setCanvasSidebarWidth] = useState(SIDEBAR_MIN);
  const [spacesDrawn, setSpacesDrawn] = useState(0);
  // Spaces closes its own tabs, since only it can flush an editor first.
  const spaceTabCloser = useRef<(id: string) => void>(() => {});
  const activeIssueTab = issueTabs.tabs.find((t) => t.id === issueTabs.active) ?? issueTabs.tabs[0];
  const pendingIssue = usePendingIssueConversation(newTaskId);
  const [appliedIssueQueries, setAppliedIssueQueries] = useState<Record<string, IssueQuery>>({});
  const [issueSearchRequest, setIssueSearchRequest] = useState<{ tabId: string; serial: number } | null>(null);
  const issueListContext = activeIssueTab.kind === "list" ? activeIssueTab : issueTabs.tabs.find((t) => t.kind === "list");
  const newIssue = () => {
    setDesignOpen(false);
    const query = issueListContext?.kind === "list" ? issueListContext.query : null;
    goToSession(handleNewSession);
    beginIssueConversation(newTaskId, { tracker: query?.tracker ?? (activeIssueTab.kind === "list" ? activeIssueTab.tracker : activeIssueTab.ref.tracker), destination: query?.teamId ?? "", projectId: query?.projectId ?? null });
    const prompt = "Help me create a new issue. Ask clarifying questions if needed, then prepare a title and description for me to review.";
    const draft = readDraft(null);
    if (!draft.startsWith(prompt)) writeDraft(null, `${prompt}\n\n${draft}`);
    focusComposer();
  };
  const applySavedIssueView = (view: SavedIssueView) => {
    setIssueTracker(view.query.tracker);
    editIssueTabs((state) => {
      const next = applyIssueView(state, view);
      const tab = next.tabs.find((t) => t.id === next.active);
      if (tab?.kind === "list" && tab.query) setAppliedIssueQueries((all) => ({ ...all, [tab.id]: tab.query! }));
      return next;
    });
  };
  const searchIssues = () => {
    const tabId = issueListContext?.id ?? newListTabId();
    if (issueListContext) editIssueTabs((s) => ({ ...s, active: tabId }));
    else editIssueTabs((s) => addListTab(s, tabId, activeIssueTab.kind === "issue" ? activeIssueTab.ref.tracker : "linear"));
    setIssueSearchRequest((prev) => ({ tabId, serial: (prev?.serial ?? 0) + 1 }));
  };
  const issueTabRefreshRef = useRef<(() => void) | null>(null);
  const [pickedByTab, setPickedByTab] = useState<Record<string, IssueRef | null>>({});
  const setPickedFor = (tabId: string, issue: IssueRef | null) =>
    setPickedByTab((prev) => ({ ...prev, [tabId]: issue }));
  const pickedIssue = activeIssueTab.kind === "list" ? (pickedByTab[activeIssueTab.id] ?? null) : null;

  const browserSessionId = selectedSessionId ?? newTaskId;
  const savedViewTab = viewTabs[browserSessionId] ?? "chat";
  // A new task has no session, so only what needs none: its browser, its New
  // tabs and the Pages they opened.
  const viewTab = selectedSessionId || savedViewTab === "browser" || isNewTabView(savedViewTab) || isDocView(savedViewTab) ? savedViewTab : "chat";

  /// The picked issue as the one-element list the panel reads.
  ///
  /// Memoized because it is an array: a fresh one each render would re-run the
  /// detail read on every keystroke in the page's search box.
  const pickedIssueRefs = useMemo(() => (pickedIssue ? [pickedIssue] : []), [pickedIssue]);

  const pickedIssueData = useSessionIssues(pickedIssueRefs, issuesOpen && !!pickedIssue);
  /// "Re-read what I am looking at": an issue tab, else the open pane, else
  /// the list.
  const refreshIssues = () => {
    if (activeIssueTab.kind === "issue") return issueTabRefreshRef.current?.();
    if (pickedIssue) return pickedIssueData.refresh();
    return issuesRefreshRef.current?.();
  };

  // Owned here rather than by any one surface: the settings row, the issues
  // page's own connect form and the composer's placeholder all read it, and a
  // hook per surface is a second answer to "are we connected" free to disagree
  // with the first.
  const { pagesEnabled } = useFeatureFlags();
  const integrations = useIntegrations(true);
  // Either one is enough to draw the page and open the picker: the two are
  // alternatives rather than halves of one connection, and a reader with only
  // `gh` signed in has issues to read.
  const issuesConnected = integrations.connected.linear || integrations.connected.github;

  // Not persisted: settings are opened to change something and closed again, so
  // reopening the app into them would be the app remembering the wrong half of
  // a session.
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Read by a link resolved after its click, when this render's values are old.
  const atomsShown = useRef(false);
  atomsShown.current = atomsOpen && !settingsOpen;
  const canvasLibrary = useCanvasLibrary(spaceProjects, canvasHome && !settingsOpen);
  const canvasEditorOpen = canvasHome && !settingsOpen && !!canvasLibrary.active;
  const canvasFile = canvasLibrary.active;
  const canvasDock = useCanvasChat(canvasFile ? canvasKey(canvasFile) : null);
  const canvasTab = canvasDock?.tabs.find(tab => tab.id === canvasDock.active);
  const canvasChatVisible = !!canvasDock?.open && !canvasDock.minimized && canvasEditorOpen;
  const canvasComposerKey = canvasEditorOpen && canvasFile && canvasDock ? canvasDraftKey(canvasFile, canvasDock) : null;
  const [canvasChatPicks, setCanvasChatPicks] = useState<Record<string, CanvasPick>>({});
  const atoms = useAtoms(atomsOpen, indexSide === false);
  // Atom chats and their tasks live on the active side, whichever side the sidebar shows.
  const atomItems = indexSide === false ? sessionIndexItems : atoms.active ?? NO_ITEMS;
  const workspaceItems = useMemo(() => indexSide === false ? sessionIndexItems : [...atomItems, ...sessionIndexItems],
    [atomItems, indexSide, sessionIndexItems]);
  const desktopUI = useDesktopWorkspace(atoms.inventory?.atoms, workspaceItems);
  const previewUI = demoUI ?? desktopUI;
  const atomSessionKey = (atoms.inventory?.atoms ?? []).map((a) => a.sessionId).join("\n");
  const atomSessionIds = useMemo(() => new Set(atomSessionKey.split("\n").filter(Boolean)), [atomSessionKey]);
  useEffect(() => {
    setQuietSessions(atomSessionKey.split("\n").filter(Boolean));
    // The setter writes a ref; the key is what changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atomSessionKey]);
  const shownAtom = atomsView.kind === "atom" ? atoms.inventory?.atoms.find((a) => a.id === atomsView.atomId) ?? null : null;
  // The composers' notices, read through the store so the session's events
  // re-render `App` only when one changes.
  const shownAtomFastNote = useSessionDerived(shownAtom?.sessionId, fastNotice);
  const shownAtomContext = useSessionDerived(shownAtom?.sessionId, contextUsageOf, similar);
  const canvasFastNote = useSessionDerived(canvasTab?.id, fastNotice);
  const canvasContext = useSessionDerived(canvasTab?.id, contextUsageOf, similar);
  const boardOwnRow = atomChatOpen && (boardShown || !shownAtom);
  useLegacyFavorites(atoms.inventory);
  // Each Atom's side pane is its own, like a session's, and opens until the
  // reader closes that Atom's.
  const atomDocks = useAtomDocks();
  const shownAtomDock = shownAtom ? atomDocks.dockFor(shownAtom) : null;
  const changeAtomDock = (update: (dock: AtomDock) => AtomDock) => shownAtom && atomDocks.change(shownAtom, update);
  const [atomMainHost, setAtomMainHost] = useState<HTMLDivElement | null>(null);
  const [atomViewsHost, setAtomViewsHost] = useState<HTMLDivElement | null>(null);
  const atomFullView = boardShown ? !!boardToolView : !!shownAtomDock && shownAtomDock.main !== "chat";
  const toggleAtomDetails = () => changeAtomDock(atomDetailsToggled);
  useHotkey("panel.toggle", () => changeAtomDock(toggleAtomPane), { enabled: atomsOpen && !boardShown && !settingsOpen && !!shownAtom, page: true });
  const [atomPicks, setAtomPicks] = useState<Record<string, CanvasPick>>({});
  // The composer on screen while the Atoms page is up; dictation and pastes aim here.
  const atomComposerKey = atomsOpen && !boardShown && !settingsOpen && shownAtom ? shownAtom.sessionId : null;
  const visibleAtom = useRef(atomComposerKey);
  // The open cards of the tasks the shown Atom started, drawn in its chat
  // (#273). A card is read out of the task's own log, so the tasks holding one
  // load with the Atom's chat below. Held while the same cards are open, or
  // the memoized chat would re-render on every event from every session.
  const askOwner = atomComposerKey ?? (selectedSessionId && desktopUI.isAtom(selectedSessionId) ? selectedSessionId : null);
  const atomAskKey = askOwner ? atomAskSessions(askOwner, atomItems, asksBySession).join("\n") : "";
  const freshChildAsks = useMemo(
    () => askOwner
      ? atomChildAsks(askOwner, atomItems, asksBySession, (id) => getSession(id)?.events)
      : [],
    [askOwner, atomItems, asksBySession, sessions],
  );
  const childAsksRef = useRef<ChildAsk[]>([]);
  if (!sameChildAsks(childAsksRef.current, freshChildAsks)) childAsksRef.current = freshChildAsks;
  const atomChildCards = childAsksRef.current;
  const pendingSecrets = usePendingSecretSessions();
  const atomUncovered = useMemo(
    () => atomComposerKey ? uncoveredAsks(atomItems, asksBySession, pendingSecrets, atomChildCards) : undefined,
    [atomComposerKey, atomItems, asksBySession, pendingSecrets, atomChildCards],
  );
  visibleAtom.current = atomComposerKey;
  // An Atom's agent and server are its own, never the Tasks view's, so its picker reads its own list.
  const atomHarness = atomComposerKey
    ? (atomItems.find((i) => i.sessionId === atomComposerKey)?.harness ?? shownAtom?.harness ?? null)
    : null;
  useEffect(() => {
    if (atomHarness) void loadModelsFor(LOCAL, atomHarness);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atomHarness]);
  const toggleCanvasControls = () => setCanvasControlsOpen(open => !open);
  useHotkey("panel.toggle", toggleCanvasControls, { enabled: canvasEditorOpen, page: true });
  const openCanvasHome = () => {
    setDesignPlace("home");
    setCanvasHomeVisit((n) => n + 1);
    canvasLibrary.setLocation(canvasRoot);
    canvasLibrary.select(null);
    setSettingsOpen(false);
    closePeek();
  };
  // The shell hides only once the lazy page has committed (`SettingsReady`
  // shares its Suspense boundary), or a first open drew a frame of bare window.
  // Mounted closed on idle, it is already resolved when wanted, so the open is
  // instant rather than a beat late; closed it draws nothing.
  const [settingsReady, setSettingsReady] = useState(false);
  const [settingsWarm, setSettingsWarm] = useState(false);
  useEffect(() => {
    const warm = () => {
      setSettingsWarm(true);
      for (const page of [SpacesView, IssuesView, ChangesView, FilesView]) void page.preload();
    };
    if ("requestIdleCallback" in window) {
      const id = window.requestIdleCallback(warm);
      return () => window.cancelIdleCallback(id);
    }
    const id = setTimeout(warm, 2000);
    return () => clearTimeout(id);
  }, []);
  // The visible section also belongs to history. Closing resets the next
  // open to Personalization; Back and Forward restore their own section instead.
  const [settingsTab, setSettingsTab] = useState<SettingsTab | "profile">("appearance");
  const [userProfile, saveProfile] = useOwnerProfile();
  const profileOpen = settingsOpen && settingsTab === "profile";
  // The pane acknowledges a Board chip's request once its entry is shown.
  const [settingsFocus, setSettingsFocus] = useState<SettingsFocus | null>(null);
  const settingsFocused = useCallback((n: number) => setSettingsFocus((current) => acknowledgeFocus(current, n)), []);
  const openSettings = (tab: SettingsTab | "profile" = settingsTab === "profile" ? "appearance" : settingsTab) => {
    closePeek();
    setSettingsTab(tab);
    setSettingsOpen(true);
  };
  const [projectSetup, setProjectSetup] = useState<{ workspace: string; project: ProjectSetup }>();
  useEffect(() => openCloudSettings.subscribe(target => {
    if (typeof target === "string") return openSettings(target);
    if (!cloudTeam?.plan) return;
    setProjectSetup({ workspace: cloudTeam.id, project: target });
    openSettings("workspaceProjects");
  }), [openSettings, cloudTeam]);
  useEffect(() => {
    if (!settingsOpen || settingsTab !== "workspaceProjects" || projectSetup?.workspace !== cloudTeam?.id) setProjectSetup(undefined);
  }, [settingsOpen, settingsTab, cloudTeam?.id, projectSetup]);
  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    setSettingsTab("appearance");
  }, []);
  useEffect(() => {
    if (!settingsOpen || profileOpen) setSettingsFocus(null);
  }, [settingsOpen, profileOpen]);
  const openChangelog = useCallback(() => {
    setSettingsTab("changelog");
    setSettingsOpen(true);
  }, []);
  const [whatsNew, setWhatsNew] = useState<{ release: Release; seen: string } | null>(null);
  useEffect(() => {
    let current = true;
    checkChangelog(updateChannel).then((card) => {
      if (current) setWhatsNew(card);
    }, () => {});
    return () => { current = false; };
  }, [updateChannel]);
  const closeWhatsNew = (view: boolean) => {
    if (whatsNew) markChangelogSeen(whatsNew.seen);
    setWhatsNew(null);
    if (view) openChangelog();
  };
  // Layout, not ordinary: the switch must be down before the page paints, or a
  // keystroke in that frame reaches a shell nobody can see.
  useLayoutEffect(() => setHotkeysSuspended(settingsOpen || spacesOpen || canvasHome || fullPageOpen), [settingsOpen, spacesOpen, canvasHome, fullPageOpen]);

  // Dictation writes into the composer's draft through the module-level store,
  // not through a prop: the controls reach `ChatInput` as an opaque node, so
  // they cannot hand it the text. Same bargain `useAttachments` makes.
  //
  // A press with no model downloaded opens settings on Transcription rather
  // than pulling hundreds of megabytes nobody asked for.
  const recorder = useRecorder({
    // Pinned when recording starts, so a dictation survives switching sessions
    // and still lands where it was spoken. Drafts are per session, so it is
    // waiting there on the way back.
    // The canvas composer is the one on screen while a canvas is open.
    target: canvasComposerKey ?? atomComposerKey ?? composerKey,
    onText: (text, session) => {
      appendToDraft(session, text);
      if (canvasComposerKey) {
        if (session === canvasComposerKey) focusCanvasComposer();
        return;
      }
      if (atomComposerKey) return;
      // Straight back to typing: the words landed in a draft the reader is
      // most likely about to add to or send. Only where they are still looking
      // at the session they spoke into — a dictation outlives the screen it
      // began on, and focusing a composer holding somebody else's draft is
      // worse than not focusing at all.
      if (session === composerKey) focusComposer();
    },
    onNeedsModel: () => {
      setSettingsTab("transcription");
      setSettingsOpen(true);
    },
    // Drawn in the composer's own error slot, which is where every other thing
    // that went wrong with a message already reports.
    onMessage: setError,
  });

  // ⌘ only. `platformOnly` is what keeps this off ⌃D, which macOS already
  // assigns to delete-forward in every text field — including the composer this
  // shortcut is for. Enabled always: pressed with nothing downloaded it opens
  // settings, which is the answer the reader needs rather than a dead key.
  // Recording and transcription stay on the desktop even when the conversation runs remotely.
  const dictationServer = canvasFile && canvasComposerKey ? serverOfPath(canvasFile.project) : activeServer;
  const conversationDictation = activeServer === LOCAL || (!!selectedSessionId && "__TAURI_INTERNALS__" in window);
  useHotkey("dictate", () => void recorder.toggle(), {
    platformOnly: true, enabled: canvasComposerKey ? dictationServer === LOCAL : conversationDictation, page: !!canvasComposerKey,
  });

  const [worktreePrompt, setWorktreePrompt] = useState<WorktreePrompt | null>(null);

  // Reads what the removal would cost *before* deciding whether to ask, so a
  // worktree that isn't there any more — deleted by hand, or by a `claude` run
  // that had an exit prompt of its own — is tidied up without a question.
  // Asking about a directory the reader can no longer see is a question with
  // one answer.
  //
  // `ask` is the whole difference between the two routes in. Settling raises a
  // notice that expires into "keep it", because the reader was doing something
  // else and this is an offer. The settled bar's own button raises the dialog,
  // because there the reader asked for the deletion and is owed a confirm
  // naming what it costs.
  const askAboutWorktree = async (
    sessionId: string,
    worktreeName: string,
    title: string,
    ask: "notice" | "dialog",
  ) => {
    let disposition: WorktreeDisposition;
    try {
      disposition = await invoke<WorktreeDisposition>("worktree_disposition", { sessionId });
    } catch {
      // An offer, not a step: a session whose state can't be read keeps its
      // worktree and says nothing. The button on the settled bar is still
      // there to try again.
      return;
    }

    if (!disposition.exists) {
      // Skipping the question is right either way — there is nothing left to
      // weigh — but *who asked* still decides whether a failure is reported.
      // The dialog route is a button the reader pressed and watched close, so
      // a relocation that then fails has to say so, or that press is the click
      // with nothing to show for it this whole change is about. Settling asked
      // for nothing and hears nothing.
      removeWorktree(sessionId, ask === "dialog" ? "asked" : "tidy");
      return;
    }

    if (ask === "dialog") {
      setWorktreePrompt({ sessionId, worktreeName, disposition });
      return;
    }

    // The disposition read above is an `await`, so this card can arrive in a
    // space the reader has moved to since settling the session — and it names
    // the session's own title. The dialog route above is deliberately not
    // guarded: the reader pressed a button and is owed its answer.
    if (!canAnnounce(sessionId) || disposition.lockedBy) return;

    pushNotice({
      sessionId,
      kind: "worktree",
      // The action leads. This card arrives unasked-for while the reader is
      // doing something else, so the first line has to be what it wants rather
      // than what happened — "Settled …" reads as a receipt, and a receipt is
      // something you look away from.
      label: "Delete worktree?",
      detail: worktreeNoticeDetail(disposition),
      // Which task, named by its own title rather than the generated worktree
      // name: `calm-navy-beacon` names a directory the reader never chose,
      // where the title is the work they just settled.
      subject: title,
    });
  };
  const setViewTab = useCallback((tab: ViewTab) => {
    if (selectedSessionId || tab === "chat" || tab === "browser" || isNewTabView(tab) || isDocView(tab)) {
      setViewTabs((prev) => ({ ...prev, [browserSessionId]: tab }));
    }
  }, [selectedSessionId, browserSessionId]);

  // Themes and Shiki's engine are shared by every code surface, so they load
  // once here instead of on the first diff the user happens to open.
  const { pair: codeThemePair } = useCodeTheme();
  useEffect(() => warmHighlighter(codeThemePair), [codeThemePair]);

  // The chat derives this too, but the panel and the header count need it here
  // and the memo makes the second pass free.
  // Read through the store and compared down to the events themselves, so a
  // session's event re-renders `App` only where one of these four moved.
  const { subagents, commandTaskIds, resultByCallId, todos: sessionTodos } = useSessionDerived(
    selectedSession?.sessionId,
    // Same `busy` and task set the chat passes. Left off, a subagent's
    // in-flight call would show in the panel as one that never finished.
    // Held across renders: the store keeps its answer only while `derive` is the same function.
    useCallback((events: AgentEvent[]) => {
      const { subagents, commandTaskIds, resultByCallId, todos } = buildTranscript(events, busy, liveTaskIds);
      return { subagents, commandTaskIds, resultByCallId, todos };
    }, [busy, liveTaskIds]),
    (a, b) => similar(a, b, 4),
  );
  const hasBackgroundTasks = backgroundTasks.some((task) => !commandTaskIds.has(task.taskId));

  // What the composer's handoff row draws itself from, and — one line down —
  // which branch the pull requests are looked up by. Read on the same falling
  // edge as those, since a turn is what moves all of it.
  const { status: workStatus, refresh: refreshWorkStatus } = useWorkStatus(
    selectedSession?.cwd ?? "",
    busy,
  );
  const handoffConfig = useHandoffConfig();

  // Filtered here rather than inside the sidebar, so the list and the ⌘⇧↑/↓ walk
  // read one array. `projectPath` on the item is the repo root, so a worktree
  // session stays under the project it forked from.
  // The space is applied here: this list is what the sidebar draws, what the
  // chords walk and what the PR marks and the ready notice are read from, so
  // narrowing it once is the whole of "another space is running, out of sight".
  const atomRoot = atoms.inventory?.root ?? null;
  const visibleSessions = useMemo(
    () => sessionIndexItems.filter((i) => sessionInSpace(projects, space, i.projectPath) && !isAtomSession(i, atomRoot)),
    [sessionIndexItems, projects, space, atomRoot],
  );

  const [activityOpen, setActivityOpen] = useLocalStorage("carbon.newTask.activityOpen", false);
  const allSessions = useAllSessions(sessionIndexItems, indexSide, profileOpen || (activityOpen && selectedSessionId === null));
  const homeSessions = useMemo(
    () => allSessions.filter((i) => sessionInSpace(projects, space, i.projectPath) && !isAtomSession(i, atomRoot)),
    [allSessions, projects, space, atomRoot],
  );
  const homeTokensInScope = useCallback(
    (cwd: string) => sessionInSpace(projects, space, cwd),
    [projects, space],
  );

  // Split groups: frontend-only, filed under the space they were made in. A
  // member whose project has since left the space is not drawn, and a group
  // that leaves fewer than two is no group here. Not narrowed by the project
  // filter — the grid shows the whole group, and the sidebar's run narrows
  // itself to the rows it draws.
  const [groups, setGroups] = useLocalStorage<SplitGroup[]>(GROUPS_KEY, []);
  const spaceGroups = useMemo(() => {
    const shown = new Set(
      sessionIndexItems
        .filter((i) => sessionInSpace(projects, space, i.projectPath))
        .map((i) => i.sessionId),
    );
    return groups
      .filter((g) => g.space === space)
      .map((g) => ({
        ...g,
        columns: g.columns.map((c) => c.filter((id) => shown.has(id))).filter((c) => c.length),
      }))
      .filter((g) => members(g).length >= 2);
  }, [groups, space, projects, sessionIndexItems]);

  // A deleted or archived member leaves its group. Gated on the *loaded* list
  // being the live one — not on `showArchived`, which flips before the live
  // list lands, so a switch back from Settled would prune every group against
  // the archived list still on screen. `null` covers launch, where the index
  // is empty for a moment.
  useEffect(() => {
    if (indexSide !== false) return;
    const present = new Set(sessionIndexItems.map((i) => i.sessionId));
    setGroups((prev) => pruneGroups(prev, present));
  }, [sessionIndexItems, indexSide, setGroups]);

  // Selecting a member is what activates a group; the selected session is the
  // focused pane, so every control that serves one session keeps doing so.
  const activeGroup = groupOf(spaceGroups, selectedSessionId);
  const memberKey = activeGroup ? members(activeGroup).join("\n") : "";
  const paneColumns = useMemo(
    () =>
      (activeGroup?.columns ?? []).map((column) =>
        column.flatMap((id) => sessionIndexItems.find((i) => i.sessionId === id) ?? []),
      ),
    [activeGroup, sessionIndexItems],
  );

  // What the composer names as its target in a grid: the focused session's
  // title, with its project in front where the panes span projects and a
  // title alone could belong to either.
  const splitTarget = (() => {
    if (!activeGroup || !selectedSession) return null;
    const paths = new Set(paneColumns.flat().map((i) => i.projectPath));
    return paths.size > 1
      ? `${projectNameOf(projects, selectedSession.projectPath)} / ${selectedSession.title}`
      : selectedSession.title;
  })();

  // The crew's anchor — the conversation whose sessions are listed — settled
  // during render off a ref rather than in an effect. An effect is a frame
  // behind, and this is a frame in which the crew is drawn against the session
  // the reader has just left: it appears, vanishes or lists somebody else's
  // children for one paint.
  //
  // **Only a move made from inside the crew keeps it up.** Clicking a row or
  // reaching into its transcript is navigation within an arrangement the
  // reader is standing in; the sidebar and ⌘⇧↑/↓ are them leaving it, and the
  // anchor surviving those made the sidebar look broken — selecting a crew
  // member from over there moved the composer while the main column went on
  // showing the parent, so the click read as having done nothing. So the ref
  // is cleared on any selection this app did not route through `focusSession`,
  // and `crewAnchor` then answers for the selected session alone.
  //
  // The flag is consumed by a selection *changing*, so it is only ever set for
  // a move that changes one — focusing the session already selected consumes
  // nothing and would leave it armed for whatever the reader did next, which
  // is a bare sidebar click reading as a move from inside the crew.
  const crewRef = useRef<string | null>(null);
  const keepCrewRef = useRef(false);
  const lastSelectedRef = useRef(selectedSessionId);
  // Leaving deliberately — ⌘-click — cannot be a ref write on its own: the row
  // it acts on is usually the selected one, so there is no selection change to
  // read the write on and nothing else in that render would move. This is what
  // makes the leaving cause the render that reads it.
  const [, crewMoved] = useState(0);
  if (lastSelectedRef.current !== selectedSessionId) {
    if (!keepCrewRef.current) crewRef.current = null;
    keepCrewRef.current = false;
    lastSelectedRef.current = selectedSessionId;
  }
  crewRef.current = crewAnchor(visibleSessions, selectedSessionId, crewRef.current);
  const crewAnchorId = crewRef.current;
  const crew = useMemo(
    () => crewRows(visibleSessions, crewAnchorId, { statusBySession, askingSessions }),
    [visibleSessions, crewAnchorId, statusBySession, askingSessions],
  );
  const crewExists = !demoUI && crew.length > 0 && !groupOf(spaceGroups, crewAnchorId);
  const previewAtom = selectedSessionId && previewUI?.isAtom(selectedSessionId) ? selectedSessionId : null;
  const summaryEligible = !previewAtom && !designOpen && !issuesOpen && !spacesOpen && !fullPageOpen && !settingsOpen && viewTab === "chat" && selectedSessionId !== null;
  // The anchor owns the summary choice, so focusing a child keeps the rail or popover open.
  const summaryId = (crewExists && crewAnchorId) || selectedSessionId;
  const summary = usePinnedSummary(summaryId, summaryEligible, crewExists || !activeGroup);
  const summaryShown = summary.open;
  const crewAvailable = crewExists && summaryEligible;
  const [crewHiddenBy, setCrewHiddenBy] = useState<Record<string, boolean>>({});
  const crewHidden = !!crewAnchorId && !!crewHiddenBy[crewAnchorId];
  // Hidden page bodies retain the layout last shown on the chat page.
  const crewSummaryShown = useRef(false);
  if (summaryEligible) crewSummaryShown.current = summaryShown;
  const crewUp = crewExists && !crewHidden && crewSummaryShown.current;
  const crewDrawn = crewAvailable && !crewHidden && summaryShown;
  const sidebarDrawn = usePaneWidth("sidebar");

  const sessionToolsVisible = !issuesOpen && !designOpen && !settingsOpen && !spacesOpen && !fullPageOpen;
  const takeCloudNotice = useCloudNotifications(navGen, sessionToolsVisible && cloudTask ? cloudTask.id : undefined);
  const panelShown = sessionToolsVisible && !!dock.active;
  const visibleTool = (tab: PanelTab) => sessionToolsVisible && (dock.active === tab || viewTab === tab);
  const showPanel = useCallback((tab: PanelTab, id = selectedSessionId) => {
    if (!id) return;
    if (docks[id]?.full.includes(tab)) {
      setViewTabs((prev) => ({ ...prev, [id]: tab }));
    } else {
      changeDock((d) => dockTab(d, tab), id);
    }
  }, [docks, selectedSessionId, changeDock]);
  const mainGroup = crewUp ? null : activeGroup;
  useChatColumnFloor(atomChatOpen || !mainGroup);

  const setCrewVisible = (visible: boolean) => {
    if (crewAnchorId) setCrewHiddenBy((prev) => ({ ...prev, [crewAnchorId]: !visible }));
  };
  const toggleCrew = () => {
    const show = !summaryShown || crewHidden;
    setCrewVisible(show);
    if (show) summary.setOpen(true);
  };

  // **The main column keeps drawing the anchor, whatever is selected.** That is
  // the whole difference between this and the split grid: selecting a crew row
  // moves the composer, the right panel and the header to that session while
  // the conversation the reader is orchestrating from stays where it was.
  // Drawing it in both places instead was the first shape and it made the crew
  // a slower way to switch sessions — the same transcript twice on one screen,
  // with the second copy taking the place of the thing it was spawned out of.
  const mainSessionId = (crewUp && crewAnchorId) || selectedSessionId;

  // The composer says where it sends whenever that is not the transcript
  // under it — a grid's focused pane, or a crew row. One box under several
  // conversations is one box that can send into the wrong one, so it says
  // which before anything is typed.
  const composerTarget =
    (mainGroup && splitTarget) ??
    (mainSessionId !== selectedSessionId ? selectedSession?.title ?? null : null);
  // Composing into the focused session, so every other transcript gives way.
  // The emptiness alone, never the text: every mounted transcript is below
  // this, and subscribing to the string would rerender them all per keystroke.
  const composing = useHasDraft(selectedSessionId);

  // What the reader opened, emptied when the crew moves to another
  // conversation: the set names sessions, so carrying it across would reopen a
  // row only if the same session appeared under both anchors — rare, and rarer
  // still to be what was wanted.
  const [crewOpen, setCrewOpen] = useState<ReadonlySet<string>>(NO_ROWS);
  useEffect(() => setCrewOpen(NO_ROWS), [crewAnchorId]);

  // Both halves of an open row need the log: a transcript obviously, and a card
  // because `buildTranscript` reads the request out of the session's own
  // events. Gated on the crew being *drawn* rather than on it having rows,
  // since being on screen is what read-marking promises and a crew behind the
  // Files view is not.
  const crewShown = (crewDrawn ? crew : [])
    .filter((row) => crewOpen.has(row.item.sessionId) || row.asking)
    .map((row) => row.item.sessionId)
    .join("\n");

  // Every pane loaded and held: eviction and read-marking treat the whole grid
  // as on screen. One effect for the grid and the crew together, since
  // `setOnScreen` takes the whole set rather than adding to it — two callers
  // would each wipe the other's. The anchor rides along because the main
  // column is drawing it while something else is selected, which is exactly
  // the state the eviction sweep would otherwise read as nobody looking.
  // The grid's members only where the grid is what the column draws — a crew
  // child that happens to sit in a split group is on screen as a strip, not as
  // that group.
  const canvasChatId = canvasChatVisible && canvasTab && !canvasTab.draft ? canvasTab.id : null;
  // Only once the index has it: a load tried before the server's first turn
  // lands finds nothing, and the key would never change to try again.
  const atomChatId = atomsOpen && !settingsOpen && shownAtom
    && atomItems.some((i) => i.sessionId === shownAtom.sessionId) ? shownAtom.sessionId : null;
  const inspectedOwner = visibleTool("threads") ? selectedSessionId : null;
  const demoThread = useInspectedThread(inspectedOwner);
  const inspectedThread = demoUI ? demoThread : inspectedOwner && desktopUI.threadDock.active(inspectedOwner);
  const onScreenKey = [inspectedThread, canvasChatId, atomChatId, atomAskKey, mainGroup ? memberKey : "", crewShown, crewUp ? crewAnchorId : null]
    .filter(Boolean)
    .join("\n");
  useEffect(() => {
    const ids = [...new Set(onScreenKey.split("\n").filter(Boolean))];
    if (canvasChatId && canvasFile) noteSession(canvasChatId, serverOfPath(canvasFile.project));
    if (atomChatId) noteSession(atomChatId, LOCAL);
    setOnScreen(ids);
    ids.forEach((id) => void ensureLoaded(id));
    // Both are rebuilt every render; the key is what changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onScreenKey]);

  // Every row of a drawn crew, for `announce` alone — see `crewSeen`. Wider
  // than `crewShown` above on purpose: that one loads and read-marks, where
  // this one only answers whether a card would land in front of the reader,
  // which every strip does without being opened first.
  //
  // **A layout effect, which is the one place this differs from `setOnScreen`
  // above — and the difference is which way being wrong costs.** That set only
  // widens what is kept in memory; a stale reading here *suppresses* a notice,
  // so it has to be exact in both directions and neither of the ordinary two
  // is. An ordinary effect lands after paint, so a crew put away with the chord
  // or flipped behind another view tab would go on naming its rows for a frame,
  // and an ask arriving there would be silenced with nothing on screen to
  // silence it for. A render-time write is the opposite hole: React may
  // interrupt or throw a render away, leaving this describing a column that was
  // never committed. A layout effect runs inside the commit and before the
  // browser paints, so what it publishes is always what was committed and there
  // is no frame in which the reader and this ref disagree — an event listener
  // is a task and cannot land in the middle of one.
  const crewSeenKey = crewSeen(crew, crewDrawn).join("\n");
  useLayoutEffect(() => {
    setCrewSeen(crewSeenKey.split("\n").filter(Boolean));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crewSeenKey]);

  // Focusing a transcript is what points the composer at it, and it is separate
  // from opening one: reaching into a transcript to scroll or copy is not
  // asking it to shut, and a row can be answered from its card without being
  // read. The main column takes it too — with a crew up it is one transcript
  // among several and clicking into it has to mean what clicking into a row
  // means, or the way *back* to the conversation is the only move on screen
  // with no click behind it.
  // This is also the one route that keeps the anchor, which is what makes it
  // the crew's own way of moving the composer: everything else lands on
  // `handleSelectSessionIndexItem` bare and takes the crew down with it.
  const focusSession = (id: string) => {
    if (id !== selectedSessionId) keepCrewRef.current = true;
    void handleSelectSessionIndexItem(id);
  };

  // Expanding a row focuses it too — asking to read something is asking to
  // talk to it. Collapsing the focused one hands the composer back to the
  // conversation the crew belongs to; collapsing any other row moves nothing,
  // since that is tidying rather than navigation.
  const toggleCrewRow = (id: string) => {
    const opening = !crewOpen.has(id);
    setCrewOpen((prev) => {
      const next = new Set(prev);
      if (opening) next.add(id);
      else next.delete(id);
      return next;
    });
    if (opening) focusSession(id);
    else if (id === selectedSessionId && crewAnchorId) focusSession(crewAnchorId);
  };

  // Leaving the arrangement outright, rather than leaving it to the selection
  // change to clear the anchor. Both callers act on a row that is usually the
  // focused one — already selected — so there is no change coming to read the
  // write on, and the arrangement would simply stand. The bump is what causes
  // the render that reads it; it is skipped where no anchor is held, which is
  // every ordinary sidebar click.
  //
  // **Run on the move landing, never before it.** A sidebar row can be stale,
  // and a selection that resolves to nothing puts the reader back where they
  // were — so tearing down first left them on the session they had been
  // reading with the crew column gone from under it. It self-heals where that
  // session *is* the anchor, since `crewAnchor` with no hold asks whether the
  // selection spawned anything; it does not where they were reading a child,
  // which is the ordinary place to be standing when this happens.
  const leaveCrew = () => {
    keepCrewRef.current = false;
    if (!crewRef.current) return;
    crewRef.current = null;
    crewMoved((n) => n + 1);
  };

  // Selecting from outside the crew: the move first, the teardown only if it
  // landed. Resolving takes a microtask at most for a session already held —
  // which is every crew row and most sidebar rows — so the anchor still drops
  // in the same frame the reader clicked in.
  const selectAndLeaveCrew = async (id: string) => {
    if (await handleSelectSessionIndexItem(id)) leaveCrew();
  };

  // ⌘-click: the one way out of the arrangement from inside it. Collapsed on
  // the way out, or coming back would find a row already open for a session
  // just read whole.
  const openCrewRowInMain = (id: string) => {
    setCrewOpen((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    void selectAndLeaveCrew(id);
  };

  // The dropped session is the one just opened, so it takes the focus. Only
  // on a drop that opens something: selecting after a refused one would swap
  // the grid for that session's single view.
  const dropSession = ({ sessionId: anchor, region }: DropTarget, dropped: string) => {
    if (!dropLabel(spaceGroups, anchor, dropped, region)) return;
    // Nothing open, so the drop is the click: the session opens whole.
    if (anchor !== EMPTY_VIEW) setGroups((prev) => openBeside(prev, anchor, dropped, region, space));
    void handleSelectSessionIndexItem(dropped);
  };

  const closeSessionPane = (sessionId: string) => {
    setGroups((prev) => closePane(prev, sessionId));
    if (sessionId !== selectedSessionId || !activeGroup) return;
    const next = members(activeGroup).find((id) => id !== sessionId);
    if (next) void handleSelectSessionIndexItem(next);
  };

  // The single view's own drop zone; a grid's panes draw theirs. The empty
  // column is one too, drawn whole: the drop opens the session, so there is
  // no side to the zone.
  const drag = useSessionDrag();
  const singleDrop =
    drag?.over && !activeGroup && drag.over.sessionId === (selectedSessionId ?? EMPTY_VIEW)
      ? {
          region: selectedSessionId ? drag.over.region : ("center" as const),
          label: dropLabel(spaceGroups, drag.over.sessionId, drag.sessionId, drag.over.region),
        }
      : null;

  // The search narrows what is drawn, and only that — the sidebar's own row is
  // where it is typed, but the list it filters is this one, so the ⌘⇧↑/↓ walk
  // below steps exactly the rows on screen.
  //
  // Layered over `visibleSessions` rather than folded into it, deliberately: the
  // marks and the ready-to-merge notice read that list to decide what to watch,
  // and a session dropping out of it as a query is typed would stop its repo
  // being polled and make the notice forget a pull request was already ready.
  const [search, setSearch] = useState("");
  // Whether the sidebar's search row is drawn as a field. Up here rather than in
  // the sidebar, since ⌘F has to open it from a collapsed one, which is not
  // mounted at all.
  const [searchOpen, setSearchOpen] = useState(false);
  const [commandMenu, setCommandMenu] = useState<"All" | "Threads" | null>(null);
  // Narrowed the way the sessions above are, so a draft never sits under a
  // project the list is not drawing.
  const sidebarDrafts = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return drafts.filter(
      (d) =>
        sessionInSpace(projects, space, d.projectPath) &&
        d.prompt.toLowerCase().includes(needle),
    );
  }, [drafts, projects, space, search]);
  // A hidden session's card lights its parent's row, the only row it has.
  const sidebarAsking = useMemo(
    () => withHiddenAsks(sessionIndexItems, askingSessions),
    [sessionIndexItems, askingSessions],
  );

  const threads = useThreadView();
  const [createdAtom, setCreatedAtom] = useState<string>();
  const [atomSource, setAtomSource] = useState<SessionIndexItem | null>();
  const { grouping, filter } = threads;
  const sidebarSessions = useMemo(() => (demoUI ? visibleSessions : inSidebar(visibleSessions))
    .filter(t => !previewUI.isManaged(t)), [visibleSessions, previewUI, demoUI]);
  const unread = useMemo(() => sidebarSessions.filter(item =>
    (statusBySession[item.sessionId] ?? item.status) === "completed"), [sidebarSessions, statusBySession]);
  const searchedSessions = useMemo(() => {
    const matches = filterSessions(sidebarSessions, search);
    if (archivedShown || filter === "All") return matches;
    return matches.filter(item => matchesThread(filter, item, statusBySession[item.sessionId] ?? item.status,
      sidebarAsking.has(item.sessionId)));
  }, [sidebarSessions, search, grouping.labels, archivedShown, filter, statusBySession, sidebarAsking]);

  // The sidebar's marks: one `gh` per repo on screen rather than one per row —
  // see `usePrMarks`. Distinct paths, and the *active* list's only: a settled
  // session is work the reader has already dealt with, so a repo that appears
  // nowhere but the archived list is one nobody is waiting to land. Marks
  // already fetched still draw over there, since the cache outlives this — what
  // is dropped is the spending, not the answer.
  const repoPaths = useMemo(
    () => (archivedShown ? [] : [...new Set(visibleSessions.map((i) => i.projectPath))]),
    [archivedShown, visibleSessions],
  );
  const prMarks = usePrMarks(repoPaths);

  // What each Atom started, read off the same index and marks the sidebar draws.
  const atomStatus = (sessionId: string) =>
    statusBySession[sessionId] ?? atomItems.find((i) => i.sessionId === sessionId)?.status ?? "idle";
  const atomTasks = (atom: Atom): AtomTask[] =>
    atomItems
      .filter((i) => i.parentSessionId === atom.sessionId && !i.archived)
      .map((item) => {
        const mark = prMarks.prFor(item.projectPath, sessionBranch(item));
        return {
          item,
          waiting: sidebarAsking.has(item.sessionId),
          running: atomStatus(item.sessionId) === "in_progress",
          pr: !mark ? null : mark.state === "MERGED" ? "merged" : mark.isDraft ? "draft" : "open",
        };
      });
  // A task tab borrows the selection, which the whole session column reads,
  // and hands it back when the reader leaves the page (`settleLoan`), so the
  // Tasks page never learns a task was open here. Selected here as well as by
  // the effect below, so the column moves in the same frame as the tab.
  const selectionLoan = useRef<SelectionLoan>(null);
  const showAtomTask = (sessionId: string) => {
    selectionLoan.current = lendSelection(selectionLoan.current, sessionId, { session: selectedSessionId, draft: openDraftId });
    // Closed in the same batch as the select: left open for a commit, the
    // draft autosave would write the task's controls over the draft's picks.
    setOpenDraftId(null);
    if (sessionId !== selectedSessionId) void selectAndLeaveCrew(sessionId);
  };
  /// The Atom a session belongs to: the one whose chat started it, up the
  /// parent chain, since a task's own children open on the page too.
  const ownerAtom = (sessionId: string) => {
    let id: string | null | undefined = sessionId;
    for (let hops = 0; id && hops < 6; hops++) {
      const atom = atoms.inventory?.atoms.find((a) => a.sessionId === id);
      if (atom) return atom;
      id = atomItems.find((i) => i.sessionId === id)?.parentSessionId;
    }
    return undefined;
  };
  const pickAtom = (id: string, click?: AtomsClick) => goAtoms({ kind: "atom", atomId: id }, click);
  /// A New tab's card or URL moving its tab on to the Atom (`newTabToAtom`).
  const newTabOnToAtom = (id: string, click = atomsClick()) => {
    if (click.newTab) return pickAtom(id, click);
    if (click.tab === readAtomsTabs().active) clearBoardSelection();
    editAtomsTabs((s) => newTabToAtom(s, id, click.tab));
  };
  /// The Atom a view belongs to: its own, or the one that started its task.
  const atomOfView = (view: AtomsView) =>
    view.kind === "atom" || view.kind === "new" ? view.atomId : view.kind === "task" ? view.atomId ?? ownerAtom(view.sessionId)?.id : undefined;
  /// Opens a session from the Atoms page without leaving it: an Atom's chat,
  /// anything else as the task's own view, in the lit tab or, on ⌘-click, a
  /// new one. A session off the active list — settled, or not read yet —
  /// opens in the Tasks view as before.
  const sessionInAtoms = (sessionId: string | undefined, click: AtomsClick) => sessionDestination(sessionId, {
    atomChat: (id) => atoms.inventory?.atoms.find((a) => a.sessionId === id)?.id,
    active: (id) => atomItems.some((i) => i.sessionId === id && !i.archived),
    // Its Atom's; one no Atom started goes with the Atom it was clicked from.
    atomOf: (id) => {
      const from = readAtomsTabs().tabs.find((t) => t.id === click.tab);
      return ownerAtom(id)?.id ?? atomOfView(from ? viewOf(from) : atomsView);
    },
  });
  const openInAtoms = (sessionId: string, click = atomsClick()) => landAtoms(sessionInAtoms(sessionId, click), click);
  /// Lights another Atoms tab; the effect below gives a task its column.
  const switchAtomsTab = (id: string) => {
    if (id === atomsTabs.active) return;
    clearBoardSelection();
    editAtomsTabs((s) => activateAtomsTab(s, id));
  };
  /// + and ⌘T on the Atoms page: a tab on the unified New tab (#327), for the
  /// Atom on screen — an Atom's chat or one of its tasks — or for none.
  const openAtomsTab = () => {
    const atomId = atomOfView(atomsView);
    clearBoardSelection();
    editAtomsTabs((s) => openAtomsTabIn(s, { kind: "new", ...(atomId ? { atomId } : {}) }, false, undefined, s.tabs.at(-1)?.id));
  };
  // A page chord: the Atoms page suspends the shell's.
  useHotkey("browser.newTab", openAtomsTab, { enabled: atomsOpen && !settingsOpen, page: true });
  // ⌘-click and middle-click mean "new tab" on this page alone, and not under
  // Settings drawn over it; elsewhere they keep whatever they did before.
  useEffect(() => (atomsOpen && !settingsOpen ? installNewTabIntent() : undefined), [atomsOpen, settingsOpen]);
  const closeAtomsTab = (id: string) => {
    if (id === atomsTabs.active) clearBoardSelection();
    editAtomsTabs((s) => closeAtomsTabIn(s, id));
  };
  // A deleted Atom, or a settled or deleted task, leaves its tab on the Inbox
  // in the same entry, once the list that says so has been read; never another
  // Atom put in its place. A layout effect, so the gone view never paints.
  const atomRosterKey = atoms.inventory ? atoms.inventory.atoms.map((a) => a.id).join("\n") : null;
  const liveAtomList = indexSide === false ? sessionIndexItems : atoms.active;
  /// Whether an Atoms view can still be shown. Unread lists count as yes.
  const atomsViewUsable = (view: AtomsView) =>
    view.kind === "atom" || (view.kind === "new" && view.atomId)
      ? atomRosterKey === null || atomRosterKey.split("\n").includes(view.atomId!)
      : view.kind === "task" ? !liveAtomList?.length || liveAtomList.some((i) => i.sessionId === view.sessionId && !i.archived)
        : true;
  const atomsViewGone = !atomsViewUsable(atomsView);
  useLayoutEffect(() => {
    // A New tab whose Atom went stays a New tab, for no Atom.
    if (atomsViewGone) editAtomsTabs((s) => settleAtoms(s, atomsView.kind === "new" ? { kind: "new" } : ATOMS_INBOX));
  }, [atomsViewGone]);
  // However the task tab came to be lit — the page opened onto it, a restart,
  // a close handing over — the column shows its session.
  useEffect(() => {
    if (atomsOpen && !settingsOpen && atomTaskId) showAtomTask(atomTaskId);
    // Only on the tab or the page changing: a selection moved while the tab
    // stays lit is the reader's, and fighting it would undo their click.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atomsOpen, settingsOpen, atomTaskId]);
  // Handed back as soon as no task tab holds the column: an Atom's chat lit,
  // or the page left. A layout effect, so the Tasks page never paints with
  // the lent task on it.
  const loanHeld = atomsOpen && !!atomTaskId;
  useLayoutEffect(() => {
    const lent = selectionLoan.current;
    // Gone only by a list that has been read, or an unread one would read as a
    // delete and undo a ⌘N.
    const list = indexSide === false ? sessionIndexItems : atoms.active;
    const taskGone = !!lent && !!list?.length && !list.some((i) => i.sessionId === lent.task && !i.archived);
    const { loan, restore } = settleLoan(lent, loanHeld, selectedSessionId, taskGone);
    selectionLoan.current = loan;
    if (!restore) return;
    const back = giveBack(restore, getDraft);
    if (back.kind === "session") return void selectAndLeaveCrew(back.sessionId);
    if (back.kind === "new") return handleNewSession();
    // `openDraft`'s steps, minus leaving the page.
    restoreDraftControls(back.draft);
    showNewTaskComposer();
    writeDraft(draftKey(back.draft.id), back.draft.prompt);
    setOpenDraftId(back.draft.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loanHeld, selectedSessionId]);
  const atomStates = (atoms.inventory?.atoms ?? []).map(atom => {
    const status = atomStatus(atom.sessionId);
    const tasks = atomTasks(atom);
    return {
      atom, presence: atomPresence(status, !!atoms.activity.get(atom.sessionId)?.thinking, askingSessions.has(atom.sessionId), tasks),
      needsYou: atomNeedsYou(atom, tasks, status, askingSessions),
    };
  });

  // "This can land now" — raised off the sidebar's marks rather than the
  // panel's own read, which is the only way it can be noticed at all: the
  // panel's poll is gated on its tab being on screen, and a tab on screen is
  // exactly the case with nothing to announce.
  usePrReady({ sessions: visibleSessions, prFor: prMarks.prFor });

  // Read here rather than inside the panel: the tab row needs to know whether
  // there is an open PR before that tab has ever been shown, so ordering it
  // first can't wait on the panel fetching for itself.
  //
  // `workStatus.branch` is git's own reading of HEAD and outranks the name the
  // index carries, which is only ever a guess made at creation — see
  // `sessionBranch`. It lands a frame late and the fallback covers that frame.
  const prBranch = selectedSession
    ? sessionBranch(selectedSession, workStatus?.branch, workStatus?.defaultBranch)
    : null;
  // The header's way back from a hidden session, which has no sidebar row. The
  // loaded side first, else asked of the backend: with the sidebar on the other
  // side of the settled split the parent is not in the list, and still exists.
  const hiddenParentId = selectedSession?.hidden ? selectedSession.parentSessionId : null;
  const loadedParent = sessionIndexItems.find((i) => i.sessionId === hiddenParentId);
  const [fetchedParent, setFetchedParent] = useState<SessionIndexItem | null>(null);
  useEffect(() => {
    if (!hiddenParentId || loadedParent) return;
    let live = true;
    void invoke<SessionIndexItem | null>("session_index_item", { sessionId: hiddenParentId })
      .then((item) => live && setFetchedParent(item))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [hiddenParentId, loadedParent]);
  const hiddenParent =
    loadedParent ?? (fetchedParent?.sessionId === hiddenParentId ? fetchedParent : undefined);
  const sources = useSessionDerived(selectedSession?.sessionId, summarySources, similar);
  const [requestedPull, setRequestedPull] = useState<{ id: string; number: number }>();
  const [previewPullId, setPreviewPullId] = useState<string>();
  const previewPull = previewAtom ? sessionIndexItems.find(t => t.sessionId === previewPullId && t.parentSessionId === previewAtom) : undefined;
  const pullBranch = previewPull ? sessionBranch(previewPull) : prBranch;
  const pullRequests = usePullRequest(
    previewPull?.cwd ?? selectedSession?.cwd ?? "",
    pullBranch,
    summaryShown || visibleTool("pr"),
    // A merge or a reopen changes what the sidebar's mark should say, and that
    // mark comes from a different read with a two-minute freshness window — so
    // without this the row keeps its open-PR glyph until the window expires or
    // a turn ends.
    //
    // `refreshAfterWrite`, not `refresh`: the write can land after the reader
    // has filtered the mutated repo off screen, and a plain refresh only reads
    // what is visible then. See the hook.
    () => prMarks.refreshAfterWrite(),
  );
  // The sidebar already knows whether this branch has a pull request, and the
  // panel's own read takes the better part of a second to agree — during which
  // `prs` is empty, the tab is not in the row, and a pane opened onto the PR tab
  // lands on Changes and jumps a beat later. So the mark stands in, but *only*
  // while that read is out: once it answers, the panel's own answer governs, so
  // this can never leave a tab drawn for a branch it found no PR on. The two
  // can disagree — the mark is looked up by the branch the index remembers and
  // the panel by the one git reports — and the window closes either way.
  const markHere = prMarks.prFor(previewPull?.projectPath ?? selectedSession?.projectPath ?? "", pullBranch);
  const hasPrTab =
    prTabVisible(pullRequests.prs, pullRequests.error) || !!markHere;

  // Straight off the index entry, which is where a link lives — so the tab is
  // there the moment a prompt tags one, with no read to wait on.
  const sessionIssues = selectedSession?.issues ?? [];
  const hasIssueTab = sessionIssues.length > 0;

  const issueData = useSessionIssues(sessionIssues, visibleTool("issue"));

  // Read here rather than in the panel, for the PR tab's reason: the row has to
  // know whether the tab exists before that tab has ever been drawn.
  const { docs, activePath: activeDocPath, opened: docsOpened, openedBy: docsOpenedBy } = useDocs(selectedSessionId);
  // The counter brings the view forward; the active path is what ⌘W closes.
  // Which files are open past that is the view's own business, where a doc's
  // tab row has to exist in the panel before the panel is drawn.
  const { opened: filesOpened, active: activeFile } = useOpenFiles(selectedSessionId);
  const hasDocsTab = docs.length > 0;
  // Read here for the PR tab's reason too: the row has to know the tab exists
  // before the panel draws it, and the card's "View plan" button opens it.
  const sessionPlan = usePlan(selectedSessionId);
  const hasPlanTab = sessionPlan !== null;

  const sessionAttachments = useSessionDerived(selectedSession?.sessionId, sessionMedia, similar);

  const activeDoc = docs.find((doc) => doc.path === activeDocPath) ?? null;

  const browserTabs = useBrowserTabs(browserSessionId);
  const blankTabs = useBlankTabs(browserSessionId);
  const pendingBrowserTab = blankTabs.active !== null;
  const hasBrowserTabs = browserTabs && browserTabs.length > 0;
  // A link's tab is answered for before the strip lists it, and the Browser
  // view with no lit tab hands itself back to Chat — so the flip waits for an
  // active tab to be there.
  const [browserWanted, setBrowserWanted] = useState<string | null>(null);
  useEffect(() => {
    if (!browserWanted) return;
    if (browserWanted !== selectedSessionId) return setBrowserWanted(null);
    if (!browserTabs?.some((tab) => tab.active)) return;
    showPanel("browser", browserWanted);
    setBrowserWanted(null);
  }, [browserWanted, browserTabs, selectedSessionId, showPanel]);
  const fullBrowserOpen = !designOpen && !issuesOpen && viewTab === "browser";
  const lastViewTab = useRef(viewTab);
  // The pane's claims, one per pane key, since the pane is per session — see
  // [panelMove](./lib/sidebarAuto.ts) for why one claim was not enough.
  const hiddenSideTabs = useRef(new Map<string, NonNullable<SessionDock["active"]>>());
  const lastDockSession = useRef(selectedSessionId);
  useEffect(() => {
    const from = lastViewTab.current;
    lastViewTab.current = viewTab;
    const keyMoved = lastDockSession.current !== selectedSessionId;
    lastDockSession.current = selectedSessionId;
    if (!selectedSessionId) return;
    const previous = hiddenSideTabs.current.get(selectedSessionId);
    const move = panelMove({ from, to: viewTab, keyMoved, enabled: autoHidePanel,
      open: !!dock.active, claimed: !!previous });
    if (move === "hide" && dock.active) {
      hiddenSideTabs.current.set(selectedSessionId, dock.active);
      changeDock((d) => ({ ...d, active: null }));
    } else if (previous && (move === "forget" || move === "restore")) {
      hiddenSideTabs.current.delete(selectedSessionId);
      if (move === "forget") return;
      changeDock((d) => d.active || !(previous === "terminal" ? d.terminals : d.side.includes(previous))
        ? d : { ...d, active: previous });
    }
  }, [viewTab, selectedSessionId, dock.active, autoHidePanel, changeDock]);

  // A live background task counts even where no run is built for it yet, and a
  // task list counts on its own — the tab is a catch-all, so any one of its
  // sections having something is enough to draw it.
  const hasMoreTab =
    subagents.length > 0 ||
    hasBackgroundTasks ||
    sessionTodos !== null ||
    sessionAttachments.length > 0;

  const canvasLinks = selectedSession?.canvases ?? sessionIndexItems.find(item => item.sessionId === selectedSessionId)?.canvases;
  const [canvasPicks, setCanvasPicks] = useState<Record<string, string>>({});
  // An agent's canvas draws before its link reaches the index, and only until then:
  // kept longer, a library move would leave it pointing at the old folder.
  const [unlinkedCanvases, setUnlinkedCanvases] = useState<Record<string, CanvasFile>>({});
  const unlinked = selectedSessionId ? unlinkedCanvases[selectedSessionId] : undefined;
  const unlinkedLanded = !!unlinked && !!canvasLinks?.some(file => canvasKey(file) === canvasKey(unlinked));
  useEffect(() => {
    if (!unlinkedLanded || !selectedSessionId) return;
    setUnlinkedCanvases(({ [selectedSessionId]: _, ...rest }) => rest);
  }, [unlinkedLanded, selectedSessionId]);
  const canvases: CanvasFile[] = [
    ...(unlinked && !unlinkedLanded ? [unlinked] : []),
    ...(canvasLinks?.filter(file => !file.archived) ?? []),
  ];
  const hasDesignTab = canvases.length > 0;
  const selectedCanvas = canvases.find(file => canvasKey(file) === canvasPicks[selectedSessionId ?? ""]) ?? canvases[0];
  const markCanvasUsed = (file: CanvasFile) => {
    if (selectedSessionId && (!canvasLinks?.[0] || canvasKey(file) !== canvasKey(canvasLinks[0]))) {
      linkCanvas(selectedSessionId, canvasPath(file));
    }
  };
  /// Docks the Design tab beside a conversation, which need not be the one on screen.
  const openSessionCanvas = (file: CanvasFile, id = selectedSessionId, linked = false) => {
    if (!id) return;
    if (!linked && id === selectedSessionId) markCanvasUsed(file);
    setCanvasPicks(picks => ({ ...picks, [id]: canvasKey(file) }));
    setViewTabs(prev => prev[id] === "design" ? { ...prev, [id]: "chat" } : prev);
    changeDock(d => dockTab(d, "design"), id);
  };
  const openCanvasBeside = (id: string, file: CanvasFile) => {
    if (![...sessions, ...sessionIndexItems].some(item => item.sessionId === id)) return false;
    setUnlinkedCanvases(all => ({ ...all, [id]: file }));
    // The server records the agent's link itself.
    openSessionCanvas(file, id, true);
    return true;
  };
  const openSessionCanvasRef = useRef(openSessionCanvas);
  openSessionCanvasRef.current = openSessionCanvas;
  const browserTabsRef = useRef(browserTabs);
  browserTabsRef.current = browserTabs;
  const visitSessionRef = useRef<(id: string, then: () => void) => void>(() => {});
  visitSessionRef.current = (id, then) => goToSession(() => void selectAndLeaveCrew(id).then(then));
  // A browser or canvas card in the transcript opens what it pictures: the
  // canvas beside its conversation, or the Browser view on the tab showing the
  // card's page — reopened from its URL where that tab has since closed. A card
  // drawn for another session (Crew, a split) goes to that session first, since
  // its panels are not on screen.
  useEffect(() => {
    setSurfaceOpener((target) => {
      const { sessionId } = target;
      if (sessionId !== selectedSessionId) {
        return visitSessionRef.current(sessionId, () =>
          target.kind === "canvas" ? openSessionCanvasRef.current(target.canvas, sessionId, true) : showPanel("browser", sessionId),
        );
      }
      if (target.kind === "canvas") return openSessionCanvasRef.current(target.canvas, sessionId, true);
      const { url } = target;
      const tabs = browserTabsRef.current ?? [];
      const tab = url ? tabs.find((t) => t.url === url) : undefined;
      if (tab) {
        if (!tab.active) void activateTab(sessionId, tab.id);
        return setBrowserWanted(sessionId);
      }
      if (tabs.length > 0 || !url) return showPanel("browser", sessionId);
      void openInBrowser(sessionId, url, true).then(() => setBrowserWanted(sessionId), () => showPanel("browser", sessionId));
    });
    return () => setSurfaceOpener(null);
  }, [selectedSessionId, showPanel]);

  const tabs = tabOrder({
    design: hasDesignTab,
    pr: hasPrTab,
    docs: hasDocsTab,
    issue: hasIssueTab,
    more: hasMoreTab,
    plan: hasPlanTab,
  });

  useEffect(() => {
    if (!selectedSession || selectedSession.sessionId !== selectedSessionId) return;
    const removed = [...dock.side, ...dock.full].filter((tab) =>
      (tab === "design" && !hasDesignTab) || (tab === "docs" && !hasDocsTab) || (tab === "issue" && !hasIssueTab));
    if (!removed.length) return;
    changeDock((d) => removed.reduce(closeDockTab, d));
    if (removed.some((tab) => tab === viewTab)) setViewTab("chat");
  }, [selectedSessionId, selectedSession, dock, hasDesignTab, hasDocsTab, hasIssueTab, viewTab, changeDock]);

  // The attachment grid reads the session's whole log, but a transcript drawn
  // as a crew strip never pages past its tail — so the More tab pages in the
  // rest itself while it is on screen. The main column's transcript already
  // does, and `loadOlder` runs one read per session for the two of them.
  const pagedForMore = visibleTool("more") ? selectedSession : null;
  useEffect(() => {
    if (pagedForMore?.olderBefore != null) loadOlder(pagedForMore.sessionId);
  }, [pagedForMore?.sessionId, pagedForMore?.olderBefore]);

  // Opens the tab without touching the selection, so a run the reader already
  // had expanded is still expanded when they come back to it.
  const openSubagent = (id: string) => {
    setSelectedSubagentId(id);
    showPanel("more");
  };

  // An open session's own directory, since project- and local-scoped commands
  // differ per repo and a session can be running somewhere the picker isn't
  // pointed — a worktree, or a project switched away from since. The `@` picker
  // resolves against the same directory for the same reason, and off the same
  // expression so the two can't answer for different trees.
  const composerCwd = selectedSession?.cwd ?? (!selectedSessionId && !cloud.state ? existingWorktree?.path : null) ?? projectPath;
  // What the `&` picker offers: the space's sessions in the repo this composer
  // is aimed at. The **space** is the same outer scope `visibleSessions` takes,
  // and for the same reason — a session another space is running must not be
  // nameable from here any more than it is drawable. The project filter is
  // deliberately not applied: that is a way of looking at the sidebar, where
  // this follows where the prompt is actually going, and the two come apart the
  // moment a session is open in a project the reader has filtered away.
  const composerProject = selectedSession?.projectPath ?? projectPath;
  const composerSessions = useMemo(
    () =>
      sessionIndexItems.filter(
        (i) =>
          sessionInSpace(projects, space, i.projectPath) &&
          (!composerProject || i.projectPath === composerProject),
      ),
    [sessionIndexItems, projects, space, composerProject],
  );
  const mcpServers = useMcpMentions(composerCwd, harness);
  const { commands: slashCommands, loading: slashCommandsLoading } = useSlashCommands(
    composerCwd,
    harness,
  );
  // `true` wherever Carbon has no answer: the list may not have landed, and pi
  // picks its own model when none is named. A warning drawn on a guess is worse
  // than none, so absence reads as capable.
  const modelTakesImages =
    models.find((m) => m.id === modelId)?.acceptsImages ?? true;

  const [summaryDiff, setSummaryDiff] = useState<{ session: string; earlier: ChangeSet | null } | null>(null);
  const latestRange = useSessionDerived(selectedSession?.sessionId, latestChangeRange, similar);
  const { baseline, head, previous } = useSessionDerived(selectedSession?.sessionId, sessionChangeRange, similar);

  // A pull request appears because something happened, and the thing that
  // happens is a turn — the agent running `gh pr create`, or the reader opening
  // one in a browser while a turn was in flight. Nothing else re-reads: the
  // panel's poll is gated on the PR tab being visible *and* active, and that tab
  // is hidden exactly while the answer is "no PR", so the one state that needed
  // rechecking was the only one that could never self-heal.
  //
  // The falling edge, not `!busy`, or an idle session re-asks on every unrelated
  // render — and the session id rides along because `busy` is the *selected*
  // session's: switching from a running session to an idle one drops it without
  // any turn having ended.
  const lastTurn = useRef({ sessionId: selectedSessionId, busy });
  const [turnsEnded, setTurnsEnded] = useState(0);
  useEffect(() => {
    const prev = lastTurn.current;
    lastTurn.current = { sessionId: selectedSessionId, busy };
    if (prev.sessionId !== selectedSessionId || !prev.busy || busy) return;
    pullRequests.refresh();
    prMarks.refresh();
    setTurnsEnded((n) => n + 1);
  }, [selectedSessionId, busy, pullRequests.refresh, prMarks.refresh]);

  // The same reads, mid-turn, where Claude Code says what moved: an agent that
  // opens a PR and then spends minutes on CI no longer hides it until the turn
  // ends. Marks for any session, since a row's glyph is on screen whichever is
  // selected; the panel and the handoff row for the selected one alone.
  useEffect(
    () =>
      repoChanged.subscribe(({ sessionId, pullRequest }) => {
        if (pullRequest) prMarks.refreshAfterWrite();
        if (sessionId !== selectedSessionId) return;
        refreshWorkStatus();
        if (pullRequest) pullRequests.refresh();
      }),
    [selectedSessionId, prMarks.refreshAfterWrite, pullRequests.refresh, refreshWorkStatus],
  );

  // A doc arriving on screen is re-read, because the watcher behind `DocsPanel`
  // only ever holds the *selected* session's files: anything written while the
  // reader was somewhere else was written unwatched. A turn ending needs no
  // rule of its own — the agent's write is exactly what the watcher sees.
  //
  // One value rather than three conditions: opening the tab, stepping to another
  // chip and switching session all put a different file in front of the reader,
  // and each wants the same read. A dirty draft is flagged rather than replaced,
  // so this cannot eat an edit, and a doc whose first read is still out is
  // skipped, which is what stops opening the tab reading the same file twice.
  const shownDoc =
    visibleTool("docs") ? `${selectedSessionId}\n${activeDocPath}` : null;
  useEffect(() => {
    if (shownDoc) refreshActiveDoc(selectedSessionId);
  }, [shownDoc]);

  // From the sidebar's own per-repo read, not a fourth git call: once a pull
  // request exists the panel is where it is acted on, and a Create PR button
  // beside it would open a duplicate.
  //
  // An *open* one, and the check is explicit now that the marks carry merged
  // ones too: a branch whose PR has landed and is being worked on again wants
  // Create PR back. Nothing else usually offers it there — a merged branch is
  // level with its base, which `handoff` reads as nothing to open — but the two
  // answer different questions and folding them cost the button in the one case
  // it was wanted.
  const sessionHasPr = markHere?.state === "OPEN";

  // What tells the git-backed views to re-read — cache keys, not counts. The
  // tree, the commit logs and the file list move at a turn's end, since what an
  // agent commits or creates mid-turn can wait for it; a working-tree diff also
  // moves as each tool finishes, which is the only kind of event that writes.
  // Keyed on every event, a 20-tool turn cost ~200 `git` spawns per view.
  const turnRevision = String(turnsEnded);
  const lastTool = useSessionDerived(selectedSession?.sessionId, lastToolResult);
  const writeRevision = `${lastTool}:${turnsEnded}`;

  // Both panel bodies are presentational, and their hooks live here for the
  // same reason: the tab row needs what they know before either tab is opened —
  // whether a PR tab exists at all, and which refresh the one shared button
  // should run.
  const changesData = useChanges(
    selectedSession?.cwd ?? "",
    baseline,
    head,
    writeRevision,
    summaryShown || visibleTool("changes"),
    busy,
  );
  // A turn that has written nothing yet shows the last turn that did, so
  // sending a question doesn't blank the diff it is asking about — nor does the
  // turn's end, whose first paint is a live preview that may predate the write.
  // A finished turn not read at all waits instead: standing the previous diff
  // in there would flash a turn the reader didn't ask about on a cold open.
  const currentEmpty = head
    ? changesData.changes?.files.length === 0
    : !changesData.changes?.files.length;
  // Frozen, so this reads once and is cached.
  const previousData = useChanges(
    selectedSession?.cwd ?? "",
    previous?.baseline ?? null,
    previous?.head ?? null,
    turnRevision,
    (summaryShown || visibleTool("changes")) && currentEmpty,
    false,
  );
  // A failed read keeps its own range, so its error isn't hidden.
  const shownChanges =
    previousData.changes && !changesData.error && currentEmpty ? previousData : changesData;

  // One button, so the tab decides what it re-reads. Subagents has nothing to
  // fetch, so it gets none rather than a button that does nothing.
  const activeTab = dock.active ?? viewTab;
  const panelRefresh =
    activeTab === "changes"
      ? { onRefresh: changesData.refresh, loading: changesData.loading }
      : activeTab === "pr"
        ? { onRefresh: pullRequests.refresh, loading: pullRequests.loading }
        : activeTab === "issue"
          ? { onRefresh: issueData.refresh, loading: issueData.loading }
          : activeTab === "docs"
            ? {
                onRefresh: () => refreshActiveDoc(selectedSessionId),
                loading: activeDoc?.body.status === "loading",
              }
            : null;

  // Same order the sidebar draws, so the walk matches the list even when the
  // sidebar is collapsed and there is nothing on screen to follow — project
  // list included, since that is what orders the groups it steps through.
  const units = useMemo(() => sessionUnits(
    searchedSessions, sidebarProjects, archivedShown ? undefined : { statusBySession, asking: sidebarAsking },
    archivedShown ? [] : spaceGroups, grouping,
  ),
  [searchedSessions, sidebarProjects, archivedShown, statusBySession, sidebarAsking, spaceGroups, grouping]);
  const ordered = useMemo(() => units.flat(), [units]);

  // Wraps downward only. Falling off the bottom returns to the newest session,
  // which is where a walk through the whole list wants to end up; the top holds
  // instead, since arriving at the oldest session by pressing *up* past the
  // newest one reads as a mistake rather than as a wrap.
  //
  // Two chords walk it at two grains. ⌘⇧ steps every row; ⌘⌥ steps `units`,
  // where a group's run is one step — so from inside a group it lands on the
  // next group, or on the row past the last one, and enters a group on its
  // first pane.
  const stepTarget = (units: SessionIndexItem[][], delta: number, current: string | null) => {
    if (units.length === 0) return;
    const from = units.findIndex((u) => u.some((i) => i.sessionId === current));
    // No selection is the empty composer — either direction enters at the top.
    const next =
      from === -1
        ? 0
        : delta > 0
          ? (from + 1) % units.length
          : Math.max(from - 1, 0);
    return units[next][0].sessionId;
  };
  // The drafts view's rows, in the order it draws them.
  const draftRows = useMemo(
    () =>
      draftRuns(sidebarDrafts, sidebarProjects).flatMap((run) => run.drafts),
    [sidebarDrafts, sidebarProjects],
  );
  const stepThrough = (units: SessionIndexItem[][], delta: number) => {
    const id = stepTarget(units, delta, selectedSessionId);
    if (id && id !== selectedSessionId) void handleSelectSessionIndexItem(id);
  };
  // Where ⌘⇧↑/↓ last landed. Neighbours are warmed only while the selection is
  // still there, so a click elsewhere lets them go and a mouse open warms none.
  const [steppedTo, setSteppedTo] = useState<string | null>(null);
  // Set while the step modifiers warmed rows and no arrow has followed yet.
  const armedRef = useRef(false);
  // The walk steps whichever view the sidebar shows.
  const stepRow = (delta: number) => {
    const rows = draftsShown
      ? draftRows.map((d) => ({ id: d.id, draft: true }))
      : ordered.map((i) => ({ id: i.sessionId, draft: false }));
    if (rows.length === 0) return;
    const from = rows.findIndex((r) => r.id === (openDraftId ?? selectedSessionId));
    const target =
      rows[from === -1 ? 0 : delta > 0 ? (from + 1) % rows.length : Math.max(from - 1, 0)];
    if (target.draft) return openDraft(target.id);
    armedRef.current = false;
    setSteppedTo(target.id);
    if (target.id !== selectedSessionId) void handleSelectSessionIndexItem(target.id);
  };
  // After a pause, so a held chord does not read every row it passes. Two
  // presses either way, wrap and top hold included.
  useEffect(() => {
    if (!steppedTo || steppedTo !== selectedSessionId) {
      setNeighbours([]);
      return;
    }
    const timer = setTimeout(() => {
      const at = ordered.findIndex((i) => i.sessionId === steppedTo);
      if (at === -1) return setNeighbours([]);
      setNeighbours(
        [1, 2, -1, -2]
          .map((d) => ordered[d > 0 ? (at + d) % ordered.length : Math.max(at + d, 0)].sessionId)
          .filter((id) => id !== steppedTo),
      );
    }, 150);
    return () => clearTimeout(timer);
    // `setNeighbours` is rebuilt every render; these are what move the set.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [steppedTo, selectedSessionId, ordered]);
  // Holding the step chords' modifiers is the reader about to walk, so the
  // rows one press away are warmed before the first arrow. Any other key under
  // them was not a walk and drops what was warmed; letting go with no arrow
  // pressed hands them back to the sweep. Skipped mid-walk, where the
  // two-either-way set above already covers it.
  const prevChord = useChord("session.prev");
  const nextChord = useChord("session.next");
  const stepKeysRef = useRef({ arm: () => {}, drop: () => {}, release: () => {} });
  stepKeysRef.current = {
    arm: () => {
      if (draftsShown || ordered.length === 0) return;
      if (steppedTo && steppedTo === selectedSessionId) return;
      const at = ordered.findIndex((i) => i.sessionId === selectedSessionId);
      armedRef.current = true;
      setNeighbours(
        at === -1
          ? [ordered[0].sessionId]
          : [ordered[(at + 1) % ordered.length], ordered[Math.max(at - 1, 0)]]
              .map((i) => i.sessionId)
              .filter((id) => id !== selectedSessionId),
      );
    },
    drop: () => {
      armedRef.current = false;
      setSteppedTo(null);
      dropNeighbours();
    },
    release: () => {
      if (!armedRef.current) return;
      armedRef.current = false;
      setNeighbours([]);
    },
  };
  useEffect(() => {
    const chords = [prevChord, nextChord].filter(
      (c): c is Chord => !!c && (c.meta || c.shift || c.alt),
    );
    if (chords.length === 0) return;
    const modifier = (e: KeyboardEvent) => ["Meta", "Control", "Shift", "Alt"].includes(e.key);
    const holds = (e: KeyboardEvent, c: Chord) =>
      (e.metaKey || e.ctrlKey) === c.meta && e.shiftKey === c.shift && e.altKey === c.alt;
    // `useHotkey`'s own match, so a step it fires is never read as another key.
    const steps = (e: KeyboardEvent, c: Chord) =>
      e.key.toLowerCase() === c.key.toLowerCase()
      || (c.alt && c.key.length === 1 && e.code === `Key${c.key.toUpperCase()}`)
      || (c.code !== undefined && e.code === c.code);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || !chords.some((c) => holds(e, c))) return;
      if (modifier(e)) return stepKeysRef.current.arm();
      if (!chords.some((c) => steps(e, c))) stepKeysRef.current.drop();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (modifier(e)) stepKeysRef.current.release();
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("keyup", onKeyUp);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("keyup", onKeyUp);
    };
  }, [prevChord, nextChord]);
  // Holding the jump modifier numbers the first ten rows; a digit under it
  // selects one. On `window` in the capture phase, ahead of every `useHotkey`:
  // those accept ⌃ as ⌘, so ⌃1 would also flip to the Chat view, and ⌥1 would
  // type "¡" into the composer. Not `useDigitHotkey`, which has no hold.
  const sidebarRows = useRef<string[] | null>(null);
  const jumpRef = useRef({ rows: (): string[] => [], go: (_id: string) => {} });
  jumpRef.current = {
    // What the sidebar shows while it is up, since a closed project hides rows
    // the order holds; the order itself while it is shut.
    rows: () =>
      draftsShown ? [] : (sidebarRows.current ?? ordered.map((i) => i.sessionId)).slice(0, 10),
    go: (id) =>
      goToSession(() => {
        if (id !== selectedSessionId) void handleSelectSessionIndexItem(id);
      }),
  };
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hide = () => {
      clearTimeout(timer);
      timer = undefined;
      showJumpBadges(null);
    };
    const modifier = (e: KeyboardEvent) => ["Meta", "Control", "Shift", "Alt"].includes(e.key);
    const onKeyDown = (e: KeyboardEvent) => {
      const mods = modsFor("session.jump");
      if (hotkeysSuspended() || !sameMods(heldMods(e), mods)) return hide();
      const slot = digitSlot(e.code);
      if (slot !== null) {
        if (registryHolder(mods, slot)) return hide();
        e.preventDefault();
        e.stopPropagation();
        // The numbers on screen, not today's order, or a row that moved while
        // the modifier was held opens a session other than the one it wears.
        const id = (jumpBadges() ?? jumpRef.current.rows())[slot];
        hide();
        if (id) jumpRef.current.go(id);
        return;
      }
      if (!modifier(e)) return hide();
      // Long enough that a quick chord never flashes the numbers.
      timer ??= setTimeout(() => showJumpBadges(jumpRef.current.rows()), 300);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (modifier(e)) hide();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    // A modifier released in another app sends no keyup here.
    window.addEventListener("blur", hide);
    return () => {
      hide();
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", hide);
    };
  }, []);
  const stepGroup = (delta: number) => stepThrough(units, delta);

  // A click on a markdown path in the transcript, which is the one route in.
  // Off the counter rather than off `docs.length`, since reopening a file that
  // is already open leaves the list unchanged and still has to bring the pane
  // forward.
  //
  // An Atom's own rail answers a link in its chat, so one opened there leaves
  // this session's pane alone.
  const lastOpened = useRef(docsOpened);
  useEffect(() => {
    const last = lastOpened.current;
    lastOpened.current = docsOpened;
    if (openIsFor(last, { opened: docsOpened, openedBy: docsOpenedBy }, (sid) => !atomSessionIds.has(sid))) showPanel("docs");
  }, [docsOpened, docsOpenedBy, atomSessionIds, showPanel]);

  // The same signal for the other half of a file link: a path that is not
  // markdown opens in the Files view, which is a whole column rather than a
  // pane, so this flips the view instead of opening one. A counter for the
  // docs panel's reason — reopening a file already on screen leaves the list
  // unchanged, so only a count of *clicks* can say the reader asked.
  const lastFileOpened = useRef(filesOpened);
  useEffect(() => {
    if (filesOpened === lastFileOpened.current) return;
    lastFileOpened.current = filesOpened;
    if (!issuesOpen) setViewTab("files");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filesOpened]);

  // An issue tag clicked in a prompt takes the column to the issues page and
  // opens the pane on it. Nothing here is per-session, and the
  // reader's place in the conversation is kept the way every other trip to this
  // page keeps it — the session stays selected and is still there on the way
  // back.
  useEffect(() => {
    // In a tab of its own, full width: the store answers at the call, where
    // a pane pick would need the active tab this once-installed closure
    // cannot see.
    setIssueOpener((issue) => {
      editIssueTabs((s) => openIssueTab(s, issue));
      if (designOpen) setDesignPlace("issues");
      else setIssuesOpen(true);
    });
    return () => setIssueOpener(null);
  }, [designOpen]);

  // A link in the transcript opens as a new tab in the session's browser and
  // opens its Browser tab where the reader last put it. On an Atom's chat that
  // is the Atom's own Browser, and the reader stays on the Atom.
  // ⌘-click, or no session to hold one, goes to the system browser.
  const linkAtom = useRef<AtomRef | null>(null);
  linkAtom.current = atomComposerKey && shownAtom ? { id: shownAtom.id, sessionId: shownAtom.sessionId } : null;
  const changeAtomDocks = useRef(atomDocks.change);
  changeAtomDocks.current = atomDocks.change;
  useEffect(() => {
    setLinkOpener((url, { external }) => {
      const route = linkRoute(linkAtom.current, selectedSessionId);
      if (route.to === "system") {
        void openUrl(url).catch(console.error);
        return;
      }
      const sessionId = route.to === "atom" ? route.atom.sessionId : route.sessionId;
      // The session is named outright: the read lands after an await, and by
      // then the reader may be on another session whose pane must stay put.
      const gen = navGen.current;
      void reachableUrl(sessionId, url).then(
        (reached) => {
          if (external) return void openUrl(reached).catch(console.error);
          void openInBrowser(sessionId, reached, true)
            .then(() => {
              trackBrowserOpen(reached);
              if (route.to === "session") return setBrowserWanted(sessionId);
              if (visibleAtom.current !== sessionId || gen !== navGen.current) return;
              changeAtomDocks.current(route.atom, showAtomLink);
            })
            .catch(() => {
              // Answered by the system browser, so the pane has nothing to say.
              clearOpenError(sessionId);
              void openUrl(reached).catch(console.error);
            });
        },
        // A failed forward has no tab to report in, and the raw URL would
        // open this Mac's port instead, so the reason goes to the composer.
        (e: unknown) => {
          if (gen === navGen.current) setError(String(e));
        },
      );
    });
    return () => setLinkOpener(null);
  }, [selectedSessionId, navGen, setError]);

  const openBrowserChat = useCallback(() => {
    setViewTab("chat");
    focusComposerOnMount();
  }, [setViewTab]);

  // What Ask sends lands as one pill in that session's composer, and the
  // composer is brought on screen to show it: the floating card over the full
  // view, Chat from the side panel.
  const fullBrowserHasCard = viewTab === "browser";
  useEffect(() => {
    setAnnotateHandler((sessionId, annotations) => {
      const active = sessionId === browserSessionId;
      void addAnnotations(active ? attachmentKey(composerKey, composerProject) : sessionId, annotations);
      if (!active) return;
      if (!fullBrowserHasCard) return openBrowserChat();
      revealFloatingComposer();
      focusComposerOnMount();
    });
    return () => setAnnotateHandler(null);
  }, [browserSessionId, composerKey, composerProject, openBrowserChat, fullBrowserHasCard]);

  // Every way of arriving at a session, so none of them can forget to leave the
  // issues page. The two sidebar buttons closed it and the chords beside them
  // did not, which made ⌘N and ⌘⇧↑/↓ look inert: they moved the selection under
  // a column still full of issues, and the change only showed up on the way
  // back. The page itself is left as it was — its filters and its scroll come
  // back with it — so this is a navigation, not a dismissal. Settings cover the
  // whole window, so they close too.
  const goToSession = (go: () => void) => {
    setAutomationPlace(false);
    setDesignOpen(false);
    closePeek();
    setSpacesOpen(false);
    setIssuesOpen(false);
    closeSettings();
    setOpenDraftId(null);
    go();
  };

  const openRailHome = () => {
    if (!designOpen) return goToSession(handleNewSession);
    setDesignOpen(false);
    setSpacesOpen(false);
    setIssuesOpen(false);
    closePeek();
    closeSettings();
  };

  const openDesign = () => {
    setAutomationPlace(false);
    if (canvasHome && !settingsOpen) return openCanvasHome();
    setDesignOpen(true);
    setDesignPlace("home");
    closePeek();
    closeSettings();
  };
  useHotkey("design.open", openDesign);

  const referencePage = (page: LocatedPage<Page>) => {
    setDesignOpen(false);
    appendToDraft(composerKey, pagePromptContext(page, activeServer));
    setSpacesOpen(false);
    setIssuesOpen(false);
    closeSettings();
    setViewTab("chat");
    focusComposerEnd();
  };
  useEffect(() => {
    if (!pagesEnabled) {
      setSpacesOpen(false);
      setPagePickerOpen(false);
      setPageOpener(null);
      return;
    }
    setPageOpener((target) => {
      setAutomationPlace(false);
      setPageRequest((previous) => ({ target, serial: (previous?.serial ?? 0) + 1 }));
      setPagePickerOpen(false);
      if (designOpen) setDesignPlace("spaces");
      else setSpacesOpen(true);
      setSettingsOpen(false);
    });
    setVideoOpener((target, title) => {
      setVideoRequest((previous) => ({ target, title, serial: (previous?.serial ?? 0) + 1 }));
      if (designOpen) setDesignPlace("spaces");
      else setSpacesOpen(true);
      setSettingsOpen(false);
    });
    return () => { setPageOpener(null); setVideoOpener(null); };
  }, [pagesEnabled, designOpen]);
  useEffect(() => {
    setPageTaskHandler(pagesEnabled ? referencePage : null);
    return () => setPageTaskHandler(null);
  // The current composer's identity selects the prompt that receives the reference.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composerKey, activeServer, pagesEnabled]);
  const startChatWithPages = (pages: LocatedPage<Page>[], instruction?: string) => goToSession(() => {
    handleNewSession();
    appendToDraft(null, [instruction, ...pages.map((page) => pagePromptContext(page, activeServer))].filter(Boolean).join("\n\n"));
    focusComposerEnd();
  });
  useEffect(() => {
    setPageChatHandler(pagesEnabled ? startChatWithPages : null);
    return () => setPageChatHandler(null);
  // The receiving server decides whether a citation carries its snapshot.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeServer, pagesEnabled]);

  const showNewTaskComposer = () => setViewTabs((prev) => ({ ...prev, [newTaskId]: "chat" }));
  const handleNewSession = (path?: string) => {
    selectCloudTask("");
    cancelPendingIssueConversation(newTaskId);
    resetSession();
    const next = newTaskProject(sidebarProjects, projectPath, selectedSession?.projectPath, path);
    if (next !== projectPath || path) handleSelectProject(next);
    showNewTaskComposer();
  };

  useEffect(() => openCloudTask.subscribe(id => goToSession(() => {
    resetSession();
    showNewTaskComposer();
    selectCloudTask(id);
  })));

  // Back and forward over pages and sessions. Every move is recorded off what
  // ends up on screen, so no route in has to remember to; a step marks where
  // it is going so its own arrival is not recorded as a new visit.
  // A lent selection is recorded as the Tasks page's own, or the frame between
  // leaving the Atoms page and the loan coming back would file a visit to the
  // lent task that the Tasks page never showed.
  const loan = selectionLoan.current;
  const codingSession = loan && loan.task === selectedSessionId ? loan.from.session : selectedSessionId;
  const codingPlace: PagePlace = atomsOpen ? { page: "atoms", sessionId: codingSession } : {
    page: automationsOpen ? "automations" : codingSpacesOpen ? "spaces" : codingIssuesOpen ? "issues" : "tasks",
    sessionId: codingSession,
  };
  const pagePlace: PagePlace = !designOpen ? codingPlace
    : canvasHome ? { page: "canvas", location: canvasLibrary.scope, file: canvasLibrary.active ?? null }
    : { page: spacesOpen ? "design-spaces" : "design-issues" };
  const place: Place = !settingsOpen ? pagePlace : settingsTab === "profile"
    ? { page: "profile", returnTo: pagePlace }
    : { page: "settings", tab: settingsTab, returnTo: pagePlace };
  const [navHistory, setNavHistory] = useState<NavHistory>(() => ({ stack: [place], index: 0 }));
  const arrivingRef = useRef<string | null>(null);
  const hereKey = placeKey(place);
  useEffect(() => {
    if (arrivingRef.current === hereKey) {
      arrivingRef.current = null;
      return;
    }
    arrivingRef.current = null;
    setNavHistory((h) => visitPlace(h, place));
  // `place` is rebuilt every render; its key is the whole of what it says.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hereKey]);
  const placeUsable = (p: Place) => {
    if (p.page === "spaces" || p.page === "design-spaces") return pagesEnabled;
    if (p.page === "canvas") {
      const { project, folder } = p.location;
      if (project && !spaceProjects.some((item) => item.path === project)) return false;
      const inventory = canvasLibrary.libraries[project];
      if (folder && inventory && !inventory.folders.includes(folder)) return false;
      const file = p.file;
      if (!file) return true;
      return spaceProjects.some((item) => item.path === file.project) &&
        !!canvasLibrary.libraries[file.project]?.canvases.some((item) =>
          !item.archived && item.folder === file.folder && item.name === file.name);
    }
    return p.page !== "tasks" || !p.sessionId || sessionIndexItems.some((i) => i.sessionId === p.sessionId);
  };
  // On the Atoms page Back and Forward step the lit tab's own trail first, and
  // past either end the app's, which holds the whole page as one place.
  const atomsStep = (delta: -1 | 1) =>
    atomsOpen && !settingsOpen ? stepAtomsTab(atomsTabs, delta, atomsViewUsable) : null;
  const goHistory = (delta: -1 | 1) => {
    const inPage = atomsStep(delta);
    if (inPage) {
      clearBoardSelection();
      editAtomsTabs(() => inPage.state);
      return;
    }
    const next = stepHistory(navHistory, delta, placeUsable);
    if (!next) return;
    const target = next.place;
    arrivingRef.current = placeKey(target);
    setNavHistory(next.history);
    closePeek();
    if (target.page === "settings" || target.page === "profile") {
      setSettingsTab(target.page === "profile" ? "profile" : target.tab);
      setSettingsOpen(true);
    } else closeSettings();
    const page = target.page === "settings" || target.page === "profile" ? target.returnTo : target;
    setFullPage(page.page === "automations" || page.page === "atoms" ? page.page : null);
    if (page.page === "canvas" || page.page === "design-spaces" || page.page === "design-issues") {
      setDesignOpen(true);
      setDesignPlace(page.page === "canvas" ? "home" : page.page === "design-spaces" ? "spaces" : "issues");
      if (page.page === "canvas") {
        setCanvasHomeVisit((n) => n + 1);
        canvasLibrary.setLocation(page.location);
        if (page.file) canvasLibrary.open(page.file);
        else canvasLibrary.select(null);
      }
      return;
    }
    setDesignOpen(false);
    setSpacesOpen(page.page === "spaces");
    setIssuesOpen(page.page === "issues");
    if (page.page === "atoms") return;
    if (page.page !== "tasks" || page.sessionId === selectedSessionId) return;
    if (returnsToLoan(selectionLoan.current, selectedSessionId, page.sessionId)) return;
    setOpenDraftId(null);
    if (page.sessionId) void selectAndLeaveCrew(page.sessionId);
    else handleNewSession();
  };
  const canBack = atomsStep(-1) !== null || stepHistory(navHistory, -1, placeUsable) !== null;
  const canForward = atomsStep(1) !== null || stepHistory(navHistory, 1, placeUsable) !== null;
  useHotkey("nav.back", () => goHistory(-1), { enabled: canBack });
  useHotkey("nav.forward", () => goHistory(1), { enabled: canForward });

  /// The new-task composer, carrying a draft's text and picks.
  const openDraft = (id: string) => {
    const draft = getDraft(id);
    if (!draft) return;
    goToSession(() => {
      restoreDraftControls(draft);
      showNewTaskComposer();
      writeDraft(draftKey(id), draft.prompt);
      setOpenDraftId(id);
    });
  };

  /// Moves the whole window to another space. The screen catches up in the
  /// effect below, which answers for every way membership can change and not
  /// only for this one.
  ///
  /// Notices go here rather than there: a card raised before the switch names a
  /// session the reader has just put away, and clicking it would open that
  /// transcript. They are transient anyway, so dropping one costs a glance at
  /// something the sidebar still marks.
  ///
  /// Kept only where the session can be *shown* to belong here — `allowedInSpace`,
  /// the same reading `announce` makes, since a card and a banner say the same
  /// sentence. A settled session is in neither list the moment the reader is on
  /// the live one, so matching on the index alone kept exactly the cards nobody
  /// could account for.
  const changeSpace = (next: string | null) => {
    setStoredSpace(next);
    for (const notice of getNotices()) {
      const path =
        sessionIndexItems.find((i) => i.sessionId === notice.sessionId)?.projectPath ??
        sessions.find((s) => s.sessionId === notice.sessionId)?.projectPath ??
        null;
      if (!allowedInSpace(projects, next, path)) {
        dismissNotice(notice.sessionId, notice.kind);
      }
    }
  };

  /// Opens a session named by a notice or a banner, which can be in any project.
  /// Outside the space, the space effect below closes it instead.
  const openFromNotice = async (sessionId: string) => {
    setDesignOpen(false);
    await handleSelectSessionIndexItem(sessionId);
  };

  /// A session's index entry from the loaded side, else from the backend: the
  /// sidebar holds one side of the settled split, and a notice can name a
  /// session on the other.
  const indexItem = async (id: string) =>
    sessionIndexItems.find((i) => i.sessionId === id) ??
    (await invoke<SessionIndexItem | null>("session_index_item", { sessionId: id }).catch(
      () => null,
    ));

  const openAutomationSession = async (id: string, server: string) => {
    noteSession(id, server);
    const item = await indexItem(id);
    if (!item) return setError("This session is no longer available.");
    if (!sessionInSpace(projects, space, item.projectPath)) {
      changeSpace(projects.find(p => p.path === item.projectPath)?.space ?? null);
    }
    goToSession(() => {
      leaveCrew();
      setViewTabs(tabs => ({ ...tabs, [id]: "chat" }));
      void openFromNotice(id);
    });
  };

  const inspectManaged = (id: string) => {
    const owner = previewUI?.threadDock.inspect(id);
    if (!owner) return false;
    goToSession(() => {
      void selectAndLeaveCrew(owner);
      showPanel("threads", owner);
    });
    return true;
  };

  /// A notice or banner click. A hidden session is drawn in its parent's crew,
  /// so it opens the parent — where the parent still exists.
  const openNotice = async (id: string) => {
    if (inspectManaged(id)) return;
    if (previewUI?.isAtom(id)) return selectAndLeaveCrew(id);
    // Claimed by bumping before the lookups, so any move landing during them —
    // a click, a second notice — wins and this gives up.
    const nav = ++navGen.current;
    const isAtom = (sessionId: string) => atoms.inventory?.atoms.find((a) => a.sessionId === sessionId);
    const direct = isAtom(id);
    const item = direct ? null : await indexItem(id);
    const parent = item?.hidden && item.parentSessionId ? await indexItem(item.parentSessionId) : null;
    if (nav !== navGen.current) return;
    const target = parent?.sessionId ?? id;
    // An Atom's chat lives on its page, never in the Tasks view. A hidden child
    // of one goes there too: the page's "Waiting on you" strip is where it shows.
    const atom = direct ?? isAtom(target);
    if (atom) {
      pickAtom(atom.id);
      openAtoms();
      return;
    }
    await openFromNotice(target);
  };

  const activateNotice = (id: string) => {
    if (!takeCloudNotice(id)) goToSession(() => void openNotice(id));
  };
  // A ref, since the listener is registered once and the handler reads state.
  const openFromNoticeRef = useRef(activateNotice);
  openFromNoticeRef.current = activateNotice;
  // The reader clicked a desktop banner. Rust has already raised the window.
  useEffect(() => {
    const unlisten = listen<string>("notification_activated", (event) => {
      openFromNoticeRef.current(event.payload);
    });
    return () => void unlisten.then((f) => f());
  }, []);

  /// Declares a space, and reports it only where one is actually made.
  ///
  /// The check is duplicated outside the updater rather than read from inside
  /// it, and that is the point: React may call an updater twice, so a report in
  /// there would count one space as two. Judged against `spaces`, the union —
  /// re-declaring a name some project already carries as a tag is not a new
  /// space to the reader, whatever the declared half of the list says.
  const createSpace = (name: string, appearance: ProfileAppearance) => {
    if (!spaces.includes(name)) setProfileAppearance(name, appearance);
    setDeclaredSpaces((prev) => (prev.includes(name) ? prev : [...prev, name]));
    if (!spaces.includes(name)) trackFeature("space_created");
  };

  /// Steps a space one place in the order the switcher walks.
  ///
  /// The **whole** list goes down, not the declared half of it: order is the
  /// declared list, and a space carried only by a project's tag has no place in
  /// it yet — so a name is declared here on the way past, which is the only way
  /// it can have somewhere to be moved to. Membership is untouched either way,
  /// since the tag on the project is what records that.
  const moveSpaceBy = (name: string, delta: number) =>
    setDeclaredSpaces(moveSpace(spaces, name, delta));

  /// Renames a space wherever it is written down: every project carrying the
  /// tag, the declared list, and the reader's own pick.
  ///
  /// The tags move first and in **one** call, and the local record follows only
  /// once that lands. A loop of writes with the record updated up front left
  /// half-renamed tags beside a list claiming the rename was done, which is a
  /// disagreement nothing on screen could explain.
  const renameSpace = async (from: string, to: string) => {
    if (!(await retagSpace(from, to))) return;
    setDeclaredSpaces((prev) => [...new Set(prev.map((s) => (s === from ? to : s)))]);
    setProfileAppearances((prev) => moveProfileAppearance(prev, from, to));
    // Groups are filed by the space's name, so they follow it — left tagged
    // with the old one they would vanish, and come back under a later space
    // that happened to take the name.
    setGroups((prev) => prev.map((g) => (g.space === from ? { ...g, space: to } : g)));
    if (storedSpace === from) setStoredSpace(to);
  };

  /// Removes a space and files its projects under none. The projects and their
  /// sessions are untouched — a space is a way of looking at them, so losing one
  /// costs the view and never the work.
  const removeSpace = async (name: string) => {
    if (!(await retagSpace(name, null))) return;
    setDeclaredSpaces((prev) => prev.filter((s) => s !== name));
    setProfileAppearances((prev) => moveProfileAppearance(prev, name, null));
    // Its groups go where its projects go: under none, which is every project.
    setGroups((prev) => prev.map((g) => (g.space === name ? { ...g, space: null } : g)));
    if (storedSpace === name) changeSpace(null);
  };

  /// Keeps what is *on screen* inside the active space — the composer's project
  /// and the open transcript, neither of which the sidebar's filtering reaches.
  ///
  /// An effect rather than three lines inside the switcher, because switching
  /// is not the only way a session leaves the space it was in: filing a project
  /// into another space or detaching it moves the same boundary, and a stale
  /// notification opening a session moves the reader across it. Written as
  /// "what is showing must be in the space" rather than as a list of the ways
  /// it stops being, each of which was its own bug.
  ///
  /// The project is judged first and independently: a space holding nothing is
  /// an ordinary state, and clearing the pick there is what stops the composer
  /// starting a task in a project the reader can no longer see.
  ///
  /// A session whose project neither the index nor the loaded snapshot can name
  /// is left alone. That is "we cannot tell", not "it is elsewhere", and
  /// closing a transcript on a guess is worse than drawing one a moment longer.
  ///
  /// **Layout, not effect**: an ordinary effect runs after the browser paints,
  /// so the switch drew one frame of the transcript being switched away from.
  /// A frame is nothing to a reader who chose to switch and everything to the
  /// room watching them share the screen, which is the whole reason spaces
  /// exist. The body is two array scans, which is what makes blocking paint on
  /// it affordable.
  useLayoutEffect(() => {
    if (projectPath && !spaceProjects.some((p) => p.path === projectPath)) {
      handleSelectProject(sidebarProjects.length ? preferredPath(sidebarProjects[0]) : null);
    }

    if (!selectedSessionId) return;
    const openPath =
      selectedSession?.projectPath ??
      sessionIndexItems.find((i) => i.sessionId === selectedSessionId)?.projectPath;
    if (openPath && !sessionInSpace(projects, space, openPath)) {
      goToSession(handleNewSession);
    }
    // The membership question and its two answers. `handleSelectProject` and
    // `handleNewSession` are rebuilt every render, so listing them would run
    // this on every one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [space, projects, spaceProjects, sidebarProjects, projectPath, selectedSessionId, selectedSession, sessionIndexItems]);

  /// Leaves the issues page for the empty composer, with the issue tagged in
  /// the draft.
  ///
  /// The tag alone is the whole handoff: `expand_tags` resolves it out of the
  /// prompt text on send, so nothing is linked here. It lands in the composer
  /// rather than starting a session, which is what leaves the project, the
  /// model and the harness still to be picked.
  const workOnIssue = (issue: { identifier: string; title: string }) => {
    goToSession(handleNewSession);
    // The same two things the `#` picker's own pick does, and the draft reads
    // as prose without either. **The title is remembered**, since nothing
    // closes an issue tag and the chip cannot find its end otherwise — so the
    // Linear tag chipped as the bare identifier with its title left beside it
    // in plain text. **And a space follows it**, since a chip only forms once
    // the caret has left the word: dropped straight in, the caret sat at the
    // tag's end and the whole run stayed drawn as raw text.
    rememberIssueTitle(issue.identifier, issue.title);
    appendToDraft(null, issueTag(issue.identifier, issue.title));
    // A space after it, which `appendToDraft` trims off — its rule is
    // dictation's, where whatever the model padded its words with is noise. A
    // tag wants one: a chip only forms once the caret has left the word, so
    // without it the whole run stayed drawn as raw text.
    writeDraft(null, `${readDraft(null)} `);
    focusComposerEnd();
  };

  /// Settles every chat a project's menu named, with one celebration for the
  /// lot. No worktree offers: asking once per chat would bury the screen, and
  /// each tree is still offered from its own row's Settle.
  const archiveChats = async (ids: string[]) => {
    const settled = await Promise.all(ids.map((id) => setSessionFlags(id, { archived: true })));
    if (!settled.some(Boolean)) return;
    playCelebration();
    if (!selectedSessionId || !ids.includes(selectedSessionId)) return;
    // Settled from its own view on the Atoms page, the tab turns to its Atom,
    // or the Inbox, in the same entry; the lent selection goes back to the
    // Tasks page with it.
    if (atomsOpen && atomsView.kind === "task" && atomsView.sessionId === selectedSessionId) {
      const atomId = atomOfView(atomsView);
      editAtomsTabs((s) => settleAtoms(s, atomId ? { kind: "atom", atomId } : ATOMS_INBOX));
      return;
    }
    goToSession(handleNewSession);
  };

  /// Writes a session's settled or pinned flag and takes the sidebar wherever
  /// that write left the row.
  ///
  /// One function because there are two ways to unsettle — the sidebar row's
  /// menu and the composer's own bar — and they have to land in the same place.
  /// The bar reached `setSessionFlags` directly at first, which wrote the flag
  /// and nothing else: the row left the settled list it was drawn from, the
  /// view stayed settled, and the session the reader had just taken back was
  /// nowhere on screen.
  const handleSetSessionFlags = async (
    sessionId: string,
    flags: { archived?: boolean; pinned?: boolean; aside?: boolean },
  ) => {
    // Everything below describes a move the index has made. A failed write —
    // or one naming a session that is no longer there — has moved nothing, so
    // it gets no celebration, no worktree offer, and no navigation: the row is
    // still where it was, and `setSessionFlags` has already put the reason on
    // screen.
    if (!(await setSessionFlags(sessionId, flags))) return;

    if (flags.archived === true) {
      playCelebration();

      // Settling is the reader saying this work is done, which is the
      // one moment the worktree behind it is provably spare. Asked
      // after the flag write lands, so the question is about a task
      // that is already settled rather than a condition of settling it.
      const item = sessionIndexItems.find((i) => i.sessionId === sessionId);
      if (item?.worktreeName) {
        void askAboutWorktree(sessionId, item.worktreeName, item.title, "notice");
      }
    }
    // Settling the open session leaves nothing to look at but the
    // unsettle bar, so it goes back to the empty composer instead.
    if (flags.archived === true && sessionId === selectedSessionId) {
      goToSession(handleNewSession);
    } else if (flags.archived === false) {
      // Unsettling is the reader saying they found what they came for, so the
      // query that found it has done its job — and left standing it would hide
      // the row they just acted on, since the list it lands in is filtered too.
      setSearch("");
      setSearchOpen(false);

      // The row has just left whichever list it was drawn from, so follow it to
      // the one it landed in and keep it selected — from the sidebar's menu the
      // reader pressed that row, and from the composer's bar they are reading
      // its transcript. Either way, losing it is losing the thing they acted on.
      //
      // Unconditional, and after the write. Unconditional because the guard it
      // replaces read `showArchived` from a closure captured before the await,
      // so a reader who opened the settled view while the write was in flight
      // was left in it with the row gone; setting a boolean to the value it
      // already holds costs nothing. After, because the flip is what triggers
      // the list refetch, and a refetch racing a write still in flight answers
      // from an index that has not moved yet.
      setShowArchived(false);
      goToSession(() => void handleSelectSessionIndexItem(sessionId));
    }
  };

  const toggleSidebar = () => {
    closePeek();
    setCollapsed((prev) => !prev);
  };
  useHotkey("sidebar.toggle", toggleSidebar);
  // Full-window pages suspend the shell shortcuts and share the same sidebar switch.
  useHotkey("sidebar.toggle", toggleSidebar, { enabled: !profileOpen && (spacesOpen || canvasHome || settingsOpen || atomChatOpen), page: true });
  // Takes the sidebar with it: the field lives there, and a chord that opened a
  // search nobody can see would be worse than no chord. `autoFocus` covers the
  // field this press mounts; the select covers the one already on screen, which
  // is also what makes ⌘F on a query a replace rather than an append.
  useHotkey("search", () => {
    if (issuesOpen) return searchIssues();
    if (previewUI) return setCommandMenu("All");
    setCollapsed(false);
    setSearchOpen(true);
    document.querySelector<HTMLInputElement>(`#${SEARCH_INPUT_ID}`)?.select();
  });
  useHotkey("session.new", () => issuesOpen ? newIssue() : openRailHome());
  // Steps the composer's project picker, and only while that picker is on
  // screen: it is drawn for a new task alone, and `enabled` unregisters rather
  // than no-opping, so a session's composer doesn't have ⌘⌥P eaten from it.
  // Wraps, since one key with a clamp dead-ends on the last project with no way
  // back. Nothing picked yet finds no index and lands on the first, which is
  // also the answer for a project detached out from under the pick.
  useHotkey(
    "project.next",
    () => {
      const current = groupFor(sidebarProjects, projectPath);
      const index = current ? sidebarProjects.indexOf(current) : -1;
      const next = sidebarProjects[(index + 1) % sidebarProjects.length];
      if (next) handleSelectProject(preferredPath(next));
    },
    {
      // The chord steps exactly what the picker draws, which under a space is
      // that space's projects — a chord landing on one the menu never offered
      // is a session started somewhere the reader cannot see.
      enabled: !selectedSessionId && !issuesOpen && sidebarProjects.length > 1,
    },
  );
  // ⌘⇧ rather than plain ⌘: the composer is focused most of the time, where
  // ⌘↑/↓ is the webview's own jump-to-start/end of the input.
  useHotkey("session.prev", () => goToSession(() => stepRow(-1)));
  useHotkey("session.next", () => goToSession(() => stepRow(1)));
  useHotkey("group.prev", () => goToSession(() => stepGroup(-1)));
  useHotkey("group.next", () => goToSession(() => stepGroup(1)));
  // ⌘⌥ digits, the bare ⌘ digits being the view tabs' below. Not ⌘⇧, which
  // macOS spends on screenshots for exactly these digits. Bound only while a
  // grid is *on screen*: with none ⌘⌥1 has nothing to point at and must not eat the key,
  // and under the Diff tab or the issues page ⌘W would close a pane the
  // reader cannot see.
  const gridShown = !!mainGroup && !issuesOpen && viewTab === "chat";
  const paneIds = mainGroup ? paneOrder(mainGroup) : [];
  // Keyboard focus moves with the pane. A click moves it by itself, but a
  // chord left it on whatever the old pane held — a link, a subagent control
  // — and Enter there then acted through the *selected* session, since every
  // opener resolves ownership from the selection. The composer is where the
  // reader's next keystroke belongs anyway.
  const focusPane = (n: number) => {
    const id = paneIds[n - 1];
    if (!id) return;
    void handleSelectSessionIndexItem(id);
    focusComposer();
  };
  // Nine digits, so a tenth pane has no chord — it still takes a click.
  useDigitHotkey("pane.focus", (slot) => focusPane(slot + 1), { enabled: gridShown });
  // ⌘W closes the innermost thing the main column has open, which is what it
  // means in every editor and browser this app is read beside. The views are
  // mutually exclusive, so the chain is an ordering rather than an
  // arbitration — bar the last arm, which is the reader on Chat with the
  // browser beside it in the panel and no grid to close a pane out of.
  const closeBrowserTab = () => {
    // A blank tab has no browser behind it, so it is dropped rather than
    // closed — and it is what the reader is looking at while it is up.
    if (blankTabs.active !== null) return closeBlankTab(browserSessionId, blankTabs.active);
    const open = browserTabs?.find((tab) => tab.active);
    if (open) void closeTab(browserSessionId, open.id);
  };
  // `viewTab` is per session and the issues page does not clear it, so a
  // reader who opened Issues from the Files view still has `activeFile`
  // naming a tab in a view nobody can see — and ⌘W there closed it silently.
  // Every other arm already carries the guard: `fullBrowserOpen` and
  // `gridShown` both hold `!issuesOpen`, and `panelShown` is the pane the
  // page hides.
  const fileShown = !issuesOpen && viewTab === "files" && !!activeFile;
  const issueTabClosable = issuesOpen && !spacesOpen && issueTabs.tabs.length > 1;
  const rowTabOnScreen =
    fullBrowserOpen || (!issuesOpen && !!selectedSessionId && viewTab !== "chat");
  // On the Atoms page ⌘W closes what is lit, then the Atoms tab itself, as a
  // browser's does; the last tab stays. On an Atom's chat the Atom's views
  // close here and its Browser in `AtomTools`, whose gate never holds while a
  // view is up, so one press closes one thing.
  const atomsTabClosable = atomsOpen && !settingsOpen && atomsTabs.tabs.length > 1;
  const atomTaskClosable = atomsTabClosable && !boardShown && atomsView.kind === "task";
  const atomFullClosable = atomChatOpen && !settingsOpen && (atomFullView || boardShown || newTabShown);
  useHotkey("tab.close", () => {
    // The New tab is the tab itself, as in a browser: one press closes it.
    if (newTabShown) return atomsTabClosable ? closeAtomsTab(atomsTabs.active) : undefined;
    if (!closeActiveTab() && atomsTabClosable) closeAtomsTab(atomsTabs.active);
  }, { enabled: atomFullClosable, page: true });
  const browserCloseTarget = (fullBrowserOpen || visibleTool("browser")) && (pendingBrowserTab || !!hasBrowserTabs);
  const closeTabOrPane = () => {
    if (issueTabClosable) return editIssueTabs((s) => closeIssueTab(s, s.active));
    // The task's own Browser and view tabs close first, as in the Tasks view;
    // past them, ⌘W closes its Atoms tab.
    if (atomTaskClosable && !browserCloseTarget && !rowTabOnScreen && !fileShown) {
      return closeAtomsTab(atomsTabs.active);
    }
    // The row's own close, so the chord lands where the cross would — and
    // reaches the Files and Diff tabs themselves once nothing is open in them.
    if (rowTabOnScreen && closeActiveTab()) return;
    if (!selectedSessionId) return closeBrowserTab();
    if (fileShown && activeFile) return closeFile(selectedSessionId, activeFile);
    if (fullBrowserOpen) return closeBrowserTab();
    if (gridShown) return closeSessionPane(selectedSessionId);
    if (visibleTool("browser")) closeBrowserTab();
  };
  // Bound only where it has something to close: `useHotkey` claims every chord
  // it matches, and a ⌘W that eats the key and does nothing is worse than one
  // the app never had.
  const hasCloseTarget =
    issueTabClosable ||
    atomTaskClosable ||
    rowTabOnScreen ||
    fileShown ||
    browserCloseTarget ||
    gridShown;
  useHotkey("tab.close", closeTabOrPane, { enabled: hasCloseTarget });
  // ⌘E for the right pane against ⌘B for the left.
  //
  useHotkey("panel.side", () => setPanelSide((s) => s === "left" ? "right" : "left"), { enabled: issuesOpen });
  // Bound only where a crew could be drawn, since `useHotkey` claims a chord it
  // is listening for — unbound elsewhere, ⌘⇧C stays free for whatever the
  // reader rebinds onto it rather than being swallowed by a column that has
  // nowhere to appear.
  useHotkey("crew.toggle", toggleCrew, { enabled: crewAvailable });
  // ⌘R re-reads whatever the panel is showing — the same one button in the tab
  // row, so the chord means "refresh this" and never "refresh a specific
  // thing". `panelRefresh` is null on Subagents, which has nothing to fetch,
  // and the pane being closed is a no-op: refreshing something invisible is
  // work with no way to see it land, and both panel hooks pause their reads
  // there anyway.
  //
  // Safe to take despite being the webview's reload, because `useHotkey` claims
  // every chord it matches — and the app has no Reload menu item, which on
  // macOS would swallow the key before the webview ever saw it.
  //
  // The browser reloads its page. A press inside the page never gets here —
  // Chromium has the key, and cef.rs reloads there.
  const browserShown = fullBrowserOpen || visibleTool("browser");
  useHotkey("panel.refresh", () => {
    // "Re-read what I am looking at", the same rule the session case follows:
    // the pane wins where one is open, and the list has it otherwise.
    if (issuesOpen) return refreshIssues();
    if (browserShown) {
      if (!pendingBrowserTab && browserTabs?.some((tab) => tab.active)) {
        void navigate(browserSessionId, "reload");
      }
      return;
    }
    panelRefresh?.onRefresh();
  });
  // ⌘⇧← / ⌘⇧→ step the browser's strip, clamped like every other subtab row.
  // The pending tab sits at the end of it, which is where the strip draws it.
  const stepBrowserTab = (delta: number) => {
    if (!browserTabs) return;
    const from = pendingBrowserTab ? browserTabs.length : browserTabs.findIndex((tab) => tab.active);
    const next = browserTabs[from + delta];
    if (!next) return;
    if (pendingBrowserTab) setPendingTab(browserSessionId, false);
    if (!next.active) void activateTab(browserSessionId, next.id);
  };
  // The Diff view and an open file step their own strip on this chord, and the
  // main column's row wins over a browser sitting beside it in the panel.
  const browserStep = { enabled: browserShown && viewTab !== "changes" && !fileShown, skipInTextField: true };
  useHotkey("subtab.prev", () => stepBrowserTab(-1), browserStep);
  useHotkey("subtab.next", () => stepBrowserTab(1), browserStep);
  // ⌘T lives in `ViewTabs`: a new tab from anywhere the row is drawn.
  // ⌘S writes the doc on screen. Unregistered rather than a no-op off that tab:
  // `useHotkey` claims every chord it matches, and ⌘S is the browser's own save
  // — left bound everywhere it would eat the key from nothing at all.
  useHotkey("doc.save", () => saveActiveDoc(selectedSessionId), {
    enabled: visibleTool("docs"),
  });
  // The same ⌘S on any composer, wherever the docs tab is not the one taking it.
  // Off Chat the composer is hidden, so there is nothing on screen to save.
  useHotkey("composer.draft", () => void saveAsDraft(), {
    enabled: !issuesOpen && viewTab === "chat" && !visibleTool("docs"),
  });
  // ⌘1–⌘9 live in `ViewTabs`, which is drawn only where there is a row to
  // switch, so the issues page and a new task need no guard of their own.
  useHotkey("settings", () => openSettings());
  // No notice on landing: the whole window changing is the answer.
  useHotkey("theme.next", cycleTheme);
  useHotkey("mode.toggle", toggleMode);
  useHotkey("zoom.in", () => stepZoom(1));
  useHotkey("zoom.out", () => stepZoom(-1));
  useHotkey("zoom.reset", () => stepZoom(0));
  // Both only mean anything before a session exists — the agent *is* the child
  // process and the worktree is where it starts — so they are unregistered
  // rather than no-ops there. `useHotkey` claims every chord it matches, and
  // ⌘⇧T is reopen-closed-tab in a webview: left bound on a session that cannot
  // use it, it would eat the key and do nothing.
  const composingNewSession = !selectedSessionId && !issuesOpen;
  // Steps the picker's own row in its own order, rather than toggling between
  // two — a toggle written when there were two silently never reached pi.
  const enabledAgents = useEnabledAgents(activeServer);
  const atomAgents = useEnabledAgents(LOCAL);
  useHotkey("harness.next", () => setHarness(nextHarness(harness, enabledAgents)), {
    enabled: composingNewSession,
  });
  // A new session never starts on an agent the reader switched off. Only the
  // composer moves: a session already on one keeps it.
  useEffect(() => {
    if (composingNewSession && !enabledAgents.includes(harness)) setHarness(enabledAgents[0]);
  }, [composingNewSession, enabledAgents, harness, setHarness]);
  useHotkey("worktree.toggle", () => setUseWorktree((v) => !v), {
    // A worktree has nothing to fork from until a project is picked, which is
    // the same condition the toggle itself is drawn under.
    enabled: composingNewSession && projectPath !== null && !pendingBranch && !cloud.state,
  });
  // No accelerator: Shift+Tab on its own, and the model gets it because the
  // model is the pick reached for most often. The CLI spends this chord on
  // permission mode, which in practice gets set once and left.
  //
  // Cycles rather than opening the picker, which is what makes it worth a
  // chord at all: a menu that then wants arrows and Enter is three keys to do
  // what the trigger does in one click. Sane only because the cycle is the
  // reader's own shortlist, so a wrong landing is one more press away from
  // right. Leaves each model's own remembered effort alone, same as picking it
  // from the menu.
  //
  // `cycledModels` is the picker's own list, and sharing it is what keeps the
  // chord honest: it must never land on a model the menu doesn't draw.
  useHotkey("model.next", () => {
    const cycle = cycledModels(models, harness, modelId);
    if (cycle.length < 2) return;
    const index = cycle.findIndex((m) => m.id === modelId);
    const next = cycle[(index + 1) % cycle.length];
    handleModelChange(next.id, null);
  }, { enabled: !issuesOpen && !harness.startsWith("acp:") && !lockedMidTurn(harness, "model", busy) });
  // ⌘⇧E for effort, beside ⌘E for the right pane — near enough to remember and
  // no collision, since `useHotkey` matches Shift exactly and neither listener
  // answers the other's chord. No `code`: that option is for a chord whose
  // character *changes* under Shift, and Shift+E is still an E — the matcher
  // lowercases both sides.
  useHotkey("effort.next", () => {
    const next = nextEffort(models.find((m) => m.id === modelId), effort);
    if (next) handleModelChange(modelId, next);
  }, { enabled: !issuesOpen && !harness.startsWith("acp:") && !lockedMidTurn(harness, "effort", busy) });
  // Shares ⌘⇧F with `issues.search`, which is the one documented pair in
  // `SHARED_CHORDS`: that binding is enabled only while the issues page is up
  // and this one only while it is not, so the chord belongs to whichever is on
  // screen. Gated on `offersFast` rather than on the harness, the same question
  // the switch in the picker asks — a chord that toggled a setting no control
  // shows, on a model that would ignore it, is a key that silently changes the
  // index and nothing else.
  useHotkey(
    "composer.fast",
    () => setFast(!fast),
    {
      enabled:
        !issuesOpen &&
        !lockedMidTurn(harness, "fast", busy) &&
        offersFast(harness, models.find((m) => m.id === modelId)),
    },
  );
  // Opens, and does nothing where the page is already up — the same answer the
  // sidebar row gives, since that is the only other route in. Not a toggle:
  // nothing on that page opens the pane either (⌘E closes only there), and a
  // chord that closed it would have to pick somewhere to land, which is the
  // guess `goToSession` exists so nothing has to make.
  const openSpaces = () => {
    setAutomationPlace(false);
    closePeek();
    setPagePickerOpen(false);
    closeSettings();
    if (designOpen) setDesignPlace("spaces");
    else setSpacesOpen(true);
  };
  useHotkey("spaces.open", openSpaces, { enabled: pagesEnabled });
  // A serial rather than an event: Spaces mounts on first open, after the
  // chord that opened it, so an event fired now would land on nothing.
  const [pageCreateSerial, setPageCreateSerial] = useState(0);
  useHotkey("page.new", () => {
    openSpaces();
    setPageCreateSerial((serial) => serial + 1);
  }, { enabled: pagesEnabled });
  // Leaves Spaces too: it covers the sheet, so the page would open behind it.
  const openIssues = () => {
    setAutomationPlace(false);
    closePeek();
    closeSettings();
    if (designOpen) setDesignPlace("issues");
    else { setSpacesOpen(false); setIssuesOpen(true); }
  };
  useHotkey("issues.open", openIssues);
  const openAutomations = () => {
    closeSettings();
    closePeek();
    setDesignOpen(false);
    setSpacesOpen(false);
    setIssuesOpen(false);
    setAutomationPlace(true);
  };
  useHotkey("automations.open", openAutomations);
  const [automationPrefill, setAutomationPrefill] = useState<(AutomationPrefill & { server: string }) | null>(null);
  // Leaving the page drops it, or the next visit would reopen the editor.
  useEffect(() => {
    if (!automationsOpen) setAutomationPrefill(null);
  }, [automationsOpen]);
  /// "Automate this session": Automations, with the editor filled in from the session.
  const automateSession = async (id: string) => {
    const item = await indexItem(id);
    if (!item) return setError("This session is no longer available.");
    setAutomationPrefill({
      sessionId: id,
      server: serverOfPath(item.cwd),
      spec: automationFromSession(item, displayPath(item.projectPath)),
    });
    openAutomations();
  };
  /// The Atoms page as its lit tab left it; from the page itself, that tab
  /// goes to the Board's Inbox, the page's base.
  const openAtoms = () => {
    if ((previewUI && !boardRoute) || (atomsOpen && !settingsOpen)) goAtoms(ATOMS_INBOX);
    closeSettings();
    closePeek();
    setDesignOpen(false);
    setSpacesOpen(false);
    setIssuesOpen(false);
    setFullPage("atoms");
  };
  useHotkey("atoms.open", openAtoms);
  // Docked beside the content unless ⌘B put it away or Spaces, which brings
  // a sidebar of its own, holds the sheet.
  const sidebarMode = !collapsed && !spacesOpen ? "docked" : "hidden";
  const fullscreen = useFullscreen();
  useGlass(fullscreen);

  // The session on screen, whether or not its transcript has landed. A session
  // just selected is not in memory for the round trip that reads it, and
  // `selectedSession` is null for exactly that window — so every arrangement
  // gated on it, the centred composer, the view tabs and the right pane, was
  // torn down at the click and rebuilt when the read answered. In the main
  // column that read as the switch; beside a crew it was the anchor, the pane
  // and the column remounting under rows that had not moved, and only ever on
  // a row's first open (DRA-274). The index carries what the layout needs of
  // it meanwhile. The transcript still waits on the snapshot, and draws an
  // empty pane until it lands rather than a different screen.
  const shownSession =
    selectedSession ?? sessionIndexItems.find((i) => i.sessionId === selectedSessionId) ?? null;
  const terminalSession = !designOpen && !issuesOpen && !spacesOpen && !settingsOpen && !fullPageOpen ? shownSession?.sessionId : null;
  const toolButton = (tab: PanelTab) => (
    <HeaderIconButton key={tab} label={PANEL_LABELS[tab]} expanded={visibleTool(tab)} onClick={() => tab === "design" && canvases?.[0] ? openSessionCanvas(canvases[0]) : showPanel(tab)}>
      <SessionToolIcon tab={tab} className="size-4" />
    </HeaderIconButton>
  );
  const [sideRail, setSideRail] = useState<HTMLDivElement | null>(null);
  const [sideHost, setSideHost] = useState<HTMLDivElement | null>(null);
  const showTerminal = () => changeDock((d) => ({ ...d, terminals: true, active: "terminal" }));
  const terminalControls = useRef<TerminalControls>(null);
  // A New tab's Terminal with no pane mounted to take `addFull`.
  const [fullTerminalAsked, setFullTerminalAsked] = useState(false);
  const [fullTerminalHost, setFullTerminalHost] = useState<HTMLDivElement | null>(null);
  const fullTerminal = dock.fullTerminals.find((tab) => terminalView(tab.id) === viewTab);
  const expandTerminal = (tab: TerminalTab, hasSideShells: boolean) => {
    changeDock((d) => ({
      ...d, terminals: hasSideShells, active: null,
      fullTerminals: [...d.fullTerminals.filter((t) => t.id !== tab.id), tab],
    }));
    setViewTab(terminalView(tab.id));
  };
  const hideDock = () => changeDock((d) => ({ ...d, active: null }));
  useHotkey("panel.toggle", () => {
    if (dock.active) hideDock();
    else if (dock.side.length) showPanel(dock.side[dock.side.length - 1]);
    else if (dock.terminals) showTerminal();
    else showPanel("changes");
  }, { enabled: !!terminalSession });
  const toggleTerminal = () => {
    if (dock.active === "terminal") hideDock();
    else if (fullTerminal && !dock.terminals) setViewTab("chat");
    else if (dock.terminals || !dock.fullTerminals.length) showTerminal();
    else setViewTab(terminalView(dock.fullTerminals[dock.fullTerminals.length - 1].id));
  };
  const expandView = (tab: PanelTab) => {
    changeDock((d) => expandTab(d, tab));
    if (tab === "browser" && !pendingBrowserTab && !browserTabs?.some((p) => p.active)) {
      setPendingTab(browserSessionId, true);
    }
    setViewTab(tab);
  };
  const returnToSide = (tab: PanelTab | TerminalView) => {
    if (isTerminalView(tab)) {
      if (!fullTerminal) return;
      terminalControls.current?.selectSide(fullTerminal.id);
      changeDock((d) => ({
        ...d, active: "terminal", terminals: true,
        fullTerminals: d.fullTerminals.filter((t) => t.id !== fullTerminal.id),
      }));
    } else {
      changeDock((d) => dockTab(d, tab));
    }
    setViewTab("chat");
  };
  const closeView = (tab: PanelTab) => changeDock((d) => closeDockTab(d, tab));
  const changesVisible = visibleTool("changes");
  const fullTool = viewTab !== "chat" && viewTab !== "files" && !isNewTabView(viewTab) && !isDocView(viewTab) ? viewTab : null;
  useHotkey("terminal.toggle", toggleTerminal, { enabled: !!terminalSession, platformOnly: true });
  // Off the index, never the snapshot: `session_changed` writes only there.
  const selectedItem = sessionIndexItems.find((i) => i.sessionId === selectedSessionId);

  // What every transcript on screen reports back through: the main column, a
  // split pane and a crew strip alike.
  const paneChat: PaneChat = {
    onOpenSubagent: openSubagent,
    // On the Atoms page a link opens its own tab, or the lit task tab would
    // name one conversation over another's transcript and composer.
    onOpenSession: (id) => atomsOpen ? openInAtoms(id) : void handleSelectSessionIndexItem(id),
    onOpenSubagentPanel: () => showPanel("more"),
    onOpenPlan: () => showPanel("plan"),
    onRespondPermission: handleRespondPermission,
    onAnswerQuestions: handleAnswerQuestions,
    onSteer: (sessionId, messageId) => void handleSteerQueued(sessionId, messageId),
    onStopTask: (sessionId, taskId) => void handleStopTask(taskId, sessionId),
  };

  const canvasItems = useMemo(() => {
    if (!canvasFile) return [];
    const items = new Map([...sessions, ...sessionIndexItems].map(i => [i.sessionId, i]));
    return [...items.values()].filter(i => i.projectPath === canvasFile.project && !i.hidden && !i.archived);
  }, [canvasFile, sessions, sessionIndexItems]);
  const openCanvasSessionPanel = (tab: PanelTab, subagent?: string) => {
    if (!canvasTab) return;
    goToSession(() => {
      void handleSelectSessionIndexItem(canvasTab.id);
      if (subagent) setSelectedSubagentId(subagent);
      showPanel(tab, canvasTab.id);
    });
  };
  const canvasSending = useRef(new Set<string>());
  const sendFromCanvas = async (text: string, capture?: () => Promise<string>, pinned: Attachment[] = [], annotations: PendingAnnotation[] = [], delivery?: PromptDelivery) => {
    if (!canvasFile || !canvasTab || !canvasDock) throw Error("Open a canvas conversation first.");
    const { id, draft } = canvasTab;
    if (canvasSending.current.has(id)) throw Error("Another message is being sent to this conversation.");
    canvasSending.current.add(id);
    let destination = id;
    const replaceDeleted = id === canvasDock.tabs[0].id ? () => {
      destination = replaceDeletedCanvasChat(canvasKey(canvasFile), id);
      canvasSending.current.add(destination);
      return destination;
    } : undefined;
    try {
      const server = serverOfPath(canvasFile.project);
      const attachments = capture ? [await invoke<Attachment>("canvas_snapshot", { png: await capture() }, server), ...pinned] : pinned;
      canvasDock.setOpen(true);
      await sendCanvasMessage(canvasFile, id, draft, text, attachments, replaceDeleted, annotations, canvasChatPicks[id], delivery);
      // The session's own record carries the picks from here.
      setCanvasChatPicks(({ [id]: _, [destination]: __, ...rest }) => rest);
      canvasDock.sent(destination);
      return destination;
    } finally {
      canvasSending.current.delete(id);
      canvasSending.current.delete(destination);
    }
  };

  const renderDictation = (target?: string) => (
    <DictateControl
      state={recorder.state}
      level={recorder.level}
      savedAudio={recorder.savedAudio}
      onStart={() => void recorder.start(target)}
      onStop={() => void recorder.stop()}
      onCancel={() => void recorder.cancel()}
      onRetry={() => void recorder.retry()}
      // Reveals rather than opens: the reader asking for the file wants
      // to keep it, play it, or send it on, and Finder is the one place
      // all three are reachable. Same reasoning `pickFileOpener` gives.
      onReveal={() => recorder.savedAudio && void revealItemInDir(recorder.savedAudio)}
    />
  );
  const dictateControl = renderDictation();
  const cancelRecording = () => {
    if (recorder.state !== "recording") return false;
    void recorder.cancel();
    return true;
  };
  // An Atom's chat is an ordinary session drawn on its own page, so it takes
  // the same transcript and composer as any other, pointed at its id.
  const openAtomPanel = (atom: Atom, tab: PanelTab, subagent?: string) =>
    atomDocks.change(atom, (dock) => showAtomTool(subagent ? { ...dock, subagentId: subagent } : dock, tab));
  const stopAtom = (atom: Atom) =>
    void invoke("interrupt_session", { sessionId: atom.sessionId }, LOCAL).catch((e) => setError(String(e)));
  // `inCard` is the floating card's fold, on screen exactly when the page's
  // own chat is not; both keep an Atom's rules (#282, #286).
  const atomChat = (atom: Atom, inCard = false) => (
    <Chat key={atom.sessionId} {...paneState(atom.sessionId)} {...paneChat} crowded rail={false} view="messages"
      active={inCard || !atomFullView}
      childAsks={atom.sessionId === atomComposerKey ? atomChildCards : undefined}
      onOpenSession={openInAtoms}
      onOpenPlan={() => openAtomPanel(atom, "plan")}
      onOpenSubagentPanel={() => openAtomPanel(atom, "more")}
      onOpenSubagent={(id) => openAtomPanel(atom, "more", id)}
      onSteer={(sessionId, messageId) => void handleSteerQueued(sessionId, messageId)}
    />
  );
  const agentPickerFor = (atom: Atom) => {
    const { sessionId } = atom;
    const item = atomItems.find(i => i.sessionId === sessionId);
    const pane = paneState(sessionId);
    if (!item || item.forkFrom || pane.busy || pane.backgroundTaskCount || pane.queuedMessages.length || switchingAgents[sessionId]) return;
    return (next: Harness) => {
      if (next === item.harness) return;
      const mode = atomPicks[sessionId]?.permissionMode ?? item.permissionMode;
      void switchAgent(item, next, mode).then(async () => {
        setAtomPicks(prev => {
          const picks = { ...prev };
          delete picks[sessionId];
          return picks;
        });
        await atoms.refresh();
      }).catch(error => {
        if (visibleAtom.current === sessionId) setError(String(error));
      });
    };
  };

  const atomComposer = (atom: Atom, floating = false) => {
    const item = atomItems.find((i) => i.sessionId === atom.sessionId) ?? null;
    const model = canvasModelFor(LOCAL, item, atomPicks[atom.sessionId]);
    const pane = paneState(atom.sessionId);
    const pickAgent = agentPickerFor(atom);
    const switchingTo = switchingAgents[atom.sessionId];
    const pick = (next: CanvasPick) =>
      setAtomPicks((prev) => ({ ...prev, [atom.sessionId]: { ...prev[atom.sessionId], ...next } }));
    const send = (text: string, attachments: Attachment[], annotations: PendingAnnotation[], delivery?: PromptDelivery) => {
      if (!item) return;
      const sent = {
        harness: model.harness, modelId: model.modelId, effort: model.effort, permissionMode: model.permissionMode,
        fast: model.fast, projectPath: item.projectPath, branch: null, useWorktree: false,
      };
      // The picks clear only once the list the composer reads has the send's
      // record, or the next send in that gap passes the old model back.
      const nav = navGen.current;
      const quote = readAtomReply(atom.sessionId);
      const prompt = formatAtomReply(quote, text);
      void handleSendMsg(prompt, attachments, null, { id: atom.sessionId, isNew: false, pick: sent }, annotations, undefined, delivery)
        .then(async (ok) => {
          if (!ok) return;
          if (indexSide !== false) await atoms.refresh();
          setAtomPicks((prev) => {
            const next = { ...prev };
            delete next[atom.sessionId];
            return next;
          });
        }, error => {
          if (!readDraft(atom.sessionId) && !readAtomReply(atom.sessionId)) {
            writeDraft(atom.sessionId, text);
            setAtomReply(atom.sessionId, quote);
          }
          const tray = attachmentKey(atom.sessionId, atom.folder);
          restoreAttachments(tray, attachments);
          restoreAnnotations(tray, annotations);
          if (nav === navGen.current && visibleAtom.current === atom.sessionId) setError(String(error));
        });
    };
    return (
      <ChatInput
        inlineContext={<AddContext onAttach={() => void pickAttachments(attachmentKey(atom.sessionId, atom.folder))} />}
        sessionId={atom.sessionId}
        cwd={atom.folder}
        sessions={sessionIndexItems}
        issueTrackers={integrations.connected}
        issuesConnected={issuesConnected}
        floating={floating}
        placeholder={`Message ${atom.name}…`}
        held={!item ? "Starting…" : switchingTo ? "Switching agent…" : null}
        busy={pane.busy}
        modelTakesImages={model.model?.acceptsImages ?? true}
        onSend={send}
        onStop={() => stopAtom(atom)}
        dictating={recorder.state !== "idle"}
        dictation={dictateControl}
        onCancelRecording={cancelRecording}
        error={error}
        onDismissError={() => setError(null)}
        toolbar={
          <ComposerToolbar
            {...NO_PLACE}
            server={LOCAL} projectPath={atom.folder} harness={model.harness} onHarnessChange={pickAgent ?? (() => {})}
            models={model.models} modelId={model.modelId} effort={model.effort}
            fast={model.fast} fastNote={atom.sessionId === shownAtom?.sessionId ? shownAtomFastNote : fastNotice(getSession(atom.sessionId)?.events ?? [])}
            onFastChange={(fast) => pick({ fast })}
            onModelChange={(modelId, effort) => pick({ modelId, effort })}
            onRefreshModels={() => void loadModelsFor(LOCAL, model.harness, true)}
            onReloadModels={() => void loadModelsFor(LOCAL, model.harness)}
            onSeedProvider={seedFxModels} loadingModels={false}
            permissionMode={model.permissionMode} onPermissionModeChange={(permissionMode) => pick({ permissionMode })}
            conversation={{
              branch: item ? sessionBranch(item) : null, tokens: item?.tokens, switchingTo,
              handoffLocked: !pickAgent && !switchingTo,
            }}
            contextUsage={atom.sessionId === shownAtom?.sessionId ? shownAtomContext : contextUsageOf(getSession(atom.sessionId)?.events ?? [])}
            isNewSession={false} busy={pane.busy} sessionId={atom.sessionId}
          />
        }
      />
    );
  };

  const canvasItem = canvasItems.find(item => item.sessionId === canvasTab?.id);
  const canvasModel = canvasComposerKey && canvasFile ? canvasModelFor(serverOfPath(canvasFile.project), canvasItem, canvasChatPicks[canvasTab?.id ?? ""]) : null;
  const canvasComposer = canvasModel && canvasFile && canvasDock && canvasTab && (
    <CanvasComposer
      key={canvasKey(canvasFile)}
      file={canvasFile}
      dock={canvasDock}
      items={canvasItems}
      transcript={() => <Chat key={canvasTab.id} {...paneState(canvasTab.id)} {...paneChat} crowded rail={false}
        onOpenSession={id => goToSession(() => void handleSelectSessionIndexItem(id))}
        onOpenPlan={() => openCanvasSessionPanel("plan")}
        onOpenSubagentPanel={() => openCanvasSessionPanel("more")}
        onOpenSubagent={id => openCanvasSessionPanel("more", id)}
        onSteer={(sessionId, messageId) => void invoke("steer_queued", { sessionId, messageId }, serverOfPath(canvasFile.project)).catch(e => setError(String(e)))}
      />}
      cwd={canvasItem?.cwd ?? canvasFile.project}
      harness={canvasModel.harness}
      modelTakesImages={canvasModel.model?.acceptsImages ?? true}
      issueTrackers={integrations.connected}
      busy={paneState(canvasDock.active).busy}
      send={(text, attachments, annotations, delivery) => sendFromCanvas(text, undefined, attachments, annotations, delivery)}
      onStop={() => invoke("interrupt_session", { sessionId: canvasDock.active }, serverOfPath(canvasFile.project))}
      onOpenInTasks={canvasTab.draft ? undefined : () => goToSession(() => void handleSelectSessionIndexItem(canvasTab.id))}
      dictation={dictationServer === LOCAL && dictateControl}
      dictating={dictationServer === LOCAL && recorder.state !== "idle"}
      onCancelRecording={cancelRecording}
      appError={error}
      onDismissAppError={() => setError(null)}
      picker={{
        models: canvasModel.models, modelId: canvasModel.modelId, effort: canvasModel.effort,
        fast: canvasModel.fast, fastNote: canvasFastNote, permissionMode: canvasModel.permissionMode,
        contextUsage: canvasContext, loadingModels,
        onPick: pick => setCanvasChatPicks(prev => ({ ...prev, [canvasTab.id]: { ...prev[canvasTab.id], ...pick } })),
        onRefreshModels: refreshModels, onReloadModels: reloadModels, onSeedProvider: seedFxModels,
      }}
    />
  );

  const canvasSummary = canvasEditorOpen && canvasFile && canvasTab && (
    <CanvasSummary
      sessionId={canvasTab.id}
      draft={canvasTab.draft}
      item={canvasItem}
      pane={paneState(canvasTab.id)}
      project={canvasFile.project}
      projectName={projectNameOf(projects, canvasFile.project)}
      environment={serverName(serverOfPath(canvasFile.project))}
      harness={canvasModel?.harness ?? harness}
      ensureLoaded={ensureLoaded}
      onOpen={openCanvasSessionPanel}
      onManageSources={serverOfPath(canvasFile.project) === LOCAL ? () => { setSettingsTab("mcp"); setSettingsOpen(true); } : undefined}
    />
  );

  useCanvasDesktop({
    harness: canvasModel?.harness ?? harness,
    library: canvasLibrary, dock: canvasDock, controls: canvasControlsOpen, visible: canvasHome && !settingsOpen,
    sidebar: !collapsed, setSidebar: show => setCollapsed(!show), setControls: setCanvasControlsOpen,
    design: path => {
      const project = projects.find(p => p.path === path);
      if (path && !project) throw Error("Attach the project before opening its canvas.");
      if (project && !spaceProjects.includes(project)) changeSpace(project.space ?? null);
      closeSettings();
      setDesignOpen(true);
      setDesignPlace("home");
      closePeek();
    },
    sessionCanvas: shownSession && visibleTool("design") ? selectedCanvas ?? null : null,
    visibleSession: sessionToolsVisible ? shownSession?.sessionId ?? null : null,
    openBeside: openCanvasBeside,
    navigate: forward => {
      if (!(forward ? canForward : canBack)) throw Error("No history in that direction.");
      goHistory(forward ? 1 : -1);
    },
    send: sendFromCanvas,
  });
  const viewTitle = shownSession
    ? mainGroup
      ? groupName(mainGroup)
      : `${projectNameOf(projects, shownSession.projectPath)} / ${shownSession.title}`
    : "New Task";
  const summaryCard = shownSession && (
    <PinnedSummary
      key={summaryId}
      sessionId={shownSession.sessionId}
      project={projectNameOf(projects, shownSession.projectPath)}
      cwd={shownSession.cwd}
      environment={serverName(serverOfPath(shownSession.cwd))}
      branch={prBranch || null}
      worktree={shownSession.worktreeName}
      harness={shownSession.harness}
      changes={shownChanges.changes}
      changesLoading={shownChanges.loading}
      changesError={shownChanges.error}
      canvases={canvases}
      onOpenCanvas={file => { summary.closePopover(); openSessionCanvas(file); }}
      prs={pullRequests.prs}
      prsLoading={pullRequests.loading}
      prsError={pullRequests.error}
      crew={crewExists ? <Crew rows={crew} open={crewOpen} selectedId={selectedSessionId}
        paneState={paneState} prFor={prMarks.prFor} onToggle={toggleCrewRow} onFocus={focusSession}
        onOpenInMain={openCrewRowInMain} onShowInSidebar={(id) => void setSessionFlags(id, { hidden: false })}
        composing={composing} active={crewDrawn} chat={paneChat} /> : undefined}
      crewVisible={!crewHidden}
      onCrewVisibleChange={setCrewVisible}
      subagents={subagents}
      todos={sessionTodos}
      busy={busy}
      liveTaskIds={liveTaskIds}
      sources={sources}
      context={contextUsage}
      open={summary.open}
      docked={summary.docks}
      onOpen={(tab) => {
        summary.closePopover();
        if (tab === "changes") {
          const changes = shownChanges.changes;
          const earlier = changes && (changes.base !== latestRange.baseline ||
            (latestRange.head !== null && changes.head !== latestRange.head));
          setSummaryDiff({ session: shownSession.sessionId, earlier: earlier ? changes : null });
        }
        showPanel(tab);
      }}
      onManageSources={serverOfPath(shownSession.cwd) === LOCAL ? () => { summary.closePopover(); setSettingsTab("mcp"); setSettingsOpen(true); } : undefined}
      onHide={() => summary.setOpen(false)}
    />
  );

  const navigation = (
    <NavButtons
      canBack={canBack}
      canForward={canForward}
      onBack={() => goHistory(-1)}
      onForward={() => goHistory(1)}
    />
  );
  const headerSidebarWidth = canvasHome ? (collapsed ? 0 : canvasSidebarWidth) : spacesOpen ? spacesDrawn : sidebarDrawn;
  const breadcrumb = !atomsOpen && !fullPageOpen && !designOpen && !spacesOpen && !issuesOpen && shownSession && hiddenParent;
  // A narrow sidebar can end inside the toolbar controls. Let the divider follow them there.
  const separatorX = !breadcrumb && headerSidebarWidth >= SIDEBAR_MIN ? RAIL_W + headerSidebarWidth : 0;
  const separatorRight = separatorX ? separatorX + 1 : 0;
  const tabsStart = separatorRight ? separatorRight + TABS_PAST_SEPARATOR : 0;
  const rail = (
    <Rail
      place={settingsOpen ? "settings" : automationsOpen ? "automations" : atomsOpen ? "atoms" : spacesOpen ? "spaces" : issuesOpen ? "issues" : canvasHome ? "design" : "home"}
      spaces={pagesEnabled}
      onHome={openRailHome}
      onDesign={openDesign}
      onSpaces={openSpaces}
      onIssues={openIssues}
      onAutomations={openAutomations}
      onAtoms={openAtoms}
      atomsNeedYou={!atomsOpen && atomStates.some(atom => atom.needsYou)}
      atomsPresence={rosterPresence(atomStates.map(atom => atom.presence))}
      onHover={collapsed ? hoverPeek : undefined}
      footer={
        <>
          <UpdateRailButton status={updateStatus} blocked={anyRunning} failure={updateFailure(updateManual)} onInstall={() => void installUpdate()} />
          <SubscriptionUsageButton onAccounts={() => openSettings("accounts")} />
          <ProfileMenu profile={userProfile} current={settingsOpen ? settingsTab : undefined}
            onOpen={closePeek} onProfile={() => openSettings("profile")} onSettings={openSettings} />
        </>
      }
    />
  );

  const destination: DestinationProps = {
    managed: task.destination,
    projects: sidebarProjects,
    projectPath,
    cloud: "__TAURI_INTERNALS__" in window ? cloud : undefined,
    onSelectProject: (path) => {
      if (!path && space) changeSpace(null);
      handleSelectProject(path);
    },
    onAttachProject: (server, list) => handleAttachProject(server, list, space),
    branches: managedTask ? task.pushed : branches,
    branch: managedTask ? task.options.branch ?? task.project?.branch ?? null : useWorktree ? worktreeBase : branch,
    onSelectBranch: managedTask ? ref => task.change({ branch: ref }) : useWorktree ? setWorktreeBase : handleSelectBranch,
    onOpenBranches: refreshBranches,
    pendingBranch,
    onConfirmBranchSwitch: stash => pendingBranch && runCheckout(pendingBranch, stash),
    onCancelBranchSwitch: () => setPendingBranch(null),
    useWorktree: managedTask || useWorktree,
  };

  // One composer, drawn under the transcript on Chat and in the floating card
  // everywhere else. Draft and tray are module stores, so moving between the
  // two mounts loses nothing.
  const floatShown = !designOpen && !issuesOpen && !spacesOpen && !fullPageOpen && !settingsOpen && viewTab !== "chat";
  const canvasFullTab = floatShown && viewTab === "design" && !!selectedCanvas;
  const conversation = canvasFullTab ? null : shownSession;
  const contextActions = {
    onAttach: () => void pickAttachments(attachmentKey(composerKey, composerProject)),
    onMentionPage: pagesEnabled ? () => setPagePickerOpen(true) : undefined,
  };
  const activeAtom = demoUI ? undefined : atomStates.find(({ atom }) => atom.sessionId === previewAtom);
  const atomContext = useAtomConversation(activeAtom?.atom, activeAtom?.presence ?? "idle", atoms.act);
  const composer = (floating: boolean) => (
    <AtomConversation value={atomContext}>
    <ChatInput
      floating={floating}
      inlineContext={conversation && <AddContext {...contextActions} />}
      placeholder={previewAtom ? `Message ${shownSession?.title}…` : !selectedSessionId && pendingIssue ? "Describe an issue. @files. /skills."
        : !floating && !shownSession ? "Ask anything, / for commands, @ for context" : undefined}
      onSend={(message, attachments, annotations, delivery) => {
        if (!managedTask) return void sendFromComposer(message, attachments, annotations, delivery);
        if (attachments.length || annotations.length) {
          setError("Remove local attachments and annotations before sending to Cloud.");
          return false;
        }
        void task.sendCloud(message, harness, { model: modelId, effort, fast, permissionMode }).then(sent => {
          if (!sent || readDraft(composerKey).trim() !== message) return;
          if (openDraftId) {
            if (openDraftRef.current === openDraftId) {
              openDraftRef.current = null;
              setOpenDraftId(null);
            }
            removeDraft(openDraftId);
          }
          writeDraft(composerKey, "");
        });
        return false;
      }}
      commands={slashCommands}
      commandsLoading={slashCommandsLoading}
      mcpServers={mcpServers}
      cwd={composerCwd}
      attachmentProject={composerProject}
      onStop={handleInterrupt}
      onCancelQueued={handleCancelQueued}
      onCancelRecording={cancelRecording}
      dictating={recorder.state !== "idle"}
      dictation={(canvasFullTab ? activeServer === LOCAL : conversationDictation) && dictateControl}
      away={!!canvasComposerKey || !!atomComposerKey}
      queuedCount={queuedMessages.length}
      busy={busy}
      sessionId={composerKey}
      isNewTask={!shownSession}
      workspace={!floating && !shownSession}
      heading={!selectedSessionId && <WorkspaceBar {...destination} draftKey={composerKey}
        existingWorktree={existingWorktree} selectExistingWorktree={selectExistingWorktree}
        setUseWorktree={setUseWorktree} />}
      target={composerTarget}
      issuesConnected={issuesConnected}
      issueTrackers={integrations.connected}
      sessions={composerSessions}
      modelTakesImages={modelTakesImages}
      error={error}
      onDismissError={() => setError(null)}
      archived={selectedSession?.archived ?? false}
      onUnarchive={() =>
        selectedSessionId &&
        void handleSetSessionFlags(selectedSessionId, { archived: false })
      }
      onRemoveWorktree={
        selectedSessionId && selectedSession?.worktreeName
          ? () =>
              void askAboutWorktree(
                selectedSessionId,
                selectedSession.worktreeName as string,
                selectedSession.title,
                "dialog",
              )
          : undefined
      }
      handoff={
        <HandoffRow
          actions={handoffActions(workStatus, sessionHasPr, !!selectedSessionId, handoffConfig)}
          // Straight out as a prompt, exactly as if it had been typed. A
          // turn already running queues it, like any other send.
          onSend={(prompt) => void handleSendMsg(prompt)}
          disabled={!selectedSessionId || !!sendHeld}
        />
      }
      // Only on a new task. An agent is fixed at creation, so a live
      // session cannot be pointed at one that is missing — and a session
      // that already exists has a CLI that already ran.
      notice={
        offlineServer ? (
          <ServerOfflineNotice server={offlineServer} />
        ) : !selectedSessionId && !managedTask && missingAgent && (!cloud.state || cloud.state.ready) ? (
          <AgentMissingNotice agent={missingAgent} />
        ) : loggedOutAgent && authTurn && selectedSession ? (
          <LoginExpiredNotice
            agent={loggedOutAgent}
            server={activeServer}
            cwd={selectedSession.cwd}
            onHandled={() => setLoginHandled(authTurn)}
          />
        ) : null
      }
      pending={
        <>
        {selectedSessionId && move.pending}
        {!selectedSessionId && cloud.state && <CloudSetup cloud={cloud} />}
        {managedTask && task.launch && <div className="mb-2 px-2">
          <MachineSetupLaunch key={`${composerKey}:${task.overview?.user.id}:${task.launch.w.id}:${task.launch.project}:${task.project?.setupVersion}`} {...task.launch} />
        </div>}
        {selectedSessionId && <RecoveryNotice key={`${activeServer}:${selectedSessionId}`} sessionId={selectedSessionId} server={activeServer} busy={busy} />}
        {selectedItem?.continueAt && (
          <AutoContinueNotice
            at={selectedItem.continueAt}
            off={selectedItem.continueOff}
            onToggle={(on) =>
              void invoke("set_auto_continue", { sessionId: selectedItem.sessionId, on }).catch(
                setError,
              )
            }
          />
        )}
        </>
      }
      held={sendHeld}
      activity={{ open: activityOpen, toggle: () => setActivityOpen((open) => !open) }}
      draftHint={
        openDraftId ? (
          <span className={cn("transition-colors duration-300", draftNudge && "text-foreground")}>
            Changes auto-saved
          </span>
        ) : (
          draftChord && `${formatChords([draftChord])[0].join("")} to save as draft`
        )
      }
      agentUpdate={
        !selectedSessionId && (
          <AgentUpdateLine
            harness={harness}
            // pi and fx overwrite files a live child reads; the other three
            // install beside it, so only these two wait on a running turn.
            waiting={
              (harness === "pi" || harness === "fx") &&
              sessionIndexItems.some(
                (s) =>
                  s.harness === harness && statusBySession[s.sessionId] === "in_progress",
              )
            }
          />
        )
      }
      toolbar={
        <ComposerToolbar
          server={activeServer}
          harness={harness}
          onHarnessChange={setHarness}
          models={models}
          modelId={modelId}
          effort={effort}
          fast={fast}
          onFastChange={setFast}
          fastNote={fastNote}
          onModelChange={handleModelChange}
          onRefreshModels={refreshModels}
          onReloadModels={reloadModels}
          onSeedProvider={seedFxModels}
          loadingModels={loadingModels}
          permissionMode={permissionMode}
          onPermissionModeChange={setPermissionMode}
          {...destination}
          extra={!selectedSessionId && !pendingIssue && <TaskControls options={task.options} change={task.change}
            overview={task.overview} w={task.team} project={task.project} base={worktreeBase} onBase={setWorktreeBase}
            branches={useWorktree && !existingWorktree && projectPath ? branches : null} onMcp={() => openSettings("mcp")} />}
          onToggleWorktree={() => setUseWorktree(v => !v)}
          existingCheckout={existingWorktree ? existingWorktree.branch ?? "Detached HEAD" : undefined}
          destinationAbove={!floating && !shownSession}
          {...(conversation ? { conversation: {
            branch: prBranch ?? sessionBranch(conversation),
            tokens: selectedItem?.tokens ?? conversation.tokens,
            machine: move.menu,
            switchingTo,
            handoffLocked: !!conversation.forkFrom || !!backgroundTasks.length || !!queuedMessages.length,
          } } : contextActions)}
          contextUsage={contextUsage}
          sessionId={selectedSessionId}
          isNewSession={!selectedSessionId}
          busy={busy}
          modelLast={!shownSession}
        />
      }
    />
    </AtomConversation>
  );
  const issuesSidebar = (
    <IssuesSidebar floating={sidebarMode !== "docked"}
      query={issueListContext?.kind === "list" ? issueListContext.query : null}
      label={issueListContext?.kind === "list" ? issueListContext.name || issueListContext.label : "Issues"}
      onNewIssue={newIssue} onSearch={() => { openIssues(); searchIssues(); }}
      onApply={view => { openIssues(); applySavedIssueView(view); }} />
  );
  const openThreadTab = (sessionId: string) => {
    openAtoms();
    editAtomsTabs(s => openAtomsTabIn(s, { kind: "task", sessionId }));
  };
  const homeSidebar = (
    <Sidebar
      hero={previewUI && <previewUI.Hero atoms={atoms.inventory?.atoms ?? []} selected={selectedSessionId}
        onSelect={id => goToSession(() => void selectAndLeaveCrew(id))}
        onManage={atoms.inventory?.atoms.length ? () => {
          openAtoms();
          pickAtom(atoms.inventory!.atoms.find(a => a.sessionId === selectedSessionId)?.id ?? atoms.inventory!.atoms[0].id);
        } : undefined}
        onCreate={() => setAtomSource(null)} onSettings={() => openSettings("workspace")}
        onSearch={() => setCommandMenu("All")} onNew={() => goToSession(handleNewSession)} />}
      cloudTasks={taskAccess && (cloudOverview?.privateTasks || cloudTeam.feed || cloudTeam.machines.some(m => m.kind === "task")) ?
        <CloudTaskRows threads={threads} w={cloudTeam} search={search} selected={cloudTaskId} /> : null}
      threads={threads}
      onTransform={setAtomSource}
      onError={setError}
      onOpenTab={openThreadTab}
      onMarkAllRead={unread.length ? () => unread.forEach(item => markSessionRead(item.sessionId)) : undefined}
      items={searchedSessions}
      search={search}
      onSearchChange={setSearch}
      searchOpen={searchOpen}
      onSearchOpenChange={previewUI ? open => setCommandMenu(open ? "Threads" : null) : setSearchOpen}
      projects={sidebarProjects}
      space={space}
      profiles={spaces}
      profileAppearances={profileAppearances}
      onProfileChange={changeSpace}
      onUpdateProject={updateProject}
      onMoveProject={(path, target) => {
        const move = projectMove(projects, path, target);
        if (move) return moveProject(path, move.delta, move.pinned);
      }}
      onSetProjectPinned={(path, pinned) => void setProjectPinned(path, pinned)}
      onRemoveProject={(path) => void handleRemoveProject(path)}
      onArchiveChats={(ids) => void archiveChats(ids)}
      onVisibleRows={(ids) => (sidebarRows.current = ids)}
      statusBySession={statusBySession}
      askingSessions={sidebarAsking}
      prFor={prMarks.prFor}
      // Cleared while the page is up. The column is showing issues, so a
      // lit row would name a session that is nowhere on screen — and the
      // selection itself is kept, which is what makes coming back free.
      selectedSessionId={issuesOpen || spacesOpen || designOpen || settingsOpen ? null : selectedSessionId}
      collapsed={false}
      floating={atomsOpen || sidebarMode !== "docked"}
      // The sidebar is the reader leaving the crew, and it has to say so
      // outright rather than lean on the selection moving. A row already
      // selected — the crew member they are reading — moves nothing, so
      // the anchor stood and the main column went on drawing the parent:
      // the click read as broken, and the only way into that session's
      // full view was ⌘-clicking it over in the crew, or clicking away to
      // another row and back.
      onSelect={(sessionId) => goToSession(() => void selectAndLeaveCrew(sessionId))}
      onPrefetch={(sessionId) => void ensureLoaded(sessionId, false)}
      groups={spaceGroups}
      onDropSession={dropSession}
      onNewSession={() => goToSession(handleNewSession)}
      onNewSessionInProject={(path) =>
        goToSession(() => handleNewSession(path))
      }
      drafts={sidebarDrafts}
      openDraftId={issuesOpen ? null : openDraftId}
      onOpenDraft={openDraft}
      onDeleteDraft={(id) => {
        writeDraft(draftKey(id), "");
        clearAttachments(draftKey(id));
        removeDraft(id);
      }}
      onDetach={detachSession}
      onSetFlags={handleSetSessionFlags}
      onFork={forkSession}
      onAutomate={(id) => void automateSession(id)}
      onDelete={deleteSession}
      onMarkUnread={markSessionUnread}
      archivedShown={archivedShown}
      archivedRequested={archivedRequested}
      onToggleArchived={() => {
        if (draftsShown) setOpenDraftId(null);
        setDraftsShown(false);
        setShowArchived((v) => draftsShown || !v);
      }}
      draftsShown={draftsShown}
      onToggleDrafts={() => {
        if (draftsShown) setOpenDraftId(null);
        else setShowArchived(false);
        setDraftsShown(!draftsShown);
      }}
      updateStatus={updateStatus}
      updateManual={updateManual}
    />
  );
  const floatingComposer = floatShown && (selectedItem || !selectedSessionId) && (
    <FloatingComposer
      canvas={canvasFullTab}
      item={selectedItem ?? null}
      busy={busy}
      actions={{
        onRename: (title) =>
          selectedItem &&
          void invoke("rename_session", { sessionId: selectedItem.sessionId, title }).catch(
            (e) => console.error("rename failed", e),
          ),
        onSetFlags: (flags) => selectedItem && void handleSetSessionFlags(selectedItem.sessionId, flags),
        onFork: (worktree) => selectedItem && void forkSession(selectedItem.sessionId, worktree),
        onDelete: () => selectedItem && void deleteSession(selectedItem.sessionId),
      }}
      transcript={selectedItem ? () => <Chat {...paneState(selectedItem.sessionId)} {...paneChat} crowded rail={false} /> : undefined}
      composer={composer(true)}
      goToChat={selectedItem ? () => setViewTab("chat") : undefined}
    />
  );
  const stopManaged = (sessionId: string) => {
    void invoke("interrupt_session", { sessionId }).catch(e => setError(String(e)));
  };
  const managedComposer: ComponentProps<typeof previewUI.ThreadPanel>["composer"] = (item, busy, focus) => {
    const { sessionId, cwd, harness, model, effort, permissionMode, fast, projectPath } = item;
    const tray = attachmentKey(sessionId, projectPath);
    return <div key={sessionId} className="managed-composer shrink-0">
      <ChatInput sessionId={sessionId} cwd={cwd} sessions={sessionIndexItems} busy={busy}
        canvasInputRef={focus} issueTrackers={integrations.connected} issuesConnected={issuesConnected}
        inlineContext={<AddContext onAttach={() => void pickAttachments(tray)} />}
        onStop={() => stopManaged(sessionId)}
        onSend={(text, attachments, annotations, delivery) => {
          if (!getSession(sessionId)) {
            void ensureLoaded(sessionId);
            setError("The thread is still loading. Try sending again in a moment.");
            return false;
          }
          const pick = { harness, modelId: model, effort, permissionMode, fast, projectPath, branch: null, useWorktree: false };
          void handleSendMsg(text, attachments, null, { id: sessionId, isNew: false, pick }, annotations, undefined, delivery)
            .then(sent => {
              if (sent) return;
              appendToDraft(sessionId, text);
              restoreAttachments(tray, attachments);
              restoreAnnotations(tray, annotations);
            });
        }} />
    </div>;
  };
  const pullOwner = previewPull?.sessionId ?? selectedSessionId;
  const prs = pullRequests.prs;
  const requested = requestedPull?.id === pullOwner ? requestedPull.number : undefined;
  const focused = prs.find(pr => pr.number === requested);
  const orderedPulls = focused ? [focused, ...prs.filter(pr => pr !== focused)] : prs;
  const toolBodies = shownSession && {
    threads: previewUI && <previewUI.ThreadPanel sessionId={shownSession.sessionId}
      onDetach={detachSession} onArchive={id => handleSetSessionFlags(id, { archived: true })}
      composer={managedComposer} onStop={stopManaged} onStart={() => {
        const draft = readDraft(shownSession.sessionId);
        writeDraft(shownSession.sessionId, draft + (draft ? "\n\n" : "") + "Start a new thread to ");
        focusComposerEnd();
      }}
      transcript={id => <Chat key={id} {...paneState(id)} {...paneChat} crowded rail={false} active={false} />}
      onOpen={id => goToSession(() => void selectAndLeaveCrew(id))} />,
    design: selectedCanvas && <EmbeddedCanvas.Provider value={true}>
      <CanvasCommentTarget.Provider value={{ draftKey: shownSession.sessionId, reveal: () => {
        if (viewTab === "design") revealFloatingComposer();
        else setViewTab("chat");
        focusComposerOnMount();
      }, send: async (text, capture) => {
        const image = await invoke<Attachment>("canvas_snapshot", { png: await capture() }, serverOfPath(selectedCanvas.project));
        if (!await handleSendMsg(text, [image], null, undefined, [], selectedCanvas)) throw Error("Could not send the canvas comment.");
      } }}>
        <CanvasComposerSlot.Provider value={canvasFullTab ? floatingComposer : null}>
          <SessionCanvasEditor key={canvasKey(selectedCanvas)} file={selectedCanvas} projects={projects} onUse={() => markCanvasUsed(selectedCanvas)} collapsed controlsOpen={false} />
        </CanvasComposerSlot.Provider>
      </CanvasCommentTarget.Provider>
    </EmbeddedCanvas.Provider>,
    more: <MorePanel todos={sessionTodos} live={busy} media={sessionAttachments} sessionId={shownSession.sessionId}
      subagents={{ runs: subagents, selectedId: selectedSubagentId, resultByCallId,
        live: busy || hasBackgroundTasks, onSelect: setSelectedSubagentId, onStopTask: handleStopTask }} />,
    pr: previewUI.PullPanel ? <previewUI.PullPanel sessionId={previewPull?.sessionId ?? shownSession.sessionId} />
      : <PrPanel branch={pullBranch} cwd={previewPull?.cwd ?? shownSession.cwd} {...pullRequests}
          dictation={serverOfPath(previewPull?.cwd ?? shownSession.cwd) === LOCAL ? renderDictation : undefined}
          newThread={pr => goToSession(() => {
            handleNewSession(previewPull?.projectPath ?? shownSession.projectPath);
            appendToDraft(null, "Review " + pr.url);
            focusComposerEnd();
          })}
          select={number => { if (pullOwner) setRequestedPull({ id: pullOwner, number }); }}
          prs={orderedPulls} missing={requested && !focused ? { number: requested, clear: () => setRequestedPull(undefined) } : undefined} />,
    docs: <DocsPanel sessionId={selectedSessionId} active={visibleTool("docs")} />,
    plan: <PlanPanel sessionId={selectedSessionId} />,
    issue: <IssuePanel sessionId={selectedSessionId} issues={sessionIssues} onUnlink={unlinkIssue} {...issueData} />,
  };
  // The New tab's tools for the session on screen, or for a new task, which
  // has only its browser. Each settles the New tab first, so what it opens
  // takes the New tab's slot in the row.
  const fromNewTab = (open: () => void) => () => {
    settleNewTab(browserSessionId, viewTab);
    open();
  };
  // Created before the New tab settles, so a refusal leaves it where it was.
  const docFromNewTab = (deck: boolean) => async () => {
    const server = shownSession ? serverOfPath(shownSession.cwd) : LOCAL;
    const view = await newDocTab(browserSessionId, deck, server, shownSession ? [shownSession.projectPath] : []);
    settleNewTab(browserSessionId, viewTab, view);
    setViewTab(view);
  };
  const openBrowserFromNewTab = fromNewTab(() => {
    if (shownSession) changeDock((d) => expandTab(d, "browser"));
    setPendingTab(browserSessionId, true);
    setViewTab("browser");
  });
  const openUrlFromNewTab = (url: string) => {
    openBrowserFromNewTab();
    void openInBrowser(browserSessionId, url, true).catch(() => undefined);
  };
  const newTabTools: NewTabAction[] = [
    ...(shownSession ? [
      { tool: "changes" as const, open: fromNewTab(() => expandView("changes")) },
      { tool: "terminal" as const, open: fromNewTab(() => {
        if (terminalControls.current) terminalControls.current.addFull();
        else setFullTerminalAsked(true);
      }) },
    ] : []),
    { tool: "browser", open: openBrowserFromNewTab },
    ...(shownSession ? [{ tool: "files" as const, open: fromNewTab(() => setViewTab("files")) }] : []),
    ...(pagesEnabled ? [
      { tool: "page" as const, open: docFromNewTab(false) },
      { tool: "slides" as const, open: docFromNewTab(true) },
    ] : []),
    ...(shownSession ? (["design", "docs", "issue", "plan"] as const)
      .filter((tab) => tabs.includes(tab))
      .map((tab) => ({ tool: tab, open: fromNewTab(() => {
        if (tab === "design" && selectedCanvas) openSessionCanvas(selectedCanvas);
        expandView(tab);
      }) })) : []),
  ];
  const boardChannels = boardOverview.data?.channels ?? [];
  const boardChannelPath = boardRoute?.kind === "channel" ? boardRoute.path : undefined;
  const boardChannelOwnerId = boardChannels.find((channel) => channel.path === boardChannelPath)?.atomId;
  const boardAtom = boardChannelPath ? atoms.inventory?.atoms.find((atom) =>
    boardChannelOwnerId ? atom.id === boardChannelOwnerId : atom.board?.channel === boardChannelPath,
  ) : undefined;
  const terminalAtom = boardShown ? boardAtom ?? shownAtom : null;
  const openBoardTerminal = terminalAtom ? (mode: "tab" | "pane" | "toggle") => {
    pickAtom(terminalAtom.id);
    if (mode === "tab") {
      setBoardTerminalRequest(terminalAtom.sessionId);
    } else {
      atomDocks.change(terminalAtom, mode === "toggle" ? toggleAtomTerminal : (dock) => showAtomTool(dock, "terminal"));
    }
  } : undefined;
  const activeBoardRoute = boardShown && !boardToolView ? boardRoute : undefined;
  /// A mention chip in a Board post, opened where that kind of thing lives in Carbon.
  const openBoardReference = (ref: ParsedReference) => {
    if (ref.kind === "atom") return pickAtom(ref.id);
    if (ref.kind === "session") return openInAtoms(ref.id);
    if (ref.kind === "page") return openPage({ id: ref.id, server: LOCAL });
    if (ref.kind === "issue") {
      return openIssue({ tracker: /\/.+#\d+$/.test(ref.id) ? "github" : "linear", id: "", identifier: ref.id, title: "", url: ref.url ?? "" });
    }
    const focus = settingsFocusFor(ref, settingsFocus);
    if (focus) {
      setSettingsFocus(focus);
      openSettings(focus.tab);
      return;
    }
    if (ref.kind === "task" || ref.kind === "thread") {
      const click = atomsClick();
      void invoke<BoardThread>("board_thread", { id: ref.id }, LOCAL)
        .then(({ root }) => goAtoms(referencedThreadView(root), click))
        .catch((error) => console.error("Couldn’t open Board thread", error));
      return;
    }
    const at = ref.id.lastIndexOf("/canvases/");
    if (at < 0) return;
    const parts = ref.id.slice(at + "/canvases/".length).replace(/\.canvas\.json$/, "").split("/");
    const file = { project: ref.id.slice(0, at), folder: parts.slice(0, -1).join("/"), name: parts.at(-1) ?? "" };
    closeSettings();
    closePeek();
    setFullPage(null);
    setDesignOpen(true);
    setDesignPlace("home");
    setCanvasHomeVisit((n) => n + 1);
    canvasLibrary.setLocation({ project: file.project, folder: file.folder, archived: false });
    canvasLibrary.open(file);
  };
  const openBoardLink = (link: BoardLink) => {
    if (link.kind === "ref") {
      const ref = parseReferenceHref(link.target);
      if (ref) openBoardReference(ref);
      return;
    }
    if (link.kind === "atom") {
      const atom = atoms.inventory?.atoms.find((entry) => entry.id === link.target || entry.board?.profile === link.target);
      if (atom) pickAtom(atom.id);
      return;
    }
    if (link.kind === "session") {
      openInAtoms(link.target);
      return;
    }
    // A plan card's View plan: the asking session's Plan tab, where the plan
    // stays after approval. An Atom's own chat keeps its tools in its dock.
    if (link.kind === "plan") {
      const atom = atoms.inventory?.atoms.find((entry) => entry.sessionId === link.target);
      if (atom) {
        pickAtom(atom.id);
        openAtomPanel(atom, "plan");
      } else {
        openInAtoms(link.target);
        showPanel("plan", link.target);
      }
      return;
    }
    if (link.kind === "run") {
      const click = atomsClick();
      void invoke<AutomationInventory>("list_automations", {}, LOCAL).then(({ runs }) => {
        const run = runs.find((entry) => entry.id === link.target);
        landAtoms(sessionInAtoms(run?.sessionId ?? undefined, click), click);
      }).catch((error) => console.error("Couldn’t open Board run", error));
      return;
    }
    const route = boardLinkRoute(link.target, wantsNewTab());
    if (route.to === "none") return;
    const failed = (error: unknown) => console.error("Couldn’t open Board link", error);
    if (route.background) return void openInBackground(BOARD_TOOL_ROW, route.url).catch(failed);
    setBoardToolView("browser");
    void openInBrowser(BOARD_TOOL_ROW, route.url, true).catch(failed);
  };
  const taskLooks = new Map<string, string>();
  if (activeBoardRoute?.kind === "tasks") {
    for (const atom of atoms.inventory?.atoms ?? []) {
      taskLooks.set(atom.id, atom.look);
      taskLooks.set(atom.name, atom.look);
      if (atom.board?.channel) taskLooks.set(atom.board.channel, atom.look);
    }
  }
  // A thread opened or closed beside a Board list is a place in the tab's
  // trail like any other, so ⌘-click opens it in a tab and Back closes it.
  const openBoardThread = (route: BoardRoute, thread?: string) => {
    const { thread: _shown, ...at } = route;
    goAtoms({ kind: "board", route: thread ? { ...at, thread } : at });
  };
  const boardBody = activeBoardRoute && !settingsOpen ? <BoardView route={activeBoardRoute}
    onThread={(thread) => openBoardThread(activeBoardRoute, thread)}
    atoms={atoms.inventory?.atoms ?? []}
    overview={boardOverview.data} error={boardOverview.error} loading={boardOverview.loading} offline={boardOffline}
    refresh={boardOverview.refresh} onSettings={() => openSettings("integrations")}
    onLink={openBoardLink} taskLooks={taskLooks}
    channel={(path, thread) => {
      const channel = boardChannels.find((entry) => entry.path === path)
        ?? (createdBoardChannel?.path === path ? createdBoardChannel : undefined);
      if (!channel) return <BoardState kind="error" detail="This channel isn’t available." onRetry={boardOverview.refresh} />;
      return <BoardChannel key={path} channel={channel} atoms={atoms.inventory?.atoms ?? []}
        threadId={thread} onThread={(id) => openBoardThread(activeBoardRoute, id)}
        onLink={openBoardLink} onRefreshOverview={boardOverview.refresh} onTask={() => {}}
        onGone={() => pickBoard({ kind: "inbox" })} />;
    }} /> : null;
  // What the New tab's cards and URL do: move its tab on to the Atom it was
  // opened for, with the tool open there, so Back returns to the New tab.
  // With no Atom only a page opens, in the Board's Browser on the Inbox.
  const newTabAtom = atomsView.kind === "new" && atomsView.atomId
    ? atoms.inventory?.atoms.find((a) => a.id === atomsView.atomId) ?? null : null;
  // Page and Slides land in the row of the Atom the New tab was opened for,
  // or the Board's when it was opened with none. Creating one is a round trip,
  // so the Atom and the tab are taken first: lighting another tab or Atom
  // meanwhile never misroutes it. The tab moves on to the document only if it
  // still shows that New tab; otherwise the document waits in its row, and
  // the reader is never pulled back. Created before the tab moves, so a
  // refusal leaves it on the New tab. An Atom's Page is kept in Spaces
  // unlinked, since its folder is no project.
  const newDocFromNewTab = (deck: boolean) => async () => {
    const atom = newTabAtom;
    const click = atomsClick();
    await newTabDocument(click,
      () => atom ? newDocTab(atom.sessionId, deck, serverOfPath(atom.folder), []) : newDocTab(BOARD_TOOL_ROW, deck, LOCAL, []),
      (view, lit) => {
        if (atom) {
          atomDocks.change(atom, (dock) => ({ ...dock, main: view }));
          newTabOnToAtom(atom.id, click);
          return;
        }
        // The Board's tools are every Board tab's: lit only in the tab on screen.
        goAtoms(ATOMS_INBOX, click);
        if (lit) setBoardToolView(view);
      });
  };
  const newTabDocs: NewTabAction[] = pagesEnabled
    ? [{ tool: "page", open: newDocFromNewTab(false) }, { tool: "slides", open: newDocFromNewTab(true) }]
    : [];
  const atomsNewTabTools: NewTabAction[] = newTabAtom ? [
    { tool: "terminal", open: () => { newTabOnToAtom(newTabAtom.id); setBoardTerminalRequest(newTabAtom.sessionId); } },
    { tool: "browser", open: () => {
      newTabOnToAtom(newTabAtom.id);
      setPendingTab(newTabAtom.sessionId, true);
      atomDocks.change(newTabAtom, (d) => expandAtomTab(d, "browser"));
    } },
    ...newTabDocs,
  ] : [
    { tool: "browser", open: () => { goAtoms(ATOMS_INBOX); setPendingTab(BOARD_TOOL_ROW, true); setBoardToolView("browser"); } },
    ...newTabDocs,
  ];
  const openNewTabUrl = (url: string) => {
    if (newTabAtom) {
      newTabOnToAtom(newTabAtom.id);
      setPendingTab(newTabAtom.sessionId, true);
      atomDocks.change(newTabAtom, (d) => expandAtomTab(d, "browser"));
      void openInBrowser(newTabAtom.sessionId, url, true).catch(() => undefined);
      return;
    }
    goAtoms(ATOMS_INBOX);
    setBoardToolView("browser");
    void openInBrowser(BOARD_TOOL_ROW, url, true).catch(() => undefined);
  };
  const atomsNewTab = newTabShown && !settingsOpen ? (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <NewTab key={litAtomsTab.id} context="atom" active cwd={null} tools={atomsNewTabTools}
        openFile={() => {}} openUrl={openNewTabUrl}
        close={() => (closeLitAtomsTab ? closeLitAtomsTab() : goAtoms(newTabAtom ? { kind: "atom", atomId: newTabAtom.id } : ATOMS_INBOX))} />
    </div>
  ) : null;
  const atomPageProps = {
    detailsOpen: !!shownAtomDock?.open && shownAtomDock.active === "atom", onToggleDetails: toggleAtomDetails,
    onMoveAtom: atoms.move,
    sidebarCollapsed: collapsed,
    inventory: atoms.inventory,
    error: atoms.error,
    act: atoms.act,
    harness,
    agents: atomAgents,
    selectedId: shownAtom?.id ?? null,
    boardCurrentAtomId: activeBoardRoute?.kind === "channel"
      ? boardChannels.find((channel) => channel.path === activeBoardRoute.path)?.atomId
      : undefined,
    onSelect: pickAtom,
    boardSections: <BoardSidebar followedByAtoms={!previewUI} overview={boardOverview.data} route={boardShown ? boardRoute : undefined}
      onOpen={pickBoard} onCreate={() => setCreatingBoardChannel(true)} onMoveChannel={boardOverview.move} />,
    tasks: atomTasks,
    status: atomStatus,
    thinking: (id: string) => atoms.activity.get(id)?.thinking ?? false,
    asking: askingSessions,
    uncovered: atomUncovered,
    chat: (atom: Atom) => atomChat(atom),
    composer: (atom: Atom) => atomComposer(atom),
    // The task's own card, menu cut to what suits an Atom (no `actions`).
    floating: (atom: Atom) => (
      <FloatingComposer
        item={atomItems.find((i) => i.sessionId === atom.sessionId) ?? null}
        title={atom.name}
        busy={paneState(atom.sessionId).busy}
        transcript={() => atomChat(atom, true)}
        composer={atomComposer(atom, true)}
        goToChat={() => changeAtomDock((d) => ({ ...d, main: "chat" }))}
      />
    ),
    onOpenSession: openInAtoms,
  };
  // The Atom a task belongs to keeps the Atoms list beside it, lit on that Atom.
  const rowAtomId = atomOfView(atomsView);
  const rowAtomShown = rowAtomId ? atoms.inventory?.atoms.find((a) => a.id === rowAtomId) : undefined;
  const atomList = <AtomList {...atomPageProps} currentId={rowAtomShown?.id ?? null} />;
  // A task draws its own session row, as on the Tasks page; an Atom's chat
  // and the Board draw theirs through `AtomTools` and `BoardTools`.
  const sessionTabs = sessionTabsPlace(atomsOpen, boardShown ? ATOMS_INBOX : atomsView);
  const presenceOf = (atom: Atom) =>
    atomPresence(atomStatus(atom.sessionId), !!atoms.activity.get(atom.sessionId)?.thinking, askingSessions.has(atom.sessionId), atomTasks(atom));
  // Group a conversation's tools beside its tab so shortcuts and drag work
  // across the whole row. Read labels live so renames reach open tabs.
  const atomsTabLook = (view: AtomsView): { label: string; icon: ReactNode } => {
    if (view.kind === "board") {
      const route = view.route;
      return {
        label: route.kind === "channel" ? route.path : BOARD_LABELS[route.kind],
        icon: <BoardRouteIcon route={route} className="size-3.5 shrink-0 text-muted-foreground"
          atom={route.kind === "channel" && boardChannels.some((channel) => channel.path === route.path && channel.atomId)} />,
      };
    }
    if (view.kind === "atom") {
      const atom = atoms.inventory?.atoms.find((a) => a.id === view.atomId);
      return atom
        ? { label: atom.name, icon: <AtomAvatar look={atom.look} presence={presenceOf(atom)} size={16} /> }
        : { label: "Atom", icon: <AtomAvatar look="carbon-blue" presence="idle" size={16} /> };
    }
    if (view.kind === "new") return { label: "New tab", icon: <PlusOutline18 className="size-3.5 shrink-0 text-muted-foreground" /> };
    return {
      // Before the index is read, a restored tab has no name yet.
      label: atomItems.find((i) => i.sessionId === view.sessionId)?.title || "Task",
      icon: atomStatus(view.sessionId) === "in_progress"
        ? <Orb state="working" label="Working" size={16} />
        : <ChatBubbleOvalLeftIcon className="size-4 shrink-0 text-muted-foreground" />,
    };
  };
  const closeLitAtomsTab = atomsTabs.tabs.length > 1 ? () => closeAtomsTab(atomsTabs.active) : undefined;
  const atomsSibling = (tab: AtomsTab): SiblingTab => ({
    key: tab.id,
    ...atomsTabLook(viewOf(tab)),
    active: tab.id === litAtomsTab.id,
    pick: () => switchAtomsTab(tab.id),
    close: atomsTabs.tabs.length > 1 ? () => closeAtomsTab(tab.id) : undefined,
  });
  const atomsRowFor = (lead: AtomsTab): RowSiblings => {
    const at = atomsTabs.tabs.indexOf(lead);
    const before = atomsTabs.tabs.slice(0, at).map(atomsSibling);
    const after = atomsTabs.tabs.slice(at + 1).map(atomsSibling);
    const move = (key: string, to: number) => {
      const order = reorderRow(before.map((t) => t.key), lead.id, after.map((t) => t.key), key, to);
      editAtomsTabs((st) => moveAtomsTab(st, key, order.indexOf(key)));
    };
    return {
      before,
      after,
      move,
      moveLead: lead.id !== litAtomsTab.id ? (to) => move(lead.id, to) : undefined,
    };
  };
  const atomsRow = atomsRowFor(litAtomsTab);
  // Keep the Board's tools beside the same Board tab while a New tab is lit.
  const boardTabs = newTabShown ? atomsTabs.tabs.filter((t) => viewOf(t).kind === "board") : [];
  const boardAnchor = boardTabs.find((t) => t.id === lastBoardTab.current) ?? boardTabs[0];
  const boardLeadTab = boardAnchor ?? litAtomsTab;
  const boardLead = atomsSibling(boardLeadTab);

  const sessionViewTabs: Omit<ComponentProps<typeof ViewTabs>, "active"> = {
    sessionId: browserSessionId,
    title: viewTitle,
    repoTabs: !!shownSession,
    designCanvas: selectedCanvas,
    fullTools: dock.full,
    fullTerminals: dock.fullTerminals,
    closeTerminal: (id) => terminalControls.current?.close(id),
    availableTools: tabs,
    openTool: showPanel,
    restoreTool: (tab) => changeDock((d) => ({ ...expandTab(d, tab), active: d.active === tab ? null : d.active })),
    closeTool: closeView,
    rename: mainGroup || !shownSession
      ? undefined
      : {
          title: shownSession.title,
          save: (title) =>
            void invoke("rename_session", { sessionId: shownSession.sessionId, title }).catch(
              (e) => console.error("rename failed", e),
            ),
        },
    tab: viewTab,
    onChange: setViewTab,
    working: busy,
  };

  const openPreviewThread: PreviewSearchProps["onOpen"] = (id, target) => {
    if (target === "tab") return openThreadTab(id);
    if (typeof target === "object" && "pull" in target) {
      setRequestedPull({ id, number: target.pull });
      target = "pr";
    } else if (target === "pr") setRequestedPull(undefined);
    if (!target && inspectManaged(id)) return;
    if (target === "pr" && previewAtom && sessionIndexItems.some(t => t.sessionId === id && t.parentSessionId === previewAtom)) {
      setPreviewPullId(id);
      showPanel("pr", previewAtom);
      return;
    }
    if (target === "pr") setPreviewPullId(undefined);
    goToSession(() => void selectAndLeaveCrew(id).then(() => {
      if (target === "pr") showPanel("pr", id);
      else if (target) openInFiles(id, target.file);
      else setViewTabs(prev => ({ ...prev, [id]: "chat" }));
    }));
  };

  useEffect(() => {
    if (!createdAtom) return;
    const sessionId = previewUI.atomSession(createdAtom);
    if (!sessionId && !atoms.error) return;
    setCreatedAtom(undefined);
    if (sessionId) goToSession(() => void selectAndLeaveCrew(sessionId));
    else setError(atoms.error);
  }, [createdAtom, previewUI, atoms.error]);

  const activityCards = (heatmap?: ProfileHeatmap) => (
    <HomeCards
      heatmap={heatmap}
      sessions={homeSessions}
      statusBySession={statusBySession}
      asking={askingSessions}
      prFor={prMarks.prFor}
      onOpenSession={previewUI ? openPreviewThread : (sessionId) => goToSession(() => void selectAndLeaveCrew(sessionId))}
      inScope={homeTokensInScope}
      onAgentRecordsSettings={() => openSettings("accounts")}
    />
  );

  return (
    <TooltipProvider>
    <DiffWorkerPool pair={codeThemePair} enabled={!demoUI}>
    <WorkspacePreview value={previewUI}>
    <WorkspaceData value={{ items: workspaceItems, prefetch: id => void ensureLoaded(id, false), drafts, projectPath, atoms: atoms.inventory?.atoms ?? [], projects, status: statusBySession,
      modelLabel: item => canvasModelFor(serverOfPath(item.cwd), item).model?.label ?? item.model,
      prFor: prMarks.prFor, pullOwner, pulls: requested && !focused ? [] : orderedPulls, selected: selectedSessionId, files: changesData.changes?.files.map(f => f.path) ?? [], error: setError }}>
    <PreviewNavigation value={openPreviewThread}>
    <BoardOwnerContext value={boardOverview.data?.owner}>
    {previewUI && commandMenu && <previewUI.Search initial={commandMenu} onClose={() => setCommandMenu(null)}
      status={selectedSessionId ? statusBySession[selectedSessionId] : undefined}
      threads={sidebarSessions} atoms={atoms.inventory?.atoms ?? []} selected={selectedSessionId}
      onNew={text => goToSession(() => {
        handleNewSession();
        if (text) appendToDraft(null, text);
        focusComposerEnd();
      })}
      onOpen={openPreviewThread}
      pages={{ home: openRailHome, design: openDesign, issues: openIssues, spaces: pagesEnabled ? openSpaces : undefined }}
      onFlags={handleSetSessionFlags} onUnread={markSessionUnread} onAtom={setAtomSource} onBoard={openAtoms}
      onAutomations={id => id ? void automateSession(id) : openAutomations()} onSettings={openSettings} onError={setError} />}
    {atomSource !== undefined && <NewAtomDialog source={atomSource ?? undefined} act={atoms.act} agents={atomAgents} harness={atomSource?.harness ?? harness}
      onClose={() => setAtomSource(undefined)}
      onCreated={atomId => {
        setAtomSource(undefined);
        setCreatedAtom(atomId);
      }} />}
    {atomsOpen && !settingsOpen && creatingBoardChannel && <CreateBoardChannelDialog onClose={() => setCreatingBoardChannel(false)}
      onCreate={async (path) => {
        const channel = await invoke<BoardChannelData>("board_create_channel", { path }, LOCAL);
        setCreatingBoardChannel(false);
        setCreatedBoardChannel(channel);
        boardOverview.refresh();
        pickBoard({ kind: "channel", path: channel.path });
      }} />}
    {/* Hidden, not unmounted, while settings take the window: transcripts,
        scroll pins and drafts wait here. `display: none` is also what takes
        the browser's native view down, its pane measuring zero. */}
    <div className={cn("h-full w-full", (profileOpen || (settingsOpen && settingsReady)) && "hidden")}>
    <AppShell
      rail={rail}
      sidebarMode={sidebarMode}
      page={<>
        {atomsOpen && <AtomsPage {...atomPageProps} active={atomChatOpen} fullView={atomFullView} mainHost={setAtomMainHost} boardActive={boardShown || newTabShown} boardBody={newTabShown ? atomsNewTab : boardBody} />}
        {automationsOpen && <Automations key={activeServer} server={activeServer} projects={spaceProjects}
          viewsHost={atomViewsHost} alignX={tabsStart}
          scoped={!!space} onSession={openAutomationSession}
          prefill={automationPrefill} onPrefillDone={() => setAutomationPrefill(null)} />}
        <MountOnce when={canvasHome || preview === "design"}>
          <div className={cn("min-w-0 flex-1", canvasHome ? "flex" : "hidden")}>
            <CanvasCommentTarget.Provider value={canvasComposerKey ? {
              draftKey: canvasComposerKey, send: async (text, capture) => { await sendFromCanvas(text, capture); },
            } : null}>
              <CanvasComposerSlot.Provider value={canvasComposer}>
              <CanvasInspectorSlot.Provider value={canvasSummary}>
                <CanvasLibrary key={canvasHomeVisit} library={canvasLibrary} projects={spaceProjects} collapsed={collapsed}
                  controlsOpen={canvasControlsOpen} visible={canvasHome && !settingsOpen}
                  onPeekHover={preview === "design" ? over => hoverPeek("design", over) : undefined}
                  onPeekNavigate={preview === "design" ? () => {
                    setDesignOpen(true);
                    setDesignPlace("home");
                    closeSettings();
                    if (!canvasLibrary.active) closePeek();
                  } : undefined}
                  onSidebarWidth={setCanvasSidebarWidth} onAttach={(onPicked) => setCanvasAttach({ onPicked })} />
              </CanvasInspectorSlot.Provider>
              </CanvasComposerSlot.Provider>
            </CanvasCommentTarget.Provider>
          </div>
        </MountOnce>
        {pagesEnabled && (
        <MountOnce when={spacesOpen || preview === "spaces"}>
          <SpacesView onSession={(id) => goToSession(() => void selectAndLeaveCrew(id))} active={spacesOpen && !settingsOpen} projects={projects} request={pageRequest} videoRequest={videoRequest} createSerial={pageCreateSerial}
            sidebarCollapsed={collapsed} onExpandSidebar={() => setCollapsed(false)}
            peek={preview === "spaces"} onPeekHover={over => hoverPeek("spaces", over)}
            onNavigate={openSpaces}
            onDockedWidth={setSpacesDrawn} closeTabRef={spaceTabCloser}
            visibleProjects={space ? spaceProjects.map((p) => p.path) : null}
            onClose={() => designOpen ? openCanvasHome() : setSpacesOpen(false)} />
        </MountOnce>
      )}</>}
      pageOpen={fullPageOpen || canvasHome || spacesOpen}
      pageWithSidebar={automationSidebar}
      // The issues page fills the column, so the centred empty-composer state
      // is wrong there even with no session selected.
      centered={!cloudTask && !shownSession && !issuesOpen && viewTab === "chat"}
      home={{ open: activityOpen, cards: profileOpen ? null : activityCards() }}
      panelLeft={panelSide === "left"}
      panelOpen={issuesOpen && !!pickedIssue}
      summaryLayoutRef={summary.ref}
      summaryDocked={summary.docks}
      summary={!previewAtom && summary.mode === "pinned" && !issuesOpen && viewTab === "chat" ? summaryCard : null}
      summaryOpen={summaryShown}
      summaryKey={summaryId ?? undefined}
      overlay={singleDrop && <DropZone region={singleDrop.region} label={singleDrop.label} />}
      sidebar={issuesOpen ? issuesSidebar : atomsOpen && atomTaskId && !previewUI ? atomList : homeSidebar}
      header={
        <div className="flex">
        <WindowToolbar fullscreen={fullscreen} className={cn("min-w-0 flex-1", terminalSession && dock.active && "@container/main-rail")}>
          {/* Always here, open or shut: the sidebar sits under this row now,
              so the toggle no longer has a strip of its own to live in. */}
          <div className="flex shrink-0 items-center">
            {navigation}
            {(!automationsOpen || automationSidebar) && <SidebarToggle onToggle={toggleSidebar} expanded={!collapsed} />}
          </div>

          {/* Divides the buttons from the tabs. Over the sidebar's edge it
              continues the strip's border up through the titlebar; with no
              sidebar, or a breadcrumb taking the tabs' place, it sits in the
              row before them. */}
          {/* Spaces draws its own sidebar, so its edge is `spacesDrawn`. */}
          {(!automationsOpen || automationSidebar) && <span
            aria-hidden
            className={cn("toolbar-divider h-4 w-px shrink-0 bg-hairline", separatorX > 0 && "absolute")}
            style={separatorX ? { left: separatorX } : undefined}
          />}

          {/* A hidden session has no sidebar row, so this is the way back to
              the crew it sits in. */}
          {breadcrumb && (
            <button
              type="button"
              onClick={() =>
                goToSession(() => void handleSelectSessionIndexItem(hiddenParent.sessionId))
              }
              className="max-w-40 shrink-0 cursor-pointer truncate text-ui text-muted-foreground transition-colors hover:text-foreground"
            >
              {hiddenParent.title} /
            </button>
          )}
          {/* Keep each strip's local state across page switches; hidden strips release their shortcuts. */}
          {canvasHome && !settingsOpen && <CanvasTabs library={canvasLibrary} alignX={tabsStart} />}
          <ViewTabs
            {...sessionViewTabs}
            active={sessionTabs === "titlebar" && !fullPageOpen && !issuesOpen && !spacesOpen && !settingsOpen && !designOpen}
            alignX={tabsStart}
            {...(atomsOpen && !boardShown && atomsView.kind === "task" ? {
              title: atomsTabLook(atomsView).label,
              closeChat: closeLitAtomsTab,
              siblings: atomsRow,
              onNewTab: openAtomsTab,
            } : {})}
          />
          {/* An Atom's chat draws its row here, from `AtomTools`. */}
          <div ref={setAtomViewsHost} className="contents" />
          {pagesEnabled && (
            <SpaceTabs state={spaceTabs} projects={projects} active={spacesOpen && !settingsOpen}
              onClose={(id) => spaceTabCloser.current(id)}
              alignX={tabsStart} />
          )}
          <IssueTabs state={issueTabs} visible={issuesOpen && !spacesOpen && !settingsOpen}
            alignX={tabsStart} />

          {terminalSession && fullTool && (
            <Button variant="ghost" size="sm" onClick={() => returnToSide(fullTool)}><Minimize2 />Exit full view</Button>
          )}
          {terminalSession && (
            <div role="group" aria-label="Session tools" className="flex shrink-0 items-center gap-0.5">
              {previewUI?.isAtom(terminalSession) && <HeaderIconButton label="Threads" expanded={visibleTool("threads")}
                onClick={() => { previewUI.threadDock.list(terminalSession); showPanel("threads"); }}>
                <SessionToolIcon tab="threads" className="size-4" />
              </HeaderIconButton>}
              <HeaderIconButton label="Changes" expanded={changesVisible} onClick={() => showPanel("changes")}>
                <FileDiff className="size-4" />
              </HeaderIconButton>
              <HeaderIconButton label="Terminal" shortcut="terminal.toggle" expanded={dock.active === "terminal" || !!fullTerminal} onClick={toggleTerminal}>
                <TerminalOutline18 className="size-4" />
              </HeaderIconButton>
              {tabs.filter((tab) => tab !== "changes" && tab !== "more").map(toolButton)}
            </div>
          )}
          {atomsOpen && shownAtom && shownAtomDock && (
            <AtomToolButtons atom={shownAtom} dock={shownAtomDock} onDock={(update) => { clearBoardSelection(); changeAtomDock(update); }}
              onOpenTerminal={openBoardTerminal && (() => openBoardTerminal("pane"))} />
          )}
          {canvasEditorOpen && canvasDock && (
            <HeaderIconButton label="Canvas chat" expanded={canvasChatVisible} onClick={() => canvasDock.setOpen(!canvasChatVisible)}>
              <MessageSquare className="size-4" />
            </HeaderIconButton>
          )}
          {canvasEditorOpen && (
            <PanelToggle
              label={canvasControlsOpen ? "Hide canvas controls" : "Show canvas controls"}
              expanded={canvasControlsOpen}
              onToggle={toggleCanvasControls}
            />
          )}
          {fullPageOpen || spacesOpen || canvasHome ? null : issuesOpen
            ? (
                <>
                  {activeIssueTab.kind === "issue" && (
                    <HeaderIconButton
                      label={`Open in ${activeIssueTab.ref.tracker === "github" ? "GitHub" : "Linear"}`}
                      onClick={() => void openUrl(activeIssueTab.ref.url)}
                    >
                      <ExternalLink className="size-3.5" />
                    </HeaderIconButton>
                  )}
                  {/* Only once something is open to close. Nothing on this page
                      can *open* the pane — a row does that — so a toggle drawn
                      at rest would be a control with one dead state. */}
                  {pickedIssue && <PanelToggle onToggle={() => setPickedFor(activeIssueTab.id, null)} />}
                </>
              )
            : shownSession ? (
                <div className="-ml-1.5 flex shrink-0 items-center gap-0.5">
                  {!previewAtom && viewTab === "chat" && <PinnedSummaryToggle
                    open={summaryShown}
                    onToggle={summary.toggle}
                    popover={summary.mode === "popover" ? summaryCard : undefined}
                    onOpenChange={summary.setOpen}
                    boundary={summary.canvas}
                  />}
                  {terminalSession && hasMoreTab && toolButton("more")}
                </div>
              ) : null}
        </WindowToolbar>
        {((terminalSession && dock.active) || (atomsOpen && !settingsOpen && shownAtomDock?.open)) && (
          <div ref={setSideRail} className="relative mr-2 flex shrink-0 items-center" data-tauri-drag-region="deep">
            <span aria-hidden className="pointer-events-none absolute left-0 h-4 w-px bg-hairline" />
          </div>
        )}
        </div>
      }
      terminal={<>
        <MountOnce when={boardOwnRow}>
          <BoardTools active={boardOwnRow && !settingsOpen} showTitleTools={!shownAtom && !newTabShown} viewsHost={atomViewsHost} mainHost={atomMainHost} alignX={tabsStart}
            siblings={boardAnchor ? atomsRowFor(boardAnchor) : atomsRow} lead={boardLead} bare={newTabShown && !boardAnchor} onNewTab={openAtomsTab} projects={projects} pages={pagesEnabled}
            view={boardToolView} setView={(view) => {
              if (boardAnchor) switchAtomsTab(boardAnchor.id);
              setBoardToolView(view);
            }} onOpenTerminal={openBoardTerminal}
            onAttach={(onPicked) => setCanvasAttach({ onPicked })} />
        </MountOnce>
        {atomsOpen && shownAtom && shownAtomDock ? (
        <AtomTools
          // Per chat, not per Atom: a reset is a new chat, and the pane's shells
          // and tool bodies are the old one's.
          key={`${shownAtom.id}:${shownAtom.sessionId}`} atom={shownAtom} dock={shownAtomDock} onDock={changeAtomDock}
          pane={paneState(shownAtom.sessionId)} item={atomItems.find((i) => i.sessionId === shownAtom.sessionId) ?? null}
          rail={sideRail} mainHost={boardOwnRow ? null : atomMainHost} viewsHost={boardOwnRow ? null : atomViewsHost}
          siblings={atomsRow} onNewTab={openAtomsTab} closeChat={closeLitAtomsTab} alignX={tabsStart} presence={presenceOf(shownAtom)} visible={!settingsOpen && !boardShown} projects={projects}
          onStopTask={(taskId) => void handleStopTask(taskId, shownAtom.sessionId)}
          openFullTerminal={!boardShown && !settingsOpen && boardTerminalRequest === shownAtom.sessionId
            ? () => setBoardTerminalRequest((current) => current === shownAtom.sessionId ? undefined : current)
            : undefined}
          pages={pagesEnabled}
          details={
            <AtomPanel atom={shownAtom} tasks={atomTasks(shownAtom)}
              open={!boardShown && !settingsOpen && (shownAtomDock.main === "atom" || (shownAtomDock.open && shownAtomDock.active === "atom"))}
              presence={atomPresence(atomStatus(shownAtom.sessionId), !!atoms.activity.get(shownAtom.sessionId)?.thinking, askingSessions.has(shownAtom.sessionId), atomTasks(shownAtom))}
              agents={atomAgents} onSwitchAgent={agentPickerFor(shownAtom)}
              favorite={shownAtom.favorite} onToggleFavorite={() => toggleFavorite(atoms.inventory?.atoms ?? [], shownAtom, atoms.move)}
              favoriteRefusal={favoritesFull(atoms.inventory?.atoms ?? []) ? FAVORITES_FULL : undefined}
              act={atoms.act} onOpenSession={openInAtoms} />
          } />
      ) : terminalSession && !boardShown && (dock.active || dock.fullTerminals.length > 0 || fullTerminalAsked) && <Suspense fallback={null}>
        <TerminalPane key={terminalSession} sessionId={terminalSession} hide={hideDock}
          openFull={fullTerminalAsked ? () => setFullTerminalAsked(false) : undefined}
          previewPullId={previewPull?.sessionId} refresh={demoUI && dock.active === "pr" ? null : panelRefresh} sideOpen={!!dock.active} fullHost={fullTerminalHost} fullId={fullTerminal?.id}
          fullTabs={dock.fullTerminals} controls={terminalControls} expandTerminal={expandTerminal}
          browserSession={browserSessionId} rail={sideRail} contentHost={setSideHost} views={dock.side}
          selectedView={dock.active === "terminal" ? null : dock.active} terminals={dock.terminals}
          showView={showPanel} expandView={expandView} closeView={closeView}
          showTerminal={showTerminal} onTerminalList={(tabs) => {
            changeDock((d) => reconcileTerminals(d, tabs));
            setViewTabs((prev) => {
              const current = prev[terminalSession];
              if (!current || !isTerminalView(current) || tabs.some((tab) => terminalView(tab.id) === current)) return prev;
              return { ...prev, [terminalSession]: "chat" };
            });
          }} />
      </Suspense>}
      </>}
      panel={
        // The pane describes whatever the main column is showing. On the issues
        // page that is an issue and never a session — which is the whole reason
        // the session's pane is hidden there: left up, it went on describing
        // changes and a pull request belonging to work the reader had left.
        issuesOpen ? (
          <RightPanel
            side={panelSide}
            open={!!pickedIssue}
            // A word rather than a tab row: there is one thing in this pane
            // and nothing to switch to. "Details" and not "Issue", which would
            // name the tab this replaced and say the same thing as the pane's
            // own contents.
            heading="Details"
            tab="issue"
            onTabChange={() => {}}
            refresh={{
              onRefresh: pickedIssueData.refresh,
              loading: pickedIssueData.loading,
            }}
            // In the strip rather than on the issue's own row, beside Refresh:
            // it acts on the issue the pane is showing, which is the pane's
            // whole subject — the same slot Open takes for a session.
            actions={
              pickedIssue && (
                <>
                  <Button variant="secondary" size="xs" onClick={() => workOnIssue(pickedIssue)}>
                    Work on it
                    <Plus data-icon="inline-end" />
                  </Button>
                  {/* Moves the issue out of the pane into a tab of its own,
                      so the pane closes behind it. */}
                  <HeaderIconButton
                    label="Open full view"
                    size="icon-xs"
                    onClick={() => {
                      const issue = pickedIssue;
                      setPickedFor(activeIssueTab.id, null);
                      editIssueTabs((s) => openIssueTab(s, issue));
                    }}
                  >
                    <CaretMaximizeDiagonalOutline12 className="size-3" />
                  </HeaderIconButton>
                </>
              )
            }
          >
            <TabBody active>
              <MountOnce when>
              <IssuePanel
                // No session, so no link to remove — the row draws its open-in-
                // tracker button and nothing else.
                sessionId={null}
                issues={pickedIssueRefs}
                onUnlink={() => {}}
                details={pickedIssueData.details}
                loading={pickedIssueData.loading}
                unavailable={pickedIssueData.unavailable}
              />
              </MountOnce>
            </TabBody>
          </RightPanel>
        ) : null
      }
      footer={
        // Under the transcript on Chat alone. Every other tab floats it in a
        // card naming the session it sends into, since a bare composer there
        // would write to a conversation the reader can't see.
        issuesOpen || cloudTask || viewTab !== "chat" ? null : <>
          {previewUI.AtomStatus && previewAtom && <previewUI.AtomStatus key={previewAtom} sessionId={previewAtom} />}
          {composer(false)}
        </>
      }
      // A new task's full browser floats one too, with no session behind it yet.
      float={canvasFullTab ? null : floatingComposer}
    >
      {/* Hidden rather than unmounted, like everything else in this column:
          the list, its filters and its scroll survive a trip into a session and
          back, which is the trip this page exists to make. */}
      <TabBody active={issuesOpen}>
        <MountOnce when={issuesOpen}>
        {/* Every tab stays mounted and hides, so each list keeps its query
            and scroll and each issue its place. */}
        {issueTabs.tabs.map((tab) => {
          const shown = tab.id === issueTabs.active;
          return (
            <div key={tab.id} className={cn("min-h-0 min-w-0 flex-1 flex-col", shown ? "flex" : "hidden")}>
              {tab.kind === "list" ? (
                <IssuesView
                  active={issuesOpen && shown}
                  picked={pickedByTab[tab.id] ?? null}
                  onPick={(issue) => setPickedFor(tab.id, issue)}
                  onWorkOn={workOnIssue}
                  // The shown list alone answers ⌘R and the toolbar's Refresh.
                  refreshRef={shown ? issuesRefreshRef : undefined}
                  initialQuery={tab.query}
                  appliedQuery={appliedIssueQueries[tab.id] ?? null}
                  searchRequest={issueSearchRequest?.tabId === tab.id ? issueSearchRequest.serial : 0}
                  tracker={tab.tracker}
                  onTrackerChange={(tracker) => editIssueTabs((s) => updateListTab(s, tab.id, { tracker }))}
                  onQueryChange={(query, label) =>
                    editIssueTabs((s) => updateListTab(s, tab.id, { query, label }))
                  }
                  connected={integrations.connected}
                  onConnect={integrations.connect}
                  connecting={integrations.busy}
                  connectError={integrations.error}
                  onRecheckGithub={integrations.recheckGithub}
                />
              ) : (
                <IssueTabView
                  issue={tab.ref}
                  active={issuesOpen && shown}
                  refreshRef={issueTabRefreshRef}
                  onWorkOn={workOnIssue}
                />
              )}
            </div>
          );
        })}
        </MountOnce>
      </TabBody>

      {/* Hidden rather than unmounted, the same bargain the right panel's tabs
          make: the transcript keeps its scroll position and its highlighted
          diffs, and the repo view keeps its selection and its reads. */}
      <TabBody active={!issuesOpen && viewTab === "chat"}>
      {cloudTask && cloudTeam && cloudOverview ? (
        <CloudTaskChat key={cloudTask.id} w={cloudTeam} m={cloudTask} overview={cloudOverview} close={() => selectCloudTask("")} />
      ) : mainGroup ? (
        <SplitView
          columns={paneColumns}
          focusedId={selectedSessionId}
          paneState={paneState}
          groups={spaceGroups}
          onFocus={(id) => void handleSelectSessionIndexItem(id)}
          onClose={closeSessionPane}
          onDrop={dropSession}
          active={!issuesOpen && viewTab === "chat"}
          chat={paneChat}
        />
      ) : (
      // The single view is one drop target: a row let go here opens beside
      // the selected session, on whichever side it was let go.
      <div
        className="relative flex min-h-0 flex-1 flex-col"
        {...{ [DROP_ATTR]: selectedSessionId ?? undefined }}
      >
      {/* `paneState` rather than the selected session's own fields, which are
          the same values read off the same maps — it is what lets this draw
          the crew's anchor while something else is selected, and it is the
          function every other transcript in the app already goes through.

          Dimmed on the same rule as a crew row, since while the composer is
          pointed at a crew session this column is one of the transcripts
          giving way. */}
      <div
        // Pointerdown bubbles here before the click it precedes, so a control
        // inside the transcript acts on an already-focused session; keyboard
        // focus entering it is the same claim. Only where it is not already
        // the one selected, which with no crew up is always.
        onPointerDown={() =>
          mainSessionId && mainSessionId !== selectedSessionId && focusSession(mainSessionId)
        }
        onFocus={() =>
          mainSessionId && mainSessionId !== selectedSessionId && focusSession(mainSessionId)
        }
        className={cn(
          "min-h-0 flex-1 transition-opacity duration-150 ease-out",
          composing && mainSessionId !== selectedSessionId && "opacity-35",
        )}
      >
        {/* A transcript its server has not answered for yet; the reconnect
            loads it. One already loaded keeps drawing what it has. */}
        {offlineServer && !selectedSession && mainSessionId === selectedSessionId ? (
          <TranscriptSkeleton />
        ) : (
          <AtomConversation value={mainSessionId === selectedSessionId ? atomContext : null}>
          <Chat
            {...paneState(mainSessionId ?? "")}
            {...paneChat}
            canReply={!!conversation && !managedTask}
            onStop={mainSessionId === selectedSessionId ? handleInterrupt : undefined}
            childAsks={askOwner && askOwner === mainSessionId ? atomChildCards : undefined}
            crowded={!collapsed && (panelShown || crewUp || (issuesOpen && !!pickedIssue))}
            // Its own chords only while the composer is pointed here — the same
            // gate a split pane takes, since Stop and scroll-to-bottom act on
            // the session being written to.
            active={!designOpen && !issuesOpen && viewTab === "chat" && mainSessionId === selectedSessionId}
          />
          </AtomConversation>
        )}
      </div>
      {singleDrop && <DropZone region={singleDrop.region} label={singleDrop.label} />}
      </div>
      )}
      </TabBody>

      {fullTerminal && terminalSession && <div ref={setFullTerminalHost} aria-label={terminalLabel(fullTerminal)}
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background" />}
      {shownSession && <>
        {dock.side.includes("browser") && (
          <SessionToolBody side={dock.active === "browser" ? sideHost : null} full={false}>
            <Suspense fallback={null}><BrowserPane sessionId={browserSessionId}
              active={sessionToolsVisible && dock.active === "browser" && !fullBrowserOpen} mode="panel" /></Suspense>
          </SessionToolBody>
        )}
        {[...dock.side, ...dock.full].map((tab) => {
          if (tab === "changes" || tab === "browser") return null;
          return <SessionToolBody key={shownSession.sessionId + "/" + tab}
            side={dock.active === tab ? sideHost : null} full={sessionToolsVisible && viewTab === tab}>
            <Suspense fallback={null}>{toolBodies && toolBodies[tab]}</Suspense>
          </SessionToolBody>;
        })}
      </>}
      {selectedSession && (
        // Keyed by session so the selection, the sub-tab and the commit box
        // reset with it. Cheap to remount: the reads behind it are cached by
        // tree id at module level and survive the unmount.
        <TabBody active={!issuesOpen && viewTab === "changes"}>
          <MountOnce when={changesVisible}>
          <ChangesView
            key={selectedSession.sessionId}
            cwd={selectedSession.cwd}
            active={changesVisible}
            sideHost={dock.active === "changes" ? sideHost : null}
            latestRange={latestRange}
            summaryDiff={summaryDiff?.session === selectedSession.sessionId ? summaryDiff : null}
            revision={turnRevision}
            writeRevision={writeRevision}
            busy={busy}
          />
          </MountOnce>
        </TabBody>
      )}

      <TabBody active={fullBrowserOpen}>
        <MountOnce when={fullBrowserOpen}>
          <BrowserPane
            sessionId={browserSessionId}
            active={fullBrowserOpen}
            mode="full"
          />
        </MountOnce>
      </TabBody>

      {selectedSession && (
        // Keyed by session so the expanded tree resets with it. The tab strip
        // does not: its store is per session and outlives the remount, so what
        // comes back is that session's own files.
        <TabBody active={!issuesOpen && viewTab === "files"}>
          <MountOnce when={!issuesOpen && viewTab === "files"}>
          <FilesView
            key={selectedSession.sessionId}
            sessionId={selectedSession.sessionId}
            cwd={selectedSession.cwd}
            active={!issuesOpen && viewTab === "files"}
            revision={turnRevision}
          />
          </MountOnce>
        </TabBody>
      )}
      <DocTabBodies row={browserSessionId} tab={viewTab} projects={projects}
        visible={!issuesOpen && !spacesOpen && !settingsOpen && !designOpen && !fullPageOpen} />
      {isNewTabView(viewTab) && <TabBody active={!issuesOpen}>
        <NewTab
          key={`${browserSessionId}/${viewTab}`}
          context="session"
          active={!issuesOpen && !spacesOpen && !settingsOpen && !designOpen}
          cwd={shownSession?.cwd ?? null}
          tools={newTabTools}
          openFile={(path) => {
            settleNewTab(browserSessionId, viewTab);
            openInFiles(browserSessionId, path);
            setViewTab("files");
          }}
          openUrl={openUrlFromNewTab}
          close={() => {
            if (!closeActiveTab()) setViewTab("chat");
          }}
        />
      </TabBody>}
    </AppShell>
    </div>
    {collapsed && <MountOnce when={preview === "home"}>
      <FloatingSidebar open={preview === "home"} onHover={over => hoverPeek("home", over)}>{homeSidebar}</FloatingSidebar>
    </MountOnce>}
    {preview === "issues" && <FloatingSidebar onHover={over => hoverPeek("issues", over)}>{issuesSidebar}</FloatingSidebar>}
    {/* Outside `AppShell` on purpose: it is fixed to the window rather than
        placed in the layout, and the shell has no slot that isn't a pane. */}
    <NoticeStack
      onSelect={activateNotice}
      onOpenDrafts={() => {
        setDesignOpen(false);
        setShowArchived(false);
        setDraftsShown(true);
      }}
      onOpenPr={(id) => {
        void openFromNotice(id);
        showPanel("pr", id);
      }}
      onDeleteWorktree={(id) => removeWorktree(id)}
    />
    {whatsNew && (
      <WhatsNewCard
        release={whatsNew.release}
        onDismiss={() => closeWhatsNew(false)}
        onView={() => closeWhatsNew(true)}
      />
    )}
    {pagesEnabled && <MountOnce when={pagePickerOpen}>
      <PageMentionPicker contextKey={`${composerKey ?? "new"}:${activeServer}`} open={pagePickerOpen} onOpenChange={setPagePickerOpen}
        visibleProjects={space ? spaceProjects.map((p) => p.path) : null} onSelect={referencePage} />
    </MountOnce>}
    {move.dialog}
    {canvasAttach && <AttachProjectDialog open onClose={() => setCanvasAttach(null)} initialServer={activeServer} projects={projects}
      onAttached={async (server, list) => {
        const path = await handleAttachProject(server, list, space);
        if (path) canvasAttach.onPicked?.(path);
      }} />}
    <DragGhost />
    <QuitDialog />
    <LinkDialog />
    <WorkspaceDialog />
    {profileOpen && (
      <ProfilePage profile={userProfile} onSave={saveProfile} onClose={closeSettings} rail={rail}
        navigation={navigation} activity={activityCards} fullscreen={fullscreen}
        onAgentRecordsSettings={() => openSettings("accounts")} />
    )}
    {/* Mounted here rather than in the sidebar, which unmounts whole when it
        collapses and would take ⌘, with it. Not before idle, see
        `settingsWarm`. */}
    <MountOnce when={settingsOpen || settingsWarm}>
    <SettingsPage
      open={settingsOpen && !profileOpen}
      collapsed={collapsed}
      onClose={closeSettings}
      tab={settingsTab === "profile" ? "appearance" : settingsTab}
      onTabChange={(tab) => { setSettingsFocus(null); setSettingsTab(tab); }}
      focus={settingsFocus}
      projectSetup={projectSetup?.workspace === cloudTeam?.id ? projectSetup?.project : undefined}
      onFocused={settingsFocused}
      onOpenBoardChannel={(path) => {
        openAtoms();
        pickBoard({ kind: "channel", path });
      }}
      rail={rail}
      navigation={<>{navigation}<SidebarToggle onToggle={toggleSidebar} /></>}
      fullscreen={fullscreen}
      // Every project, not the active space's: this is where a project is filed
      // into one, and a list narrowed by the space would hide exactly the rows
      // somebody opens it to move.
      projects={projects}
      spaces={spaces}
      profileAppearances={profileAppearances}
      onProfileAppearanceChange={setProfileAppearance}
      onProjectAppearanceChange={setProjectAppearance}
      onSetProjectSpace={setProjectSpace}
      onRemoveProject={handleRemoveProject}
      onCreateSpace={createSpace}
      onRenameSpace={renameSpace}
      onRemoveSpace={removeSpace}
      onMoveSpace={moveSpaceBy}
      onMoveProject={moveProject}
      autoHidePanel={autoHidePanel}
      onAutoHidePanelChange={setAutoHidePanel}
      panelSide={panelSide}
      onPanelSideChange={setPanelSide}
      integrations={integrations}
      updateStatus={updateStatus}
      updateManual={updateManual}
      updateBlocked={anyRunning}
      onCheckUpdates={checkForUpdates}
      onInstallUpdate={installUpdate}
      updateChannel={updateChannel}
      onBetaUpdatesChange={setBetaUpdates}
      // Where the Accounts tab runs its probes and opens its terminal: the
      // selected session's directory, the picked project otherwise. Empty is
      // ordinary — a new task has no session yet. This Mac's alone: the tab
      // signs agents in through a terminal here, which a remote server's
      // agents cannot use.
      cwd={composerCwd && serverOfPath(composerCwd) === LOCAL ? composerCwd : ""}
    />
    <SettingsReady onReady={setSettingsReady} />
    </MountOnce>
    <WorktreeDialog
      prompt={worktreePrompt}
      onConfirm={(sessionId) => removeWorktree(sessionId)}
      onClose={() => setWorktreePrompt(null)}
    />
    {serverUpdateDialog}
    </BoardOwnerContext>
    </PreviewNavigation>
    </WorkspaceData>
    </WorkspacePreview>
    </DiffWorkerPool>
    </TooltipProvider>
  );
}

export default App;
