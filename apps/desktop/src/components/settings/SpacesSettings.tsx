import ProfileAppearancePicker from "@/components/settings/ProfileAppearancePicker";
import ProjectAppearancePicker from "@/components/settings/ProjectAppearancePicker";
import ProfileIcon from "@/components/ProfileIcon";
import { DEFAULT_PROFILE_APPEARANCE, newProfileAppearance, profileAppearance, type ProfileAppearance, type ProfileAppearances } from "@/lib/profileAppearance";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDownOutline18, PenOutline18, PlusOutline18, Trash2Outline18 } from "@/components/icons/nucleo";

import { ConfirmOrKeep } from "@/components/settings/InRowConfirm";
import { Grip, useRowReorder } from "@/components/settings/rowReorder";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { projectAppearance, type ProjectMark } from "@/lib/projectAppearance";
import { displayPath } from "@/lib/space";
import type { Project } from "@/types/events";

/// Where spaces are made and projects filed into them.
///
/// Two lists, and the split is what each one is *for*: the spaces list is where
/// a space is made, renamed or removed, and the projects list files a project
/// into one that already exists. Spaces lead, since a project cannot be filed
/// before there is somewhere to file it.
///
/// The projects list draws every attached project whatever space is up, since a
/// list narrowed by the active space would hide exactly the rows somebody opens
/// this to move.
export default function SpacesSettings({
  projects,
  spaces,
  appearances,
  onAppearanceChange,
  onProjectAppearanceChange,
  onSetProjectSpace,
  onRemoveProject,
  onCreateSpace,
  onRenameSpace,
  onRemoveSpace,
  onMoveSpace,
  onMoveProject,
}: {
  projects: Project[];
  spaces: string[];
  appearances: ProfileAppearances;
  onAppearanceChange: (name: string, appearance: ProfileAppearance) => void;
  onProjectAppearanceChange: (path: string, mark: ProjectMark) => Promise<void> | void;
  onSetProjectSpace: (path: string, space: string | null) => void;
  onRemoveProject: (path: string) => void;
  onCreateSpace: (name: string, appearance: ProfileAppearance) => void;
  onRenameSpace: (from: string, to: string) => void;
  onRemoveSpace: (name: string) => void;
  /// Steps a space one place. Order is the sidebar switcher's, which walks the
  /// list in the order it is drawn here.
  onMoveSpace: (name: string, delta: number) => void;
  /// Moves a project `delta` places. Order is the composer picker's and the
  /// sidebar filter's, a space drawing its own projects in the same relative
  /// order.
  onMoveProject: (path: string, delta: number) => Promise<void> | void;
}) {
  // The space being named — `""` for a new one, an existing name for a rename.
  // One at a time and held here rather than per row, so opening a second closes
  // the first instead of leaving two half-typed names on screen.
  const [newAppearance, setNewAppearance] = useState(DEFAULT_PROFILE_APPEARANCE);
  const [naming, setNaming] = useState<string | null>(null);
  // Which space has been asked about. Removal takes projects out of a space, so
  // it asks first — in the row, since a modal takes the whole window over
  // something that costs one dropdown to put back.
  const [confirming, setConfirming] = useState<string | null>(null);
  // The same question for the other list. Its own state, so asking about a
  // project cannot leave a space's row half-asked behind it.
  const [detaching, setDetaching] = useState<string | null>(null);
  const spaceDrag = useRowReorder(spaces, (name) => name, onMoveSpace);
  const projectDrag = useRowReorder(
    projects,
    (p) => p.path,
    (p, delta) => onMoveProject(p.path, delta),
  );

  const commit = (previous: string, value: string) => {
    const name = value.trim();
    setNaming(null);
    if (!name || name === previous) return;
    if (previous) onRenameSpace(previous, name);
    else onCreateSpace(name, newAppearance);
  };

  return (
    <div className="settings-stack">
      <div className="settings-section" data-setting="Project profiles">
        <header className="flex items-center justify-between gap-4">
          <h2 className="text-ui font-medium text-foreground">Project profiles</h2>
          {/* On the heading's own row: it acts on the list under it, and a
              button at the bottom of a list that grows moves every time one is
              added. */}
          <Button
            data-setting="New profile"
            variant="secondary"
            size="sm"
            onClick={() => {
              setConfirming(null);
              setNewAppearance(newProfileAppearance(appearances, spaces));
              setNaming("");
            }}
            className="h-7 gap-1 px-2 text-ui text-muted-foreground hover:text-foreground"
          >
            <PlusOutline18 className="size-3.5" />
            New profile
          </Button>
        </header>
        <p className="px-4 text-ui text-muted-foreground">
          Profiles filter your projects in the sidebar. Drag to reorder or click an icon to change its color and shape.
        </p>

        {naming === "" && (
          <SpaceNameField
            leading={<ProfileAppearancePicker value={newAppearance} label="Choose profile icon and color" onChange={setNewAppearance} />}
            label="New profile"
            initial=""
            action="Create"
            onCommit={(value) => commit("", value)}
            onCancel={() => setNaming(null)}
          />
        )}

        {spaces.length === 0 && naming === null && (
          <p className="settings-card p-4 text-ui text-muted-foreground">No profiles yet.</p>
        )}

        <div ref={spaceDrag.list} className="settings-card settings-list">
        {spaceDrag.shown.map((name, i) =>
          naming === name ? (
            // Still a child of the list, and still moved aside by a drag
            // passing it, so the rows' measured places stay true.
            <div key={name} style={spaceDrag.row(i, "").style}>
              <SpaceNameField
                leading={<ProfileAppearancePicker value={profileAppearance(appearances, name)} label={`Change icon for ${name}`} onChange={(value) => onAppearanceChange(name, value)} />}
                label={`Rename ${name}`}
                initial={name}
                action="Save"
                onCommit={(value) => commit(name, value)}
                onCancel={() => setNaming(null)}
              />
            </div>
          ) : (
            <div key={name} {...spaceDrag.row(i, "gap-3 py-1 pr-1 pl-1.5")}>
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <Grip
                  label={`Reorder ${name}`}
                  onKeyDown={(e) => spaceDrag.onGripKey(e, i)}
                />
                <ProfileAppearancePicker value={profileAppearance(appearances, name)} label={`Change icon for ${name}`} onChange={(value) => onAppearanceChange(name, value)} />
                <span className="min-w-0 flex-1 truncate text-ui">{name}</span>
              </div>

              {confirming === name ? (
                // Confirm-and-X, the same shape a downloaded model is deleted
                // with: two controls where two sat before, so the row answers
                // in place instead of a sentence shoving the name sideways.
                <ConfirmOrKeep
                  confirmLabel={`Remove ${name}`}
                  keepLabel={`Keep ${name}`}
                  onConfirm={() => {
                    setConfirming(null);
                    onRemoveSpace(name);
                  }}
                  onKeep={() => setConfirming(null)}
                />
              ) : (
                <div className="flex shrink-0 items-center gap-0.5">
                  {/* Renaming is a button, not the name itself: a label that
                      turns into a field when clicked is a control nothing says
                      is one, and the row already carries one real button. */}
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Rename ${name}`}
                    onClick={() => {
                      setConfirming(null);
                      setNaming(name);
                    }}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <PenOutline18 />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Remove ${name}`}
                    onClick={() => setConfirming(name)}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <Trash2Outline18 />
                  </Button>
                </div>
              )}
            </div>
          ),
        )}
        </div>
      </div>

      <div className="settings-section" data-setting="Projects">
        <h2>Projects</h2>

        {projects.length > 1 && (
          <p className="px-4 text-ui text-muted-foreground">
            Drag to reorder. The composer and the sidebar filter list projects
            in this order.
          </p>
        )}

        {projects.length === 0 ? (
          <p className="settings-card p-4 text-ui text-muted-foreground">
            No projects attached yet. Attach one from the composer, then file it
            into a profile here.
          </p>
        ) : (
          <div ref={projectDrag.list} className="settings-card settings-list">
          {projectDrag.shown.map((project, i) => (
            <div key={project.path} {...projectDrag.row(i, "gap-4 py-2 pr-2 pl-1.5")}>
              <div className="flex min-w-0 items-center gap-1.5">
                <Grip
                  label={`Reorder ${project.name}`}
                  onKeyDown={(e) => projectDrag.onGripKey(e, i)}
                />
                {detaching === project.path ? (
                  <span className="grid size-7 shrink-0 place-items-center">
                    <ProfileIcon appearance={projectAppearance(project)} className="size-4" />
                  </span>
                ) : <ProjectAppearancePicker project={project} onSave={onProjectAppearanceChange} />}
                <div className="flex min-w-0 flex-col">
                  <span className="truncate text-ui font-medium">{project.name}</span>
                  {/* Two projects can share a folder name, so the path is drawn
                      rather than hovered for — a native tooltip appears a second
                      late, in the OS's own type, over the row below it. */}
                  <span className="truncate text-ui text-muted-foreground">
                    {displayPath(project.path)}
                  </span>
                </div>
              </div>

              {/* The question takes the row's controls over, picker included:
                  offering to file a project into a space while asking whether
                  to keep the project at all is two answers wanted at once. */}
              {detaching === project.path ? (
                <ConfirmOrKeep
                  confirmLabel={`Remove ${project.name}`}
                  keepLabel={`Keep ${project.name}`}
                  onConfirm={() => {
                    setDetaching(null);
                    onRemoveProject(project.path);
                  }}
                  onKeep={() => setDetaching(null)}
                />
              ) : (
                <div className="flex shrink-0 items-center gap-0.5">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="sm"
                        // Hugs its label: a fixed width holds a column of air
                        // open beside "No profile" to fit a name nobody has
                        // typed yet.
                        className="max-w-40 shrink-0 gap-1 px-2 text-ui"
                      >
                        <span className="truncate">{project.space ?? "No profile"}</span>
                        <ChevronDownOutline18 className="size-3 shrink-0 opacity-60" />
                      </Button>
                    </DropdownMenuTrigger>

                    <DropdownMenuContent align="end">
                      <DropdownMenuRadioGroup
                        // No profile rides on the empty string, which no space
                        // can be named — the same bargain the sidebar's
                        // switcher makes.
                        value={project.space ?? ""}
                        onValueChange={(next) =>
                          onSetProjectSpace(project.path, next === "" ? null : next)
                        }
                      >
                        <DropdownMenuRadioItem value="" className="text-ui">
                          No profile
                        </DropdownMenuRadioItem>
                        {spaces.map((name) => (
                          <DropdownMenuRadioItem
                            key={name}
                            value={name}
                            className="text-ui"
                          >
                            <span className="truncate">{name}</span>
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>

                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Remove ${project.name}`}
                    onClick={() => setDetaching(project.path)}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <Trash2Outline18 />
                  </Button>
                </div>
              )}
            </div>
          ))}
          </div>
        )}
      </div>
    </div>
  );
}

/// The one field a space is named in, new or renamed — and a server, renamed.
///
/// Full width, with its two answers under it. Nothing else ends it: Enter and
/// the button commit, Escape and Cancel drop it, and **losing focus does
/// neither** — reaching for anything else on the tab mid-name would otherwise
/// throw the name away without saying so.
export function SpaceNameField({
  label,
  initial,
  action,
  placeholder = "Profile name",
  allowEmpty = false,
  leading,
  onCommit,
  onCancel,
}: {
  label: string;
  initial: string;
  action: string;
  placeholder?: string;
  /// For a name with a default behind it, where empty means "use that".
  allowEmpty?: boolean;
  leading?: ReactNode;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const field = useRef<HTMLInputElement>(null);

  // `autoFocus` alone loses the race when the field arrives *with* the dialog:
  // Radix's focus scope focuses the dialog on open and the menu that opened it
  // hands focus back to its own trigger on close, both after this mounts. A
  // frame later both have finished and the caret can stay put.
  useEffect(() => {
    const frame = requestAnimationFrame(() => field.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    // One row: the field takes what the two answers leave, which is the shape
    // every other row on this tab already has.
    <div className="flex items-center gap-2">
      {leading}
      {/* The app's own field, not a hand-rolled one: height, fill and the focus
          ring are all it, so this cannot drift from every other input. */}
      <Input
        ref={field}
        autoFocus
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
            return;
          }
          if (e.key !== "Enter") return;
          e.preventDefault();
          onCommit(value);
        }}
        className="flex-1 text-ui"
      />
      {/* Default size, which is the field's own height — `sm` beside it left
          the two answers sitting a pixel proud of the box they answer for. */}
      <Button variant="ghost" onClick={onCancel} className="text-ui">
        Cancel
      </Button>
      {/* Disabled on an empty name rather than accepting one and dropping it,
          which reads as the button doing nothing. */}
      <Button disabled={!allowEmpty && !value.trim()} onClick={() => onCommit(value)} className="text-ui">
        {action}
      </Button>
    </div>
  );
}
