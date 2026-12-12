import { Popover } from "radix-ui";

import { CUSTOM_HANDOFF_ICON, CUSTOM_HANDOFF_ICONS, handoffIcon } from "@/components/composer/handoffIcons";
import { useRovingGroup } from "@/components/ThemeSwatches";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HANDOFF_ICON_IDS } from "@/lib/handoff";
import type { HandoffIconId } from "@/lib/handoff";
import { cn } from "@/lib/utils";

const COLUMNS = 8;

/// The default leads the grid, so a picked glyph can be taken back.
const CHOICES: (HandoffIconId | undefined)[] = [undefined, ...HANDOFF_ICON_IDS];

/// A custom button's glyph, picked from a grid in a popover — the profile
/// picker's shape, without its colors, since the row stays neutral.
export default function HandoffIconPicker({
  value,
  name,
  onChange,
}: {
  value: HandoffIconId | undefined;
  /// The button's name, for the trigger's accessible label.
  name: string;
  onChange: (icon: HandoffIconId | undefined) => void;
}) {
  const index = Math.max(0, CHOICES.indexOf(value));
  const pick = (next: number) => onChange(CHOICES[next]);
  const roving = useRovingGroup(CHOICES.length, index, pick);
  const Current = handoffIcon(null, value);

  return (
    <Popover.Root>
      <Tooltip>
        <TooltipTrigger asChild>
          <Popover.Trigger asChild>
            <Button variant="outline" size="icon" className="shrink-0" aria-label={`Icon for ${name}`}>
              <Current className="size-3.5" strokeWidth={1.5} />
            </Button>
          </Popover.Trigger>
        </TooltipTrigger>
        <TooltipContent>Change icon</TooltipContent>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-label="Button icon"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            roving.refs.current[index]?.focus();
          }}
          className="z-50 max-h-(--radix-popover-content-available-height) w-72 max-w-[calc(100vw-24px)] overflow-y-auto rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-md outline-none backdrop-blur-xl"
        >
          <div
            role="radiogroup"
            aria-label="Button icon"
            className="grid grid-cols-8 gap-1"
            onKeyDown={(event) => {
              // Up and down move a whole row, as they do in the profile picker.
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? COLUMNS : -COLUMNS;
                const next = (index + step + CHOICES.length) % CHOICES.length;
                pick(next);
                roving.refs.current[next]?.focus();
              } else roving.onKeyDown(event);
            }}
          >
            {CHOICES.map((icon, i) => {
              const { Icon, label } = icon
                ? CUSTOM_HANDOFF_ICONS[icon]
                : { Icon: CUSTOM_HANDOFF_ICON, label: "Default" };
              return (
                <button
                  key={icon ?? "default"}
                  ref={(node) => {
                    roving.refs.current[i] = node;
                  }}
                  type="button"
                  role="radio"
                  aria-label={label}
                  aria-checked={i === index}
                  tabIndex={i === index ? 0 : -1}
                  onClick={() => pick(i)}
                  className={cn(
                    "flex size-7 cursor-pointer items-center justify-center rounded-md outline-none hover:bg-sidebar-accent/50 focus-visible:ring-2 focus-visible:ring-ring",
                    i === index && "bg-sidebar-accent",
                  )}
                >
                  <Icon className="size-4" strokeWidth={1.5} />
                </button>
              );
            })}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
