import { useState } from "react";
import ProjectDestination from "@/components/projects/ProjectDestination";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { type StudioControls, demoMachines, destinationKey, machines, type DemoProject, type Destination, type Machine } from "./data";

const machineNames = Object.keys(machines) as Machine[];

type Props = StudioControls & {
  projects: DemoProject[];
  value: Destination;
  open: boolean;
  onOpen: (open: boolean) => void;
  onPick: (value: Destination) => void;
  onLink: (value: Destination) => void;
  remembered: (project: DemoProject) => Destination;
};

export default function DestinationPicker({ projects, value, open, onOpen, onPick, onLink, remembered, studio, wake }: Props) {
  const [browsing, setBrowsing] = useState(value.project);
  const [linking, setLinking] = useState<"project" | "machine" | null>(null);
  const current = projects.find((p) => p.name === browsing) ?? projects[0];
  const available = machineNames.filter((machine) =>
    linking === "project" || !current.locations.some((l) => l.machine === machine),
  );

  const destinations = projects.flatMap((p) => p.locations.map((location) => ({ project: p.name, location })));
  return (
    <>
      <ProjectDestination
        options={projects.map((project) => ({
          project,
          machines: demoMachines(project, { studio, wake }),
          preferred: destinationKey(remembered(project)),
          canLink: project.locations.length < machineNames.length,
        }))}
        value={destinationKey(value)} open={open} onOpen={onOpen}
        onPick={(path) => onPick(destinations.find((d) => destinationKey(d) === path)!)}
        onAttach={() => setLinking("project")}
        onLink={(project) => { setBrowsing(project.name); setLinking("machine"); }}
      />
      <Dialog open={linking !== null} onOpenChange={(next) => { if (!next) setLinking(null); }}>
        <DialogContent>
          <DialogTitle>{linking === "project" ? "Attach project" : `Link a machine to ${current.name}`}</DialogTitle>
          <DialogDescription>Use a sample folder. This demo stores changes until you reload.</DialogDescription>
          <form className="grid gap-3 text-ui" onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            const fields = new FormData(event.currentTarget);
            const machine = fields.get("machine") as Machine;
            const path = String(fields.get("path")).trim();
            const name = linking === "machine" ? current.name : String(fields.get("project")).trim();
            const error = linking === "project" && projects.some((p) => p.name.toLowerCase() === name.toLowerCase())
              ? "That project is already attached." : projects.some((p) => p.locations.some((l) => l.machine === machine && l.path === path))
                ? "That folder is already linked." : "";
            if (error) {
              const input = event.currentTarget.querySelector<HTMLInputElement>("input")!;
              input.setCustomValidity(error);
              input.reportValidity();
              return;
            }
            onLink({ project: name, location: { machine, path } });
            setLinking(null);
          }} onInput={(event) => event.currentTarget.querySelector("input")?.setCustomValidity("")}>
            {linking === "project" && <label>Project name<Input name="project" required pattern=".*\S.*" /></label>}
            <label>Machine
              <select name="machine" className="block h-8 w-full rounded-lg border border-input bg-card px-2">
                {available.map((m) => <option key={m}>{m}</option>)}
              </select>
            </label>
            <label>Folder<Input name="path" required pattern=".*\S.*" placeholder="~/Code/project" /></label>
            <Button type="submit">{linking === "project" ? "Attach project" : "Link machine"}</Button>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
