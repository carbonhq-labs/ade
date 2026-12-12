import { useEffect, useId, useRef, useState } from "react";
import { Popover } from "radix-ui";
import { Input } from "@/components/ui/input";

const timezones = [...new Set(["UTC", ...(Intl.supportedValuesOf?.("timeZone") ?? [])])];

export default function TimezoneField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const activeRow = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const query = value.toLowerCase();
  const matches = timezones.filter((zone) => zone.toLowerCase().includes(query));
  const expanded = open && matches.length > 0;
  const activeZone = active === null ? undefined : matches[active];

  const close = () => {
    setOpen(false);
    setActive(null);
  };
  const pick = (zone: string) => {
    onChange(zone);
    close();
  };
  useEffect(() => {
    activeRow.current?.scrollIntoView({ block: "nearest" });
  }, [active, expanded]);

  return (
    <Popover.Root open={expanded} onOpenChange={(next) => next ? setOpen(true) : close()}>
      <Popover.Anchor asChild>
        <Input
          ref={inputRef}
          role="combobox"
          aria-label="Timezone"
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={expanded ? id : undefined}
          aria-activedescendant={expanded && activeZone ? `${id}-${active}` : undefined}
          required
          value={value}
          onFocus={() => setOpen(true)}
          onBlur={close}
          onChange={(event) => {
            onChange(event.target.value);
            setOpen(true);
            setActive(null);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            if (matches.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setOpen(true);
              setActive((index) => ((index ?? (step > 0 ? -1 : 0)) + step + matches.length) % matches.length);
            } else if (event.key === "Enter" && expanded && activeZone) {
              event.preventDefault();
              pick(activeZone);
            }
          }}
        />
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          sideOffset={4}
          collisionPadding={8}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={(event) => {
            if (event.target === inputRef.current) event.preventDefault();
          }}
          onEscapeKeyDown={(event) => {
            event.preventDefault();
            close();
          }}
          className="z-50 w-(--radix-popover-trigger-width) max-w-(--radix-popover-content-available-width) overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 backdrop-blur-xl"
        >
          <div id={id} role="listbox" aria-label="Timezones" className="max-h-[min(15rem,var(--radix-popover-content-available-height))] overflow-y-auto p-1">
            {matches.map((zone, index) => (
              <div
                key={zone}
                id={`${id}-${index}`}
                ref={active === index ? activeRow : undefined}
                role="option"
                aria-selected={zone === value}
                data-active={active === index || undefined}
                className="cursor-default rounded-md px-2 py-1 text-ui break-words select-none hover:bg-accent hover:text-accent-foreground data-active:bg-accent data-active:text-accent-foreground"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(zone)}
              >
                {zone}
              </div>
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
