import { useState } from "react";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import TimezoneField from "./TimezoneField";
import { Pick } from "./Controls";
import { frequencies, MAX_INTERVAL, MIN_INTERVAL, weekdays, type Schedule } from "./types";

const intervalOptions = [
  { value: "minutes", label: "minutes" },
  { value: "hours", label: "hours" },
] as const;

/// Stored in minutes; the unit is only how the reader types it.
export function IntervalField({
  minutes,
  onChange,
  compact,
}: {
  minutes: number;
  compact?: boolean;
  onChange: (minutes: number) => void;
}) {
  const [unit, setUnit] = useState<"minutes" | "hours">(minutes % 60 ? "minutes" : "hours");
  const scale = unit === "hours" ? 60 : 1;
  const [text, setText] = useState(String(minutes / scale));
  const commit = (value: string, nextScale: number) => {
    const n = Math.round(Number(value) * nextScale);
    if (!value.trim() || !Number.isFinite(n)) return undefined;
    const clamped = Math.min(MAX_INTERVAL, Math.max(MIN_INTERVAL, n));
    onChange(clamped);
    return clamped;
  };
  return (
    <div className="flex items-center gap-1.5">
      <Input
        aria-label="Interval"
        className={compact ? "auto-value w-16" : undefined}
        type="number"
        required
        min={MIN_INTERVAL / scale}
        step={unit === "hours" ? "any" : 1}
        max={MAX_INTERVAL / scale}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          commit(e.target.value, scale);
        }}
        onBlur={() => setText(String(minutes / scale))}
      />
      <SelectField
        label="Interval unit"
        className={compact ? "auto-value" : "w-full"}
        value={unit}
        options={intervalOptions}
        onChange={(next) => {
          const nextScale = next === "hours" ? 60 : 1;
          setUnit(next);
          const clamped = commit(text, nextScale);
          if (clamped !== undefined) setText(String(clamped / nextScale));
        }}
      />
    </div>
  );
}

export function ScheduleRow({ value, update }: { value: Schedule; update: (s: Schedule) => void }) {
  const { frequency, weekday, time, date, timezone, every } = value;
  const set = (patch: Partial<Schedule>) => update({ ...value, ...patch });
  return (
    <>
      <Pick
        compact
        label="Frequency"
        selected={frequencies[frequency]}
        options={Object.values(frequencies)}
        onPick={(label) => {
          const frequency = (Object.keys(frequencies) as Schedule["frequency"][]).find((key) => frequencies[key] === label)!;
          if (frequency === value.frequency) return;
          set({ frequency, weekday: frequency === "weekly" ? 0 : null, date: null, every: frequency === "interval" ? 60 : null });
        }}
      />
      {frequency === "weekly" && (
        <Pick
          compact
          label="Day"
          selected={weekdays[weekday ?? 0]}
          options={weekdays}
          onPick={(day) => set({ weekday: weekdays.indexOf(day) })}
        >
          <span>on</span>
          {weekdays[weekday ?? 0]}
        </Pick>
      )}
      {frequency === "once" && (
        <input type="date" required aria-label="Date" value={date ?? ""} onChange={(e) => set({ date: e.target.value })} />
      )}
      {frequency === "interval" && (
        <>
          every <IntervalField compact minutes={every ?? 60} onChange={(every) => set({ every })} /> starting
        </>
      )}
      <label className="inline-flex items-center gap-1.5">
        <span className="text-muted-foreground">at</span>
        <input
          type="time"
          required
          aria-label="Time"
          value={time.slice(0, 5)}
          onChange={(e) => set({ time: e.target.value && e.target.value + ":00" })}
        />
      </label>
      <div className="auto-value">
        <span>in</span>
        <TimezoneField value={timezone} onChange={(timezone) => set({ timezone })} />
      </div>
    </>
  );
}
