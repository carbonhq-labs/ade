import CarbonIcon from "@/components/CarbonIcon";
import ProjectSelector from "@/components/composer/ProjectSelector";
import { groupFor } from "@/lib/projectMachines";
import type { ServerId } from "@/lib/transport";
import type { Project } from "@/types/events";

/// The new-task home's headline: Carbon's mark over a question naming the
/// project the task will run in. The name opens the same picker as the
/// composer's, so the place a task lands is said, and changed, where the eye
/// starts.
export default function NewTaskHeading({
  projects,
  projectPath,
  onSelectProject,
  onAttachProject,
}: {
  projects: Project[];
  projectPath: string | null;
  onSelectProject: (path: string | null) => void;
  onAttachProject: (server: ServerId, list: Project[]) => void;
}) {
  return (
    <div className="mb-8 flex flex-col items-center gap-5 text-center">
      <CarbonIcon className="size-10 text-muted-foreground/70" />
      <h1 className="text-[calc(1.375rem*var(--ui-scale,1))] leading-tight font-normal tracking-[-0.01em] text-foreground">
        {/* Checked against the list, not just set: with no projects the selector
            draws its toolbar button, which has no place inside a sentence. */}
        {projectPath && groupFor(projects, projectPath) ? (
          <>
            What should we build in{" "}
            <ProjectSelector
              headline
              projects={projects}
              value={projectPath}
              onSelect={onSelectProject}
              onAttached={onAttachProject}
            />
            ?
          </>
        ) : (
          "Build what’s next"
        )}
      </h1>
    </div>
  );
}
