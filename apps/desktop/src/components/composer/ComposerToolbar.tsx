import { useWorkspacePreview } from "@/components/WorkspacePreview";
import type { CloudPicker } from "@/hooks/useCloud";
import type { ReactNode } from "react";
import { FileText, GitBranch, Plus } from "lucide-react";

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
import ConversationMachine, { type MachineMenu } from "./ConversationMachine";
import { SpendPopover } from "../workspace/SpendPopover";
import { similar, useSessionDerived } from "@/lib/sessionStore";
import { costLabel, sessionSpend } from "@/lib/apiCost";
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
} & (
  | { onAttach: () => void; onMentionPage?: () => void; conversation?: never }
  | { onAttach?: never; onMentionPage?: never; conversation: { branch: string | null; tokens?: number; machine?: MachineMenu; switchingTo?: Harness; handoffLocked?: boolean } }
);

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
  conversation,
  contextUsage,
  isNewSession,
  busy,
  sessionId = null,
  modelLast = false,
  extra,
}: ComposerToolbarProps) {
  const preview = useWorkspacePreview();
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
      switchingTo={conversation?.switchingTo}
      allowHandoff={!!conversation && !conversation.machine?.progress && !conversation.handoffLocked}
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
    <div data-composer-toolbar data-conversation={conversation ? "" : undefined} className="flex min-w-0 items-center gap-0.5 px-1">
      {onAttach && <AddContext onAttach={onAttach} onMentionPage={onMentionPage} />}
      {extra}

      {!modelLast && model}
      {conversation && (preview?.demo && sessionId ? <preview.Machine key={sessionId} sessionId={sessionId} /> :
        <ConversationMachine key={sessionId} server={server} menu={conversation.machine} />)}
      {conversation?.branch && <span className="conversation-branch inline-flex min-w-0 items-center gap-1 px-1">
        <GitBranch className="size-3.5 shrink-0" />
        <span className="truncate" title={conversation.branch}>{conversation.branch}</span>
      </span>}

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
          locked={!!conversation?.switchingTo || lockedMidTurn(harness, "stance", busy)}
        />
      )}
      {isAcp(harness) && (
        <AgentModeSelector
          key={`${server}:${harness}:${sessionId}`}
          server={server}
          harness={harness}
          sessionId={sessionId}
          locked={!!conversation?.switchingTo || lockedMidTurn(harness, "stance", busy)}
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
        <div className="ml-auto flex items-center">
          {!contextUsage && sessionId && harness === "claude_code"
            ? <LiveContextMeter key={`${server}:${sessionId}`} sessionId={sessionId} server={server} busy={busy} />
            : <ContextMeter reading={contextUsage} />}
          {conversation && (preview?.ComposerUsage && sessionId
            ? <preview.ComposerUsage key={sessionId} sessionId={sessionId} />
            : <ConversationSpend modelId={modelId} sessionId={sessionId} tokens={conversation.tokens} />)}
        </div>
      )}

      {modelLast && <div className="ml-auto flex min-w-0 items-center">{model}</div>}
    </div>
  );
}

export function AddContext({ onAttach, onMentionPage }: { onAttach: () => void; onMentionPage?: () => void }) {
  const label = onMentionPage ? "Add context" : "Attach files";
  const button = (
    <Button type="button" variant="ghost" size="icon-sm" aria-label={label}
      className="text-muted-foreground" onClick={onMentionPage ? undefined : onAttach}>
      <Plus />
    </Button>
  );
  const trigger = (
    <Tooltip>
      <TooltipTrigger asChild>
        {onMentionPage ? <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger> : button}
      </TooltipTrigger>
      <TooltipContent side="top">{label}<ShortcutKeys ids={["attach"]} /></TooltipContent>
    </Tooltip>
  );
  if (!onMentionPage) return trigger;
  return (
    <DropdownMenu>
      {trigger}
      <DropdownMenuContent align="start" className="w-max">
        <DropdownMenuItem onSelect={onAttach}><Plus />Attach files<ShortcutKeys ids={["attach"]} className="ml-auto" /></DropdownMenuItem>
        <DropdownMenuItem onSelect={onMentionPage}><FileText />Reference a Page</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ConversationSpend({ sessionId, modelId, tokens }: { sessionId: string | null; modelId: string; tokens?: number }) {
  const spend = useSessionDerived(sessionId, sessionSpend, similar);
  const cost = costLabel(spend, modelId, tokens);
  const detail = spend?.breakdown ?? { input: 0, output: 0, cached: 0, writes: 0, hit: 0, rows: [] };
  const total = Math.max(tokens ?? 0, detail.input + detail.output + detail.writes) + detail.cached;
  if (!total && !cost) return null;
  return <SpendPopover spend={{ ...detail, total, api: cost ?? "Unavailable" }} value={cost}/>;
}
