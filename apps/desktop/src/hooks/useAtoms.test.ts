import { describe, expect, it } from "vitest";

import type { SessionIndexItem } from "@/types/events";
import { currentRead } from "./useAtoms";

const items = (...ids: string[]) => ids.map((sessionId) => ({ sessionId }) as SessionIndexItem);

describe("the Atoms' own read of the active list", () => {
  it("counts only for the stint it was read in", () => {
    // The sidebar shows settled, the hook reads the active list…
    const first = { listed: false };
    const read = { stint: first, items: items("chat", "t1") };
    expect(currentRead(read, first)).toEqual(read.items);
    // …then active and back to settled. Until this stint's read lands the old
    // one, missing every task started since, must not stand in for it (#295).
    const again = { listed: false };
    expect(currentRead(read, again)).toBeNull();
    expect(currentRead(null, again)).toBeNull();
  });
});
