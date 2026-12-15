import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { request, type Project, type Workspace } from "@/lib/workspaceCloud";
import type { Setup } from "./ProjectSetupTypes";

export function uniqueProject(projects: Project[], repo?: string) {
  const matches = projects.filter(p => !p.archived && repo && p.repo.toLowerCase() === repo.toLowerCase());
  return matches.length === 1 ? matches[0] : undefined;
}

type Recipe = Pick<Setup, "repositories" | "version">;

export function useSetupReview(w?: Workspace, project?: Project, user?: string, scope = "") {
  const [attempt, setAttempt] = useState(0);
  const workspace = w?.id;
  const key = JSON.stringify([workspace, project?.id, project?.creator, project?.setupVersion, project?.branch, user, scope, attempt]);
  const [result, setResult] = useState<{ key: string; recipe?: Recipe }>();
  const [accepted, setAccepted] = useState<Recipe>();
  const id = project?.id;
  useEffect(() => {
    setResult(undefined);
    setAccepted(undefined);
    if (!id || !workspace) return;
    let live = true;
    request<Recipe>("projectSetup", { workspace, project: id }).then(recipe => {
      if (!Number.isSafeInteger(recipe.version) || recipe.version < 0 || !recipe.repositories.length) throw new Error();
      if (live) setResult({ key, recipe });
    }).catch(() => { if (live) setResult({ key }); });
    return () => { live = false; };
  }, [key, workspace, id]);
  const current = result?.key === key ? result : undefined;
  const recipe = current?.recipe;
  const owner = project && w?.members.find(m => m.id === project.creator);
  const consent = recipe && (project?.creator !== user || recipe.repositories.some((r, i) => i > 0 && !r.lazy));
  const expectedSetup = !consent || accepted === recipe ? recipe?.version : undefined;
  const review = !project ? null : !current ? <p role="status">Loading project setup…</p> :
    !recipe ? <div role="alert" className="flex items-center justify-between gap-2">
      Couldn’t load project setup.<Button type="button" size="xs" variant="outline" onClick={() => setAttempt(n => n + 1)}>Retry</Button>
    </div> : <div className="grid min-w-0 gap-1.5 wrap-anywhere">
      <p className="font-medium">Setup v{recipe.version} · Owner: {owner ? `${owner.name} (${owner.email})` : project.creator}</p>
      <div className="grid max-h-[24dvh] min-w-0 gap-1 overflow-auto text-xs">
        {recipe.repositories.map(r => {
          const scripts = [
            { name: "Initialize", command: r.scripts.initialize }, { name: "Refresh", command: r.scripts.refresh },
            ...r.startup.map(s => ({ name: `Startup: ${s.name}`, command: s.command })),
            ...r.commands.map(s => ({ name: `Manual: ${s.name}`, command: s.command })),
          ].filter(s => s.command);
          return <div key={r.repo} className="min-w-0">
            <span>{r.repo || "Project folder"}{r.branch && ` · ${r.branch}`} · {r.lazy ? "Optional" : "Included"}</span>
            {scripts.length > 0 && <details>
              <summary className="cursor-pointer font-medium">View scripts for {r.repo || "project folder"}</summary>
              {scripts.map(({ name, command }, i) => <div key={i} className="my-1">
                <p className="text-muted-foreground">{name}</p>
                <pre className="select-text whitespace-pre-wrap rounded-md bg-muted p-2">{command}</pre>
              </div>)}
            </details>}
          </div>;
        })}
      </div>
      {consent && <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-0.5" checked={accepted === recipe}
          onChange={e => setAccepted(e.target.checked ? recipe : undefined)} />
        I trust these repositories and allow setup v{recipe.version} to run scripts with access to the runner’s environment and secrets.
      </label>}
    </div>;
  return { review, expectedSetup, repositories: recipe?.repositories };
}
