import { expect, it, vi } from "vitest";
import { applyIslandNotificationSound } from "@/lib/island";
import { SOUNDS_KEY } from "@/lib/soundPref";
import { invoke } from "@/lib/transport";

vi.mock("@/lib/platform", () => ({ IS_MAC: true, IS_WINDOWS_DESKTOP: false }));
vi.mock("@/lib/transport", () => ({ invoke: vi.fn() }));

it("applies the saved mute on launch and writes later sound choices in order", async () => {
  const getItem = vi.fn(() => "false");
  vi.stubGlobal("localStorage", { getItem });
  try {
    let finishWrite!: () => void;
    vi.mocked(invoke).mockImplementationOnce(() => new Promise<void>((resolve) => { finishWrite = resolve; }));
    const startup = applyIslandNotificationSound();
    const unmute = applyIslandNotificationSound(true);
    await Promise.resolve();
    expect(getItem).toHaveBeenCalledWith(SOUNDS_KEY);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("set_island_pref", { name: "island.notificationSound", value: "off" });
    finishWrite();
    await Promise.all([startup, unmute]);
    expect(invoke).toHaveBeenLastCalledWith("set_island_pref", { name: "island.notificationSound", value: "on" });
  } finally {
    vi.unstubAllGlobals();
  }
});
