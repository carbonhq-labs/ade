import { Plus } from "lucide-react";

import { spaceTabIcon, spaceTabTitle } from "@/components/spaces/sections";
import { ItemTab } from "@/components/layout/ViewTabs";
import TabStrip from "@/components/layout/TabStrip";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useDragReorder } from "@/hooks/useDragReorder";
import { useDigitHotkey, useHotkey } from "@/hooks/useHotkey";
import {
  activateSpaceTab,
  addSpaceTab,
  editSpaceTabs,
  moveSpaceTab,
  newSpaceTabId,
  type SpaceTabsState,
} from "@/lib/spaceTabs";
import type { Project } from "@/types/events";

const MARK = "size-3.5 shrink-0 text-muted-foreground";

/// The Spaces page's titlebar strip: one tab per list or Page, + for a fresh
/// All. Closing goes through `onClose` so the page can flush an open editor
/// first. Lines up with the sheet the way the issues strip does.
export default function SpaceTabs({ state, projects, active, onClose, alignX = 0 }: {
  state: SpaceTabsState;
  projects: Project[];
  /// The page is on screen, so its chords answer; Spaces suspends the shell's.
  active: boolean;
  onClose: (id: string) => void;
  alignX?: number;
}) {
  const { tabs } = state;
  const drag = useDragReorder(
    tabs,
    (tab) => tab.id,
    (tab, _delta, to) => editSpaceTabs((s) => moveSpaceTab(s, tab.id, to)),
    "x",
  );

  const pick = (id: string) => editSpaceTabs((s) => activateSpaceTab(s, id));
  const pickAt = (i: number) => drag.shown[i] && pick(drag.shown[i].id);
  useDigitHotkey("tab.pick", (slot) => pickAt(slot === 8 ? drag.shown.length - 1 : slot), { enabled: active, page: true });
  const step = (delta: number) => {
    const at = drag.shown.findIndex((tab) => tab.id === state.active);
    pickAt((at + delta + drag.shown.length) % drag.shown.length);
  };
  useHotkey("tab.prev", () => step(-1), { enabled: active, page: true });
  useHotkey("tab.next", () => step(1), { enabled: active, page: true });

  const lone = tabs.length === 1;

  return (
    <TabStrip listRef={drag.list} visible={active} alignX={alignX}>
      {drag.shown.map((tab, i) => {
        const Icon = spaceTabIcon(tab);
        return (
          <ItemTab
            key={tab.id}
            icon={<Icon className={MARK} />}
            label={spaceTabTitle(tab, projects)}
            active={tab.id === state.active}
            onPick={() => pick(tab.id)}
            onClose={lone ? undefined : () => onClose(tab.id)}
            onPointerDown={(e) => drag.start(e, i)}
            transform={drag.offset(i)}
            held={drag.drag?.from === i}
            gliding={!!drag.drag && drag.drag.from !== i}
          />
        );
      })}
      <Tooltip delayDuration={700}>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label="New tab"
            onClick={() => editSpaceTabs((s) => addSpaceTab(s, newSpaceTabId()))}
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
          >
            <Plus className="size-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom">New tab</TooltipContent>
      </Tooltip>
    </TabStrip>
  );
}
