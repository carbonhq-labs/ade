// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import * as cloud from "@/lib/workspaceCloud";
import { saveCloudArtifact } from "@/lib/saveCloudArtifact";
import { CloudArtifacts } from "./CloudArtifacts";

vi.mock("@/lib/saveCloudArtifact", () => ({ saveCloudArtifact: vi.fn() }));
const button = (name: string) => [...document.querySelectorAll("button")].reverse().find(b => (b.getAttribute("aria-label") || b.textContent) === name);
async function click(name: string) {
  expect(button(name), name).toBeDefined();
  await act(async () => button(name)!.click());
}
async function fill(name: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function choose(name: string, value: string) {
  await act(async () => { button(name)!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(o => o.textContent === value);
  await act(async () => option!.click());
}
async function pick(name: string, text = "hello") {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { value: [new File([text], name)], configurable: true });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
}

let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const scope = { workspace: "team", id: "one" };
const machine = { id: "vm", name: "Build", project: "p", state: "running", creator: "me" } as cloud.Machine;
const text = "<svg onload='alert(1)'><script>unsafe</script></svg>";
function fixture() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const file = { id: "one", name: "notes.md", creator: "me", version: 2, revision: 5, size: text.length, shared: false,
    project: "p", updated: 1800000000, machine: null as string | null };
  const data = { items: [file], used: 1234 as number | null, limit: 64 * 1048576,
    orphaned: { count: 2, size: 4500, token: "snapshot" } as { count: number; size: number; token: string } | undefined };
  const request = vi.spyOn(cloud, "request").mockImplementation(async (action, args) => {
    const { version, shared } = args as { version: number; shared: boolean };
    if (action === "artifactList") return structuredClone(data);
    if (action === "artifactRead") return { ...file, version, content: btoa(version === 1 ? "older" : text) };
    if (action === "artifactHistory") return { versions: [file, { ...file, version: 1 }] };
    if (action === "artifactCapture") return { name: "report.txt", size: 5, content: btoa("hello") };
    if (action === "artifactShare") Object.assign(file, { shared, revision: file.revision + 1 });
    if (action === "artifactReplace" || action === "artifactRestore") { file.revision++; file.version++; }
    if (action === "artifactDelete") data.items = [];
    if (action === "artifactPurge") data.orphaned = undefined;
    return { ...file };
  });
  async function render(m?: cloud.Machine, flags = {}, workspace = {}) {
    const w = { name: "Studio", id: "team", plan: "pro", projects: [{ id: "p", name: "Website" }],
      machines: [m ?? machine], members: [], ...workspace } as unknown as cloud.Workspace;
    const overview = { user: { id: "me" }, workspaces: [w], artifacts: true, artifactCapture: true, compute: true, ...flags } as unknown as cloud.Overview;
    await act(async () => root.render(<CloudArtifacts w={w} overview={overview} m={m} />));
  }
  return { data, file, render, request, calls: (op: string) => request.mock.calls.filter(([a]) => a === op).map(([, args]) => args) };
}

it("requires a paid workspace and explicit capability, including in preview; filters locally and drops access on expiry", async () => {
  const { render, calls, request } = fixture();
  await render(undefined, { artifacts: false });
  expect(button("Artifacts")).toBeUndefined();
  await render(undefined, {}, { plan: null });
  expect(button("Artifacts")).toBeUndefined();
  await render(undefined, { preview: true, compute: false });
  expect(request).not.toHaveBeenCalled();
  await click("Artifacts");
  await fill("Search artifacts", "other");
  expect(button("notes.md")).toBeUndefined();
  await fill("Search artifacts", "WEBSITE");
  await choose("Filter artifacts", "Shared");
  expect(button("notes.md")).toBeUndefined();
  await choose("Filter artifacts", "Website");
  await click("notes.md");
  expect(calls("artifactList")).toEqual([{ workspace: "team" }]);
  expect(document.querySelector("pre")?.textContent).toBe(text);
  expect(document.querySelector("script,pre svg")).toBeNull();
  await render(undefined, {}, { plan: null });
  expect(document.body.textContent).not.toContain(text);
});

it("validates local files before upload and reuses the private create id on retry", async () => {
  const { render, data, calls, request } = fixture();
  data.used = null;
  await render();
  await click("Artifacts");
  expect(document.body.textContent).toContain("8 MiB per file · 64 MiB per workspace");
  expect(button("Free space")).toBeUndefined();
  await click("Upload");
  await choose("Save to", "Website");
  for (const name of [".env", "../private", "backup.pem", "bad\u202etxt", "a".repeat(161)]) {
    await pick(name);
    expect(button("Save privately")!.disabled).toBe(true);
  }
  await pick("large", "a".repeat(8 * 1048576 + 1));
  expect(document.body.textContent).toContain("8 MiB");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  await pick("report.txt");
  hidden.mockReturnValue(false);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(calls("artifactCreate")).toHaveLength(0);
  request.mockRejectedValueOnce(new Error("Lost acknowledgement"));
  await click("Save privately");
  expect(document.body.textContent).toContain("Lost acknowledgement");
  await click("Save privately");
  const [first, retry] = calls("artifactCreate");
  expect(first).toEqual({ workspace: "team", project: "p", name: "report.txt", content: btoa("hello"), requestId: expect.any(String) });
  expect(retry).toEqual(first);
});

it("rejects sensitive source names when replacing a shared artifact", async () => {
  const { render, file, calls } = fixture();
  file.shared = true;
  await render();
  await click("Artifacts");
  await click("notes.md");
  await click("Replace");
  for (const name of ["backup.credentials.json", "id_ecdsa", "config.ENV.local", "backup.pfx", "backup.ｋｅｙ"]) {
    await pick(name);
    expect(button("Replace and share")!.disabled, name).toBe(true);
  }
  expect(calls("artifactReplace")).toHaveLength(0);
});

it("requires explicit saving after live machine capture and never wakes a stopped machine", async () => {
  const { render, calls } = fixture();
  await render({ ...machine, state: "stopped" });
  await click("Artifacts");
  expect(calls("artifactList")).toEqual([{ workspace: "team", machine: "vm" }]);
  await click("Upload");
  expect(button("Save to")).toBeUndefined();
  expect(button("Read file")).toBeUndefined();
  await render(machine, { demo: true });
  expect(button("Read file")).toBeUndefined();
  await render(machine);
  await fill("Machine file path", "../other");
  expect(button("Read file")!.disabled).toBe(true);
  await fill("Machine file path", "out/report.txt");
  await click("Read file");
  expect(calls("artifactCapture")).toEqual([{ workspace: "team", machine: "vm", path: "out/report.txt" }]);
  expect(document.querySelector("pre")?.textContent).toBe("hello");
  expect(calls("artifactCreate")).toHaveLength(0);
  await click("Save privately");
  expect(calls("artifactCreate")).toEqual([{ workspace: "team", machine: "vm", name: "report.txt", content: btoa("hello"), requestId: expect.any(String) }]);
  expect(calls("resume")).toHaveLength(0);
});

it("checks quota including history and only renders sniffed raster bytes as an image", async () => {
  const { render, data, file } = fixture();
  data.used = data.limit - 4;
  file.version = 20;
  await render(undefined, {}, { owner: true });
  await click("Artifacts");
  await click("notes.md");
  expect(button("Replace")!.disabled).toBe(true);
  await click("Back to artifacts");
  await click("Upload");
  await pick("fake.png", text);
  expect(document.querySelector("pre")?.textContent).toBe(text);
  expect(button("Save privately")!.disabled).toBe(true);
  expect(document.body.textContent).toContain("Not enough workspace storage.");
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  Object.defineProperty(input, "files", { value: [new File([png], "plot.bin")] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(document.querySelector('img[alt="plot.bin"]')?.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
});

it("limits cleanup to workspace owners and requires fresh review when the orphaned set changes", async () => {
  const { render, data, calls, request } = fixture();
  await render(machine, {}, { owner: true });
  await click("Artifacts");
  expect(button("Free space")).toBeUndefined();
  await render(undefined, {}, { owner: true });
  await click("Artifacts");
  await click("Free space");
  const consent = () => document.querySelector('[role="alertdialog"]')?.textContent;
  expect(consent()).toMatch(/all 2 artifacts.*all versions \(4.5 KB\)/);
  expect(consent()).not.toContain("notes.md");
  data.orphaned = { count: 3, size: 5200, token: "new" };
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(consent()).toBeUndefined();
  expect(calls("artifactPurge")).toHaveLength(0);
  await click("Free space");
  expect(consent()).toContain("all 3 artifacts");
  data.orphaned = { count: 1, size: 550, token: "latest" };
  request.mockRejectedValueOnce(new Error("Storage changed. Review again."));
  await click("Delete permanently");
  expect(document.body.textContent).toContain("Storage changed. Review again.");
  expect(calls("artifactPurge")).toEqual([{ workspace: "team", token: "new" }]);
  await click("Free space");
  expect(consent()).toContain("1 artifact whose author");
  await click("Delete permanently");
  expect(calls("artifactPurge")[1]).toEqual({ workspace: "team", token: "latest" });
  expect(button("Free space")).toBeUndefined();
});

it("confirms audience changes, shared replacements, restores and deletion against the reviewed revision", async () => {
  const { render, calls } = fixture();
  await render();
  await click("Artifacts");
  await click("notes.md");
  await click("Share");
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toMatch(/project.*future.*every version/);
  expect(calls("artifactShare")).toHaveLength(0);
  await click("Share");
  await click("Replace");
  await pick("different.txt");
  expect(calls("artifactReplace")).toHaveLength(0);
  await click("Replace and share");
  expect(calls("artifactReplace")).toEqual([{ ...scope, revision: 6, content: btoa("hello") }]);
  await click("Make private");
  await click("Make private");
  expect(calls("artifactShare")).toEqual([{ ...scope, revision: 5, shared: true }, { ...scope, revision: 7, shared: false }]);
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-pressed="false"]')!.click());
  expect(document.querySelector("pre")?.textContent).toBe("older");
  await click("Download");
  expect(saveCloudArtifact).toHaveBeenCalledWith("notes.md", btoa("older"));
  await click("Restore");
  expect(calls("artifactRestore")).toHaveLength(0);
  await click("Restore");
  expect(calls("artifactRestore")).toEqual([{ ...scope, revision: 8, version: 1 }]);
  await click("Delete");
  await click("Cancel");
  expect(calls("artifactDelete")).toHaveLength(0);
  await click("Delete");
  await click("Delete permanently");
  expect(calls("artifactDelete")).toEqual([{ ...scope, revision: 9 }]);
  expect(button("notes.md")).toBeUndefined();
});

it("keeps recovery controls available if a version cannot be verified", async () => {
  const { render, request, calls } = fixture();
  await render();
  await click("Artifacts");
  const respond = request.getMockImplementation()!;
  request.mockImplementation(async (action, args) => {
    if (action === "artifactRead" && (args as { version: number }).version === 2) {
      throw Object.assign(new Error("Couldn’t verify this version."), { status: 409 });
    }
    return respond(action, args);
  });
  await click("notes.md");
  expect(document.body.textContent).toContain("Couldn’t verify this version.");
  expect(button("Delete")).toBeDefined();
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-pressed="false"]')!.click());
  expect(document.querySelector("pre")?.textContent).toBe("older");
  await click("Restore");
  await click("Restore");
  expect(calls("artifactRestore")).toEqual([{ ...scope, revision: 5, version: 1 }]);
});

it("allows a read-only machine viewer, clears a revoked file and ignores its pending download", async () => {
  const { render, file, data, request } = fixture();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  Object.assign(file, { machine: "vm", creator: "owner", shared: true });
  await render({ ...machine, creator: "owner" });
  await click("Artifacts");
  expect(button("Upload")).toBeUndefined();
  await click("notes.md");
  expect(document.body.textContent).toContain(text);
  for (const label of ["Replace", "Make private", "Delete"]) expect(button(label)).toBeUndefined();
  let finish!: (value: object) => void;
  request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await click("Download");
  data.items = [];
  await act(async () => vi.advanceTimersByTimeAsync(15000));
  expect(document.body.textContent).not.toContain(text);
  await act(async () => finish({ name: file.name, content: btoa(text) }));
  expect(saveCloudArtifact).not.toHaveBeenCalled();
});

it("clears history and bytes on list failure and cannot reuse a stale response after a workspace change", async () => {
  const { render, request } = fixture();
  await render();
  await click("Artifacts");
  await click("notes.md");
  request.mockRejectedValueOnce(new Error("Access revoked"));
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(document.querySelector("pre")).toBeNull();
  expect(document.body.textContent).not.toContain("notes.md");
  expect(document.body.textContent).toContain("Access revoked");
  let finish!: (value: object) => void;
  request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await click("Retry");
  await render(undefined, {}, { id: "second" });
  await act(async () => finish({ items: [{ name: "private-report" }] }));
  expect(document.body.textContent).not.toContain("private-report");
});
