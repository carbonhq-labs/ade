import { afterEach, describe, expect, it, vi } from "vitest";
import { saveCloudArtifact } from "./saveCloudArtifact";
import { invoke } from "./transport";

const native = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: native, convertFileSrc: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ emit: vi.fn(), listen: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  native.mockReset();
});

describe("Cloud artifact downloads", () => {
  it.each([
    ["  Résumé.PDF  ", "Résumé.PDF"],
    ["design.png.exe", "design.png.exe.bin"],
    ["action.COMMAND", "action.COMMAND.bin"],
    ["page.html", "page.html.bin"],
    ["image.svg", "image.svg.bin"],
    ["script", "script.bin"],
    ["../secret.txt", "Artifact.bin"],
    ["carbon://remote/etc/data", "Artifact.bin"],
    ["C:\\data.txt", "Artifact.bin"],
    [".profile", "Artifact.bin"],
    ["LPT².txt", "Artifact.bin"],
    ["invoice\u202efdp.exe", "Artifact.bin"],
    ["file\nname", "Artifact.bin"],
  ])("sends only a safe suggestion for %j to the local save sheet", async (name, safe) => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    await saveCloudArtifact(name, "AP8=");
    expect(native).toHaveBeenCalledExactlyOnceWith("save_cloud_artifact", { name: safe, content: "AP8=" });
  });

  it("refuses to forward the command to a remote machine", async () => {
    await expect(invoke("save_cloud_artifact", { name: "notes.txt", content: "QQ==" }, "remote"))
      .rejects.toThrow("only be saved on this device");
    expect(native).not.toHaveBeenCalled();
  });

  it("rejects corrupt or noncanonical data before opening the save sheet", async () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    for (const data of ["QQ==\n", "QQ", "QX==", "!", "data:;base64,QQ=="]) {
      await expect(saveCloudArtifact("notes.txt", data)).rejects.toThrow("Invalid file data");
    }
    expect(native).not.toHaveBeenCalled();
  });

  it("checks the decoded limit even when padding gives two files the same encoded length", async () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    const max = 8 * 1024 * 1024;
    await saveCloudArtifact("data.bin", btoa("x".repeat(max)));
    await expect(saveCloudArtifact("data.bin", btoa("x".repeat(max + 1)))).rejects.toThrow("8 MiB");
    await expect(saveCloudArtifact("data.bin", btoa("x".repeat(max + 2)))).rejects.toThrow("8 MiB");
    expect(native).toHaveBeenCalledOnce();
  });

  it("downloads exact bytes as a binary blob in the browser, then releases the URL", async () => {
    vi.useFakeTimers();
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:download");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const link = { click: vi.fn(), download: "", href: "" };
    vi.stubGlobal("window", { document: { createElement: () => link } });
    await saveCloudArtifact("script.sh", "AP8=");
    expect(native).not.toHaveBeenCalled();
    const blob = create.mock.calls[0][0] as Blob;
    expect(blob.type).toBe("application/octet-stream");
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([0, 255]));
    expect(link.href).toBe("blob:download");
    expect(link.download).toBe("script.sh.bin");
    expect(link.click).toHaveBeenCalledOnce();
    expect(revoke).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:download");
  });
});

it.each([null, "/Downloads/notes.txt"])("returns the native save outcome %j", async result => {
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
  native.mockResolvedValueOnce(result);
  await expect(saveCloudArtifact("notes.txt", "QQ==")).resolves.toBe(result);
});
