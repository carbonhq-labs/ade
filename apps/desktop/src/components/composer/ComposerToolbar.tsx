import type { CloudPicker } from "@/hooks/useCloud";
import type { ReactNode } from "react";
import { FileText, Plus } from "lucide-react";

import BranchSwitchDialog from "@/components/composer/BranchSwitchDialog";
import ContextMeter, { LiveContextMeter } from "@/components/composer/ContextMeter";
import ModelSelector from "@/components/composer/ModelSelector";
import AgentModeSelector from "@/components/composer/AgentModeSelector";
import { isAcp } from "@/lib/acpAgents";
import PermissionSelector, {
  offersPermissionModes,
} from "@/components/composer/PermissionSelector";
import ProjectSelector from "@/components/composer/ProjectSelector";
import WorktreeMenu from "@/components/composer/WorktreeMenu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import type { ServerId } from "@/lib/transport";
import ShortcutKeys from "@/components/ShortcutKeys";
import { lockedMidTurn } from "@/lib/liveControls";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type {
  ApprovalPolicy,
  BranchList,
  Effort,
  Harness,
  Model,
  ModelId,
  Project,
} from "@/types/events";

export type ComposerToolbarProps = {
  /// The server sends go to — the session's, else the picked project's.
  server: ServerId;
  /// Creation-time only, like project and branch: it decides which child runs.
  harness: Harness;
  onHarnessChange: (harness: Harness) => void;

  models: Model[];
  modelId: ModelId;
  effort: Effort | null;
  /// Whether the session runs at its agent's faster tier. Sits beside the model
  /// rather than in a control of its own: it is per *model* on both agents that
  /// have one, so the picker that names the model is where it belongs.
  fast: boolean;
  onFastChange: (fast: boolean) => void;
  /// What the harness said about fast mode last turn, if it said anything.
  fastNote: string | null;
  onModelChange: (modelId: ModelId, effort: Effort | null) => void;
  onRefreshModels: () => void;
  onReloadModels: () => void;
  onSeedProvider: (provider: string) => void;
  loadingModels: boolean;

  permissionMode: ApprovalPolicy;
  onPermissionModeChange: (mode: ApprovalPolicy) => void;

  managed?: import("@/lib/taskOptions").Destination;
  cloud?: CloudPicker;
  destinationAbove?: boolean;
  existingCheckout?: string;
  projectPicker?: ReactNode;
  projects: Project[];
  projectPath: string | null;
  onSelectProject: (path: string | null) => void;
  onAttachProject: (server: ServerId, list: Project[]) => void;

  branches: BranchList | null;
  branch: string | null;
  onSelectBranch: (branch: string) => void;
  /// The picker opening, which fetches so the list matches GitHub.
  onOpenBranches: () => void;

  /// Set while a switch waits on the uncommitted-changes prompt.
  pendingBranch: string | null;
  onConfirmBranchSwitch: (stash: boolean) => void;
  onCancelBranchSwitch: () => void;

  useWorktree: boolean;
  onToggleWorktree: () => void;

  /// Opens the file picker. The attachments themselves are held in a
  /// module-level store keyed by session, not passed through here — this row is
  /// handed to `ChatInput` as an opaque node, so the two cannot share props.
  onAttach: () => void;
  onMentionPage?: () => void;

  /// How full the model's context is, or `null` before any turn has reported
  /// it. Sits at the far end of the row rather than among the pickers: it
  /// reports rather than sets, and nothing here changes it.
  contextUsage: { used: number; max: number } | null;

  /// Project and worktree settings are fixed at creation.
  isNewSession: boolean;

  /// Whether this session's turn is in flight. Only the fx provider switch
  /// reads it — it is the one control here that moves the child on the click
  /// rather than at the next send.
  busy: boolean;
  sessionId?: string | null;

  /// Puts the model picker at the row's right end instead of its start. The
  /// new-task card shares this row with dictation and Send, and the row reads
  /// as two groups: where the task runs on the left, what runs it and the
  /// button that starts it on the right.
  modelLast?: boolean;

  /// Extra controls after the attach button, for a surface with an action of
  /// its own — the canvas composer's image generation.
  extra?: ReactNode;
};

/// The composer's control row. Model and permission change a running session in
/// place; project, branch, and worktree decide where it starts and disappear
/// once it has — a control that can never be used is noise, and the session
/// header already shows the project and branch. Its own spacing from the card is
/// the caller's, since only the caller knows which side of it the row sits on.
export default function ComposerToolbar({
  server,
  harness,
  onHarnessChange,
  models,
  modelId,
  effort,
  fast,
  fastNote,
  onFastChange,
  onModelChange,
  onRefreshModels,
  onReloadModels,
  onSeedProvider,
  loadingModels,
  permissionMode,
  onPermissionModeChange,
  cloud, managed,
  destinationAbove,
  existingCheckout,
  projectPicker,
  projects,
  projectPath,
  onSelectProject,
  onAttachProject,
  branches,
  branch,
  onSelectBranch,
  onOpenBranches,
  pendingBranch,
  onConfirmBranchSwitch,
  onCancelBranchSwitch,
  useWorktree,
  onToggleWorktree,
  onAttach,
  onMentionPage,
  contextUsage,
  isNewSession,
  busy,
  sessionId = null,
  modelLast = false,
  extra,
}: ComposerToolbarProps) {
  const model = (
    <ModelSelector
      server={server}
      harness={harness}
      onHarnessChange={onHarnessChange}
      models={isAcp(harness) ? [] : models}
      modelId={modelId}
      effort={isAcp(harness) ? null : effort}
      fast={fast}
      fastNote={fastNote}
      onFastChange={onFastChange}
      isNewSession={isNewSession}
      busy={busy}
      onChange={onModelChange}
      onRefreshModels={onRefreshModels}
      onReloadModels={onReloadModels}
      onSeedProvider={onSeedProvider}
      loadingModels={loadingModels}
    />
  );

  return (
    // The floating composer reads this to keep its card wide enough for the row.
    <div data-composer-toolbar className="flex min-w-0 items-center gap-0.5 px-1">
      {/* No radius override: `icon-sm` already carries the app's rounded-square,
          and a circle here would be the one round control in a row of them. */}
      {onMentionPage ? <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild><Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Add context"
            className="text-muted-foreground"
          >
            <Plus />
          </Button></DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">
          Add context
          <ShortcutKeys ids={["attach"]} />
        </TooltipContent>
      </Tooltip>
      {/* The default width is the trigger's, a lone icon here, so the rows wrapped. */}
      <DropdownMenuContent align="start" className="w-max">
        <DropdownMenuItem onSelect={onAttach}><Plus />Attach files<ShortcutKeys ids={["attach"]} className="ml-auto" /></DropdownMenuItem>
        <DropdownMenuItem onSelect={onMentionPage}><FileText />Reference a Page</DropdownMenuItem>
      </DropdownMenuContent>
      </DropdownMenu> : <Tooltip><TooltipTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label="Attach files" className="text-muted-foreground" onClick={onAttach}><Plus /></Button></TooltipTrigger><TooltipContent side="top">Attach files<ShortcutKeys ids={["attach"]} /></TooltipContent></Tooltip>}

      {extra}

      {!modelLast && model}

      {isNewSession && !destinationAbove && (projectPicker ?? (
        <ProjectSelector
          cloud={cloud} managed={managed}
          projects={projects}
          value={projectPath}
          onSelect={onSelectProject}
          onAttached={onAttachProject}
        />
      ))}

      {offersPermissionModes(harness) && (
        <PermissionSelector
          harness={harness}
          value={permissionMode}
          onChange={onPermissionModeChange}
          locked={lockedMidTurn(harness, "stance", busy)}
        />
      )}
      {isAcp(harness) && (
        <AgentModeSelector
          key={`${server}:${sessionId ?? harness}`}
          server={server}
          harness={harness}
          sessionId={sessionId}
          locked={lockedMidTurn(harness, "stance", busy)}
        />
      )}

      {isNewSession && !destinationAbove && projectPath && !cloud?.state && !managed?.active && (
        <div className="relative flex items-center">
          {existingCheckout && <span className="max-w-32 truncate text-ui text-muted-foreground">{existingCheckout}</span>}
          <WorktreeMenu
            key={projectPath}
            useWorktree={useWorktree}
            onToggleWorktree={onToggleWorktree}
            branches={existingCheckout ? null : branches}
            branch={branch}
            onSelectBranch={onSelectBranch}
            onOpenBranches={onOpenBranches}
            disabled={pendingBranch !== null}
          />
          <BranchSwitchDialog
            target={pendingBranch}
            dirty={branches?.dirty ?? 0}
            onConfirm={onConfirmBranchSwitch}
            onCancel={onCancelBranchSwitch}
          />
        </div>
      )}

      {(contextUsage || sessionId) && (
        <div className="ml-auto">
          {!contextUsage && sessionId && harness === "claude_code"
            ? <LiveContextMeter key={`${server}:${sessionId}`} sessionId={sessionId} server={server} busy={busy} />
            : <ContextMeter reading={contextUsage} />}
        </div>
      )}

      {modelLast && <div className="ml-auto flex min-w-0 items-center">{model}</div>}
    </div>
  );
}
