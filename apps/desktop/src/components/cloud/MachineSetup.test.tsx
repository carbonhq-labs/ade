// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useComposerTask } from "@/hooks/useComposerTask";
import * as cloud from "@/lib/workspaceCloud";
import { MachineControls } from "./MachineControls";
import { MachineSetupLaunch } from "./MachineSetupLaunch";
import { SharedAutomations } from "./SharedAutomations";
import Workspace from "./Workspace";

const button = (label: string) => [...document.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") || b.textContent) === label);
const field = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
async function click(label: string) {
  expect(button(label), label).toBeDefined();
  await act(async () => button(label)!.click());
}
async function enter(label: string, value: string) {
  await act(async () => {
    const input = field(label);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function choose(label: string, value: string) {
  await act(async () => { button(label)!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(o => o.textContent === value);
  expect(option, value).toBeDefined();
  await act(async () => option!.click());
}

let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const user = { id: "author", name: "Alex", email: "alex@example.test" };
  const project = { id: "p", name: "App", repo: "studio/app", creator: user.id, size: "large", users: [], audience: "private" } as const;
  const m = { id: "m", creator: user.id, project: project.id, name: "Build", kind: "atom", state: "running" } as cloud.Machine;
  const w = { id: "studio", name: "Studio", reserved: 0, plan: "plus", members: [user], machines: [m],
    projects: [project, { ...project, id: "q", name: "Other", repo: "studio/other" }] } as unknown as cloud.Workspace;
  const plan = { id: "plus", name: "Plus", minutes: 1000, dollars: 20 };
  const overview = { user, agents: { codex: ["openai"] }, connections: ["openai"], plans: [plan], workspaces: [w], sizes: [{ id: "large", weight: 2 }],
    lifecycle: true, jobs: true, projectSetup: true } as unknown as cloud.Overview;
  const scope = { workspace: w.id, id: m.id };
  const named = { repo: project.repo, name: "Check", timeout: 3600 };
  const setup = { version: 3, commands: [named], variables: ["TOKEN"], repositories: [project.repo], logs: ["Initialize complete", "<script>refresh()</script>"] };
  const base = { repo: project.repo, branch: "main", lazy: false, scripts: { initialize: "", refresh: "" }, startup: [], commands: [] };
  const recipe = { version: 3, repositories: [base, { ...base, repo: "studio/api", lazy: true }] };
  const schedules: object[] = [];
  let jobs: cloud.Job[] = [];
  const request = vi.spyOn(cloud, "request").mockImplementation(async (action, values) => {
    if (action === "projectSetup") return recipe;
    if (action === "machineSetup") return setup;
    if (action === "taskVariable") return { ...setup, variables: values && "remove" in values ? [] : ["TOKEN", "TEST_KEY"] };
    if (action === "jobStart") jobs = [{ id: "job", state: "running", command: "Check", started: 100, deadline: 3700 }];
    if (action.startsWith("job")) return { jobs };
    if (action === "read") return { messages: [], working: false, tasks: [] };
    if (action === "pending") return { prompts: [] };
    if (action === "scheduleList") return schedules;
    return { id: "m" };
  });
  vi.spyOn(cloud, "loadOverview").mockResolvedValue(overview);
  vi.spyOn(cloud, "useCloudAccount").mockReturnValue({ overview, w, ready: true, plan, hasSession: true, signup: null });
  const calls = (action: string) => request.mock.calls.filter(([a]) => a === action).map(([, data]) => data);
  const machine = () => act(async () => root.render(<MachineControls workspace={w.id} m={m} overview={overview} />));
  const create = (kind: "task" | "atom") => act(async () => root.render(<Workspace w={w} overview={overview} plan={plan} launch={{ kind, repo: project.repo }}
    run={action => void action()} connect={vi.fn()} refresh={vi.fn()} />));
  return { request, calls, machine, create, m, w, scope, setup, overview, recipe, schedules };
}

async function customize() {
  const summary = document.querySelector("summary")!;
  await act(async () => summary.click());
  expect(document.body.textContent).toContain("Studio covers machine time at 2×");
  const checkboxes = document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  expect(checkboxes).toHaveLength(1);
  expect(checkboxes[0].checked).toBe(false);
  await act(async () => checkboxes[0].click());
  await click("Add variable");
  await enter("Variable 1 name", "TEST_KEY");
  expect(field("Variable 1 value").type).toBe("password");
  await enter("Variable 1 value", "fixture value");
}

const extras = { project: "p", expectedSetup: 3, repositories: ["studio/api"], variables: { TEST_KEY: "fixture value" } };

it("blocks a task while setup loads, after a failure and until shared setup consent", async () => {
  const { create, request, calls, w, recipe } = fixture();
  w.projects[0].creator = "member";
  w.members.push({ id: "member", name: "Sam", email: "sam@example.test", owner: false });
  recipe.repositories[0].scripts.initialize = "echo '<script>hello</script>'";
  let reject!: (error: Error) => void;
  request.mockReturnValueOnce(new Promise<never>((_, fail) => { reject = fail; }));
  await create("task");
  await enter("Task", "Build");
  expect(button("Start task")!.disabled).toBe(true);
  await act(async () => reject(new Error("Offline")));
  expect(button("Start task")!.disabled).toBe(true);
  await click("Retry");
  expect(document.body.textContent).toContain("Owner: Sam (sam@example.test)");
  expect(document.querySelector("pre")!.textContent).toBe(recipe.repositories[0].scripts.initialize);
  expect(document.querySelector("script")).toBeNull();
  expect(button("Start task")!.disabled).toBe(true);
  await act(async () => document.querySelector("form")!.requestSubmit());
  expect(calls("create")).toHaveLength(0);
  await act(async () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await click("Start task");
  expect(calls("create")).toMatchObject([{ project: "p", expectedSetup: 3 }]);
});

it("never picks the first matching workspace project by slug", async () => {
  const { w, create, calls } = fixture();
  w.projects[1].repo = w.projects[0].repo.toUpperCase();
  await create("task");
  expect(calls("projectSetup")).toHaveLength(0);
  let task!: ReturnType<typeof useComposerTask>;
  function Composer() {
    const project = { path: "/app", remote: "github.com/studio/app", name: "App", space: null, lastSelected: "", folders: [], pinned: false, icon: null, color: null };
    task = useComposerTask({ projects: [project], path: project.path, branches: null, local: true, update: vi.fn(), error: vi.fn() });
    return null;
  }
  await act(async () => root.render(<Composer />));
  expect(task.project).toBeUndefined();
  await act(async () => task.destination.pick("q"));
  expect(task.project?.id).toBe("q");
});

it.each(["Pending", "Paused"])("reviews the live setup instead of enabling the %s schedule's old version", async state => {
  const { schedules, recipe, calls } = fixture();
  schedules.push({ id: "s", runner: "author", creator: "member", project: "p", state, atom: null, history: [], setupVersion: 1 });
  recipe.repositories[1].lazy = false;
  await act(async () => root.render(<SharedAutomations />));
  await click("Workspace automations");
  const label = state === "Pending" ? "Accept and use my connection" : "Resume";
  expect(document.body.textContent).toContain("Scheduled setup v1");
  expect(document.body.textContent).toContain("Setup v3");
  expect(document.body.textContent).toContain("studio/api");
  expect(button(label)!.disabled).toBe(true);
  await act(async () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await click(label);
  expect(calls("scheduleEnable")).toEqual([{ workspace: "studio", id: "s", expectedSetup: 3 }]);
});

it("does not attach setup to an existing Atom or legacy schedule", async () => {
  const { schedules, calls, overview } = fixture();
  const job = { id: "s", runner: "author", creator: "member", project: "p", state: "Paused", atom: "m", history: [] };
  schedules.push(job);
  await act(async () => root.render(<SharedAutomations />));
  await click("Workspace automations");
  await click("Resume");
  overview.projectSetup = false;
  job.atom = "";
  await act(async () => root.render(<SharedAutomations />));
  await click("Resume");
  expect(calls("projectSetup")).toEqual([]);
  expect(calls("scheduleEnable")).toEqual(Array(2).fill({ workspace: "studio", id: "s" }));
});

it("requires new consent after the schedule's selected project changes", async () => {
  const { calls, w, recipe } = fixture();
  for (const p of w.projects) p.creator = "member";
  await act(async () => root.render(<SharedAutomations copy={{ name: "Check builds", prompt: "Test the project" }} />));
  await click("Share a copy");
  await choose("Project", "App");
  const approve = () => act(async () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await approve();
  expect(button("Create automation")!.disabled).toBe(false);
  recipe.version = 0;
  await choose("Project", "Other");
  expect(button("Create automation")!.disabled).toBe(true);
  await approve();
  await click("Create automation");
  expect(calls("scheduleCreate")).toMatchObject([{ project: "q", expectedSetup: 0 }]);
});

it.each(["task", "atom"] as const)("sends only opted-in checkouts and masked variables for a new %s", async kind => {
  const { create, calls } = fixture();
  await create(kind);
  expect(calls("projectSetup")).toEqual([{ workspace: "studio", project: "p" }]);
  await enter(kind === "task" ? "Task" : "Atom name", "Build");
  await customize();
  const input = field("Variable 1 value");
  const submit = kind === "task" ? "Start task" : "Create private Atom";
  await click("Add variable");
  await enter("Variable 2 name", "TEST_KEY");
  await enter("Variable 2 value", "duplicate");
  await click(submit);
  expect(calls("create")).toEqual([]);
  expect(document.body.textContent).toContain("unique name");
  await click("Remove variable 2");
  await click(submit);
  expect(calls("create")).toEqual([expect.objectContaining({ kind, name: "Build", ...extras })]);
  expect(input.value).toBe("");
  expect(JSON.stringify(localStorage)).not.toContain("fixture value");
});

it("uses the main composer without putting secrets into task options or carrying them to another project", async () => {
  const { calls } = fixture();
  let task!: ReturnType<typeof useComposerTask>;
  function Composer() {
    task = useComposerTask({ projects: [], path: null, branches: null, local: true, update: vi.fn(), error: vi.fn() });
    return task.launch && <MachineSetupLaunch key={task.launch.project} {...task.launch} />;
  }
  await act(async () => root.render(<Composer />));
  expect(calls("projectSetup")).toEqual([]);
  await act(async () => task.destination.pick("p"));
  await customize();
  expect(JSON.stringify(task.options)).not.toContain("fixture value");
  await act(async () => task.destination.pick("q"));
  expect(field("Variable 1 value")).toBeNull();
  expect(document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false);
  await act(async () => task.destination.pick("p"));
  await customize();
  await act(async () => { await task.sendCloud("Build", "codex", {}); });
  expect(calls("create")).toEqual([expect.objectContaining(extras)]);
  expect(JSON.stringify(localStorage)).not.toContain("fixture value");
});

it("keeps setup owner-only and retries a named command through jobs with a stable identity", async () => {
  const { machine, request, calls, scope, m, setup } = fixture();
  m.creator = "reader";
  await machine();
  expect(button("Machine")).toBeUndefined();
  expect(request).not.toHaveBeenCalled();
  m.creator = "author";
  await machine();
  await click("Machine");
  expect(calls("machineSetup")).toEqual([scope]);
  expect(document.querySelector("pre")!.textContent).toBe(setup.logs.join("\n"));
  expect(document.querySelector("script")).toBeNull();
  setup.logs.push("Ready");
  await click("Refresh setup");
  expect(document.querySelector("pre")!.textContent).toContain("Ready");
  request.mockRejectedValueOnce(new Error("Connection lost"));
  for (const count of [1, 2]) {
    await act(async () => {
      button("Run Check in studio/app")!.click();
      await vi.waitFor(() => expect(calls("jobStart")).toHaveLength(count));
    });
  }
  const start = calls("jobStart")[0];
  expect(start).toEqual({ ...scope, repo: "studio/app", name: "Check", requestId: expect.stringMatching(/^[a-f0-9-]{36}$/) });
  expect(calls("jobStart")).toEqual([start, start]);
  expect(button("Cancel job")).toBeDefined();
  expect(button("Run Check in studio/app")).toBeUndefined();
});

it("requires a stop confirmation for setting and revoking variables, sends an optional lifetime and clears the input", async () => {
  const { machine, calls, scope } = fixture();
  await machine();
  await click("Machine");
  await enter("Variable name", "TEST_KEY");
  await enter("Variable value", "fixture value");
  expect(field("Variable value").type).toBe("password");
  await choose("Variable lifetime", "15 minutes");
  await click("Set variable");
  expect(calls("taskVariable")).toEqual([]);
  expect(document.body.textContent).toContain("interrupts active work");
  await click("Stop and save");
  expect(calls("taskVariable")).toEqual([{ ...scope, name: "TEST_KEY", value: "fixture value", ttl: 900 }]);
  expect(field("Variable value").value).toBe("");
  expect(document.body.textContent).not.toContain("fixture value");
  await click("Remove TOKEN");
  await click("Cancel");
  expect(calls("taskVariable")).toHaveLength(1);
  await click("Remove TOKEN");
  await click("Stop and remove");
  expect(calls("taskVariable")[1]).toEqual({ ...scope, name: "TOKEN", remove: true });
  expect(cloud.loadOverview).toHaveBeenCalledTimes(2);
});

it("shows logs but no job starts while stopped, without requesting setup from a legacy service", async () => {
  const { machine, m, overview, calls } = fixture();
  m.state = "stopped";
  overview.jobs = false;
  overview.projectSetup = false;
  await machine();
  expect(button("Machine")).toBeUndefined();
  expect(calls("machineSetup")).toEqual([]);
  overview.projectSetup = true;
  await machine();
  await click("Machine");
  expect(document.body.textContent).toContain("Initialize complete");
  expect(button("Run Check in studio/app")).toBeUndefined();
});

it.each([true, false])("only includes a project in automations targeting a fresh task: %s", async fresh => {
  const { calls } = fixture();
  await act(async () => root.render(<SharedAutomations copy={{ name: "Check builds", prompt: "Test the project" }} />));
  await click("Share a copy");
  await choose("Project", "App");
  if (!fresh) {
    await choose("Run destination", "Build");
    expect(button("Project")).toBeUndefined();
  }
  await click("Create automation");
  expect(calls("scheduleCreate")).toHaveLength(1);
  if (fresh) expect(calls("scheduleCreate")[0]).toMatchObject({ project: "p", atom: null, expectedSetup: 3 });
  else {
    expect(calls("scheduleCreate")[0]).not.toHaveProperty("project");
    expect(calls("scheduleCreate")[0]).not.toHaveProperty("expectedSetup");
  }
});
