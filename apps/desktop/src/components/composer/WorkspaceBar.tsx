import { useEffect, useState } from "react";
import { Check, ChevronRight, Database, Folder, FolderPlus, GitBranch } from "lucide-react";
import { appendToDraft } from "@/hooks/useDraft";
import type { ExistingWorktree } from "@/hooks/useDrafts";
import { focusComposerEnd } from "@/lib/composerFocus";
import { invoke, readablePath } from "@/lib/transport";
import { pathBasename } from "@/lib/paths";
import BranchSelector from "./BranchSelector";
import BranchSwitchDialog from "./BranchSwitchDialog";
import type { ComposerToolbarProps } from "./ComposerToolbar";
import ProjectSelector from "./ProjectSelector";
import "./workspace.css";

export type DestinationProps = Pick<ComposerToolbarProps,
  "projects" | "projectPath" | "onSelectProject" | "onAttachProject" | "cloud" | "managed" |
  "branches" | "branch" | "onSelectBranch" | "onOpenBranches" | "pendingBranch" |
  "onConfirmBranchSwitch" | "onCancelBranchSwitch" | "useWorktree">;

function WorktreeList({ project, selected, onPick }: {
  project: string;
  selected: ExistingWorktree | null;
  onPick: (tree: ExistingWorktree) => void;
}) {
  const [trees, setTrees] = useState<ExistingWorktree[]>([]);
  const [status, setStatus] = useState("Loading worktrees…");
  useEffect(() => {
    let stale = false;
    invoke<ExistingWorktree[]>("list_worktrees", { cwd: project }).then(list => {
      if (stale) return;
      setTrees(list);
      setStatus(list.length ? "" : "No other worktrees");
    }, error => {
      if (!stale) setStatus(String(error).includes("unknown command") ? "Update this server to select a worktree." : String(error));
    });
    return () => { stale = true; };
  }, [project]);
  return (
    <div className="max-h-52 overflow-y-auto pl-3">
      {status && <p role="status" className="px-2 py-1 text-xs text-muted-foreground">{status}</p>}
      {trees.map(tree => (
        <button type="button" key={tree.path} onClick={() => onPick(tree)} aria-pressed={tree.path === selected?.path}>
          <GitBranch /><span className="truncate">{tree.branch ?? "Detached HEAD"}</span>
          <span className="ml-auto max-w-1/2 truncate text-muted-foreground" dir="rtl"><bdi>{readablePath(tree.path)}</bdi></span>
          {tree.path === selected?.path && <Check className="ml-auto" />}
        </button>
      ))}
    </div>
  );
}

function CheckoutChoices({ project, selected, useWorktree, onChoose, onExisting }: {
  project: string;
  selected: ExistingWorktree | null;
  useWorktree: boolean;
  onChoose: (create: boolean) => void;
  onExisting: (tree: ExistingWorktree) => void;
}) {
  const [expanded, setExpanded] = useState(!!selected);
  return (
    <div className="workspace-checkouts">
      <div className="mx-2 my-1 border-t border-hairline" />
      <button type="button" aria-pressed={useWorktree} onClick={() => onChoose(true)}>
        <FolderPlus />New worktree{useWorktree && <Check className="ml-auto" />}
      </button>
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <Folder />Existing worktree{selected && <Check />}<ChevronRight className={expanded ? "ml-auto rotate-90" : "ml-auto"} />
      </button>
      {expanded && <WorktreeList project={project} selected={selected} onPick={onExisting} />}
      <button type="button" aria-pressed={!selected && !useWorktree} onClick={() => onChoose(false)}>
        <Folder />Current checkout{!selected && !useWorktree && <Check className="ml-auto" />}
      </button>
    </div>
  );
}

export default function WorkspaceBar({
  projects, projectPath, onSelectProject, onAttachProject, cloud, managed, branches, branch, useWorktree,
  pendingBranch, onConfirmBranchSwitch, onCancelBranchSwitch, onOpenBranches, onSelectBranch,
  existingWorktree, selectExistingWorktree, setUseWorktree, draftKey,
}: DestinationProps & {
  existingWorktree: ExistingWorktree | null;
  selectExistingWorktree: (tree: ExistingWorktree) => void;
  setUseWorktree: (create: boolean) => void;
  draftKey: string | null;
}) {
  const checkout = existingWorktree ? "Existing worktree" : useWorktree ? "New worktree" : "Current checkout";
  const fixed = managed?.active ? null : cloud?.state ? cloud.state.ready?.branch : existingWorktree
    ? existingWorktree.branch ?? pathBasename(readablePath(existingWorktree.path)) : null;

  return (
    <div className="workspace-bar">
      <ProjectSelector projects={projects} value={projectPath} onSelect={onSelectProject} onAttached={onAttachProject}
        cloud={cloud} managed={managed} workspace={{ checkout, controls: close => projectPath && (
          <CheckoutChoices key={projectPath} project={projectPath} selected={existingWorktree} useWorktree={useWorktree}
            onChoose={create => { setUseWorktree(create); close(); }}
            onExisting={tree => { selectExistingWorktree(tree); close(); }} />
        ) }} />
      {(projectPath || managed?.repo) && <>
        {!managed?.active && <button type="button" className="project-setup" onClick={() => {
          appendToDraft(draftKey, "Configure worktree setup in carbon.json at the project root. Inspect the project’s scripts and package manager, preserve existing settings, and set worktree.setup to the command a fresh worktree needs. Test it and explain what runs.");
          focusComposerEnd();
        }}><Database />Ask Carbon to set up</button>}
        <div className="workspace-branch">
          {fixed ? <span className="flex min-w-0 items-center gap-1"><GitBranch /><span className="truncate">{fixed}</span></span>
            : managed?.repo && !branches ? <label className="flex min-w-0 items-center gap-1.5">
              <GitBranch />
              <input aria-label={`Base branch for ${managed.repo}`} placeholder="Default branch" maxLength={240}
                className="h-7 w-36 min-w-0 truncate rounded-md border border-border px-2 text-foreground focus-visible:outline-ring"
                value={branch ?? ""} onChange={e => onSelectBranch(e.target.value)} />
            </label> : !cloud?.state && branches && (
              <BranchSelector key={projectPath} branches={branches} useWorktree={useWorktree}
                value={branch} onSelect={onSelectBranch}
                workspace={{ onOpen: onOpenBranches, disabled: pendingBranch !== null }} />
            )}
          <BranchSwitchDialog target={pendingBranch} dirty={branches?.dirty ?? 0}
            onConfirm={onConfirmBranchSwitch} onCancel={onCancelBranchSwitch} />
        </div>
      </>}
    </div>
  );
}
