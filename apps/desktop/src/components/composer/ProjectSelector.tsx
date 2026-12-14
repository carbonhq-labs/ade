import { useState, type ReactNode } from "react";
import { Check, ChevronDown, Cloud, FolderClosed, Laptop, Link2 } from "lucide-react";
import { Popover } from "radix-ui";
import AttachProjectDialog from "@/components/composer/AttachProjectDialog";
import ProfileIcon from "@/components/ProfileIcon";
import { describeMachine, MachineAction } from "@/components/projects/Machine";
import ProjectDestination from "@/components/projects/ProjectDestination";
import ProjectMenu from "@/components/projects/ProjectMenu";
import { Button } from "@/components/ui/button";
import type { CloudPicker } from "@/hooks/useCloud";
import { cloudDialog, managedCloud, openCloudSettings, useCloudAccount } from "@/lib/workspaceCloud";
import { projectAppearance } from "@/lib/projectAppearance";
import { remoteOf, byMachineName, canLinkTo, machinesOf, preferredPath, type MachineProject } from "@/lib/projectMachines";
import { serverName, useServers } from "@/lib/servers";
import { LOCAL, serverOfPath, type ServerId } from "@/lib/transport";
import { IS_MAC, LOCAL_MACHINE } from "@/lib/platform";
import { cn } from "@/lib/utils";
import type { Project } from "@/types/events";

const trigger = "gap-1.5 rounded-full px-2 text-xs font-normal aria-expanded:bg-foreground/[0.065] dark:aria-expanded:bg-foreground/10";
const row = "flex h-[27px] w-full min-w-0 items-center gap-[7px] rounded-full px-[9px] text-left text-xs outline-none enabled:hover:bg-foreground/[0.065] focus-visible:bg-foreground/[0.065] disabled:text-muted-foreground [&_svg]:size-3.5";

export default function ProjectSelector({
  projects, value, onSelect, onAttached, headline = false, cloud, managed, workspace,
}: {
  projects: MachineProject[];
  headline?: boolean;
  workspace?: { checkout: string; controls: (close: () => void) => ReactNode };
  value: string | null;
  onSelect: (path: string | null) => void;
  onAttached: (server: ServerId, list: Project[]) => void;
  managed?: import("@/lib/taskOptions").Destination;
  cloud?: CloudPicker;
}) {
  const { plan, ready } = useCloudAccount();
  const [open, setOpen] = useState<"project" | "machine" | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [link, setLink] = useState<MachineProject | null>(null);
  const servers = useServers();
  const connected = [LOCAL, ...servers.filter((s) => s.status === "connected" && !s.id.startsWith("cloud-")).map((s) => s.id)];
  const options = projects.map((project) => {
    const members = machinesOf(project);
    const ambiguous = projects.some((p) => p !== project && p.name === project.name);
    const machines = members.map((p) => describeMachine(p.path, servers))
      .sort((a, b) => byMachineName(serverOfPath(a.path), serverOfPath(b.path), serverName));
    const primary = machines.find((m) => m.path === project.path)!;
    return {
      // Two projects of one name read apart the way the sidebar heading draws them.
      project, machines, path: project.path,
      name: ambiguous && serverOfPath(project.path) !== LOCAL ? `${project.name}-${primary.name}` : project.name,
      detail: ambiguous ? primary.label : project.space ?? undefined,
      muted: machines.every((m) => m.disabled),
      preferred: preferredPath(project),
      canLink: connected.some((id) => !members.some((p) => serverOfPath(p.path) === id))
        && canLinkTo(project, projects),
    };
  });
  const current = options.find((o) => o.machines.some((m) => m.path === value)) ?? null;
  const device = current?.machines.find((m) => m.path === value);
  const local = !device || serverOfPath(device.path) === LOCAL;
  const localName = workspace ? LOCAL_MACHINE : "This computer";
  const inCloud = managedCloud ? ready && managed?.active : cloud?.state;
  const name = inCloud ? "Cloud" : local ? localName : device.name;
  const destination = workspace && current && !inCloud ? `${name} · ${workspace.checkout}` : name;
  const Icon = inCloud ? Cloud : local ? Laptop : device.icon;
  const toggle = (menu: "project" | "machine") => (show: boolean) =>
    setOpen((active) => show ? menu : active === menu ? null : active);
  const mark = ({ project }: { project: Project }) =>
    <ProfileIcon appearance={projectAppearance(project)} className="size-3.5" />;

  function pick(item: typeof current) {
    setOpen(null);
    if (item === current && !managed?.projectName) return;
    const same = item?.machines.find((m) => serverOfPath(m.path) === serverOfPath(value ?? ""));
    const path = same?.path ?? item?.preferred ?? null;
    managed?.select(false);
    onSelect(path);
    if (cloud?.state && path && serverOfPath(path) === LOCAL) cloud.start(path);
    else cloud?.cancel();
  }

  const projectPicker = (
    <Popover.Root open={open === "project"} onOpenChange={toggle("project")}>
      <Popover.Trigger asChild>
        <Button type="button" variant="ghost" size="sm"
          className={cn(workspace ? "destination-picker" : trigger, "min-w-0 max-w-52 shrink", !current && "text-muted-foreground/80")}
          aria-label={managed?.projectName || current ? `Project, ${managed?.projectName ?? current?.name}` : "Choose project"}>
          {current ? mark(current) : <FolderClosed />}<span className="truncate">{managed?.projectName ?? current?.name ?? "Choose project"}</span>
          {workspace && current && <ChevronDown />}
        </Button>
      </Popover.Trigger>
      {open === "project" && <ProjectMenu workspace={!!workspace} items={options} current={current} icon={mark} onPick={pick}
        onCloud={ready && managed?.pick ? (id => { setOpen(null); cloud?.cancel(); onSelect(null); managed.pick?.(id); }) : undefined}
        onManage={() => { setOpen(null); openCloudSettings.emit("workspaceProjects"); }}
        onCreate={() => { setOpen(null); setAttaching(true); }} />}
    </Popover.Root>
  );

  return (
    <>
      {headline ? (
        <ProjectDestination headline options={options} value={value} open={open === "project"} onOpen={toggle("project")}
          onPick={onSelect} onAttach={() => setAttaching(true)} onLink={setLink} />
      ) : <>
        {workspace && projectPicker}
        <Popover.Root open={open === "machine"} onOpenChange={toggle("machine")}>
          <Popover.Trigger asChild>
            <Button type="button" variant="ghost" size="sm" className={cn(workspace ? "destination-picker" : trigger, "min-w-0 max-w-44")} aria-label={`Run on, ${destination}`}>
              <Icon /><span className="truncate">{destination}</span>
              {workspace && <ChevronDown />}
            </Button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content data-workspace={workspace ? true : undefined} aria-label="Run on" side="top" align="start" sideOffset={workspace ? 4 : 0} collisionPadding={8}
              className="z-50 max-h-(--radix-popover-content-available-height) w-[303px] max-w-(--radix-popover-content-available-width) overflow-y-auto rounded-2xl bg-popover p-1.5 text-popover-foreground shadow-lg ring-1 ring-foreground/10 backdrop-blur-xl">
              <h2 className="mx-2 mb-1 border-b border-hairline px-px py-2 text-xs text-muted-foreground">{workspace ? "Machine" : "Run on"}</h2>
              {!current && <button type="button" className={row} aria-pressed={!inCloud} onClick={() => { managed?.select(false); setOpen(null); }}>
                <Laptop />{localName}{!inCloud && <Check className="ml-auto" />}
              </button>}
              {current?.machines.map((machine) => {
                const active = machine === device && !inCloud;
                return <div className="flex items-center" key={machine.path}>
                  <button type="button" className={row} disabled={machine.disabled} aria-pressed={active}
                    onClick={() => { setOpen(null); cloud?.cancel(); managed?.select(false); onSelect(machine.path); }}>
                    <machine.icon /><span className="truncate">{serverOfPath(machine.path) === LOCAL ? localName : machine.name}</span>
                    {active && <Check className="ml-auto" />}
                  </button>
                  <MachineAction machine={machine} />
                </div>;
              })}
              {managedCloud ? plan && <button type="button" className={row} aria-pressed={managed?.active} onClick={() => {
                setOpen(null);
                if (!ready) return openCloudSettings.emit("accounts");
                if (managed?.active) return;
                if (managed) return managed.select(true);
                const remote = current && remoteOf(current.project);
                cloudDialog.emit({ kind: "task", repo: remote?.startsWith("github.com/") ? remote.slice(11) : undefined });
              }}>
                <Cloud />Cloud<span className="ml-auto text-muted-foreground">Workspace</span>{managed?.active && <Check />}
              </button> : cloud && <button type="button" className={row} disabled={!current || !local} aria-pressed={!!cloud.state}
                onClick={() => {
                  setOpen(null);
                  if (value && (!cloud.state || cloud.state.error)) cloud.start(value);
                }}>
                <Cloud />Cloud
                <span className="text-muted-foreground/80">
                  {!current ? "Choose a project first" : !local ? "Choose this computer first" : !cloud.state ? (IS_MAC ? "Shares Mac logins · Uses credits" : "Pushed branch · Uses credits")
                    : cloud.state.error ? "Retry setup" : cloud.state.login ? "Check sign-in" : cloud.state.ready ? "Ready" : "Setting up…"}
                </span>
                {cloud.state && <Check className="ml-auto" />}
              </button>}
              {current?.canLink && <button type="button" className={row} onClick={() => { setOpen(null); setLink(current.project); }}>
                <Link2 />Link another machine
              </button>}
              {current && !inCloud && workspace?.controls(() => setOpen(null))}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        {!workspace && projectPicker}
      </>}
      <AttachProjectDialog
        open={attaching || !!link}
        onClose={() => { setAttaching(false); setLink(null); }}
        initialServer={value ? serverOfPath(value) : LOCAL}
        projects={projects.flatMap(machinesOf)}
        linkTo={link}
        onAttached={onAttached}
      />
    </>
  );
}
