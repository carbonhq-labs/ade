import { useId, type ComponentProps, type ReactNode } from "react";
import { Check, ChevronDown, ChevronUp } from "lucide-react";
import { Select } from "radix-ui";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type Value = string | number;

type Option<T extends Value> = {
  value: T;
  label: string;
  description?: string;
  disabled?: boolean;
};

function optionKey(value: Value) {
  return `${typeof value}:${value}`;
}

export function SelectField<T extends Value>({
  label,
  value,
  options,
  onChange,
  placeholder = "Choose…",
  disabled,
  required,
  size,
  variant = "outline",
  className,
  roundedMenu,
  triggerContent,
  renderIcon,
  onCloseAutoFocus,
}: {
  label: string;
  value: T | null;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  size?: ComponentProps<typeof Button>["size"];
  variant?: "outline" | "ghost";
  className?: string;
  roundedMenu?: boolean;
  triggerContent?: ReactNode;
  renderIcon?: (value: T) => ReactNode;
  onCloseAutoFocus?: ComponentProps<typeof Select.Content>["onCloseAutoFocus"];
}) {
  const id = useId();
  const selected = options.find((option) => option.value === value);
  return (
    <Select.Root
      value={selected ? optionKey(selected.value) : ""}
      disabled={disabled || options.length === 0}
      required={required}
      onValueChange={(key) => {
        const option = options.find((item) => optionKey(item.value) === key);
        if (option) onChange(option.value);
      }}
    >
      <Select.Trigger asChild>
        <Button
          data-slot="select-field-trigger"
          variant={variant}
          size={size}
          aria-label={label}
          className={cn(
            "min-w-0 justify-between gap-2 pe-2 text-start font-normal transition-colors duration-150 ease-out data-placeholder:text-muted-foreground",
            className,
          )}
        >
          {selected && !triggerContent && renderIcon && <span aria-hidden className="shrink-0">{renderIcon(selected.value)}</span>}
          <span className={triggerContent ? "sr-only" : "truncate"}>
            <Select.Value placeholder={placeholder}>{selected?.label}</Select.Value>
          </span>
          {triggerContent ?? <Select.Icon asChild><ChevronDown className="size-3.5 text-muted-foreground" strokeWidth={1.5} /></Select.Icon>}
        </Button>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content
          data-slot="select-field-content"
          position="popper"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          onCloseAutoFocus={onCloseAutoFocus}
          className={cn(
            "z-50 max-h-(--radix-select-content-available-height) w-max max-w-[min(22rem,var(--radix-select-content-available-width))] min-w-[min(var(--radix-select-trigger-width),var(--radix-select-content-available-width))] overflow-hidden bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 backdrop-blur-xl",
            roundedMenu ? "rounded-[18px]" : "rounded-lg",
          )}
        >
          <Select.ScrollUpButton className="flex items-center justify-center py-0.5 text-muted-foreground">
            <ChevronUp aria-hidden className="size-3" />
          </Select.ScrollUpButton>
          <Select.Viewport className="p-1">
            {options.map(({ value, label, description, disabled }, index) => {
              const descriptionId = description ? `${id}-${index}` : undefined;
              return (
                <Select.Item
                  key={optionKey(value)}
                  value={optionKey(value)}
                  disabled={disabled}
                  textValue={label}
                  aria-describedby={descriptionId}
                  className={cn(
                    "relative flex min-h-7 cursor-default items-center py-1 pe-7 text-ui outline-none select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:opacity-50",
                    roundedMenu ? "rounded-full ps-3" : "rounded-[calc(var(--radius-lg)-4px)] ps-2",
                  )}
                >
                  {renderIcon && <span aria-hidden className="me-2 shrink-0">{renderIcon(value)}</span>}
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    <Select.ItemText>{label}</Select.ItemText>
                    {description && <span id={descriptionId} className="block text-xs opacity-70">{description}</span>}
                  </span>
                  <Select.ItemIndicator className="absolute end-2 flex items-center">
                    <Check aria-hidden className="size-3.5" />
                  </Select.ItemIndicator>
                </Select.Item>
              );
            })}
          </Select.Viewport>
          <Select.ScrollDownButton className="flex items-center justify-center py-0.5 text-muted-foreground">
            <ChevronDown aria-hidden className="size-3" />
          </Select.ScrollDownButton>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}
