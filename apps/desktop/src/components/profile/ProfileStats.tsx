import AgentRecordsNote from "@/components/AgentRecordsNote";
import { Button } from "@/components/ui/button";
import Spinner from "@/components/ui/spinner";
import type { useProfileUsage } from "@/hooks/useProfileUsage";
import { compactTokens } from "@/lib/home";
import { cn } from "@/lib/utils";
import type { ProfileUsage } from "@/types/ProfileUsage";

const DAY_MS = 86_400_000;

function activityStreaks(dailyTokens: ProfileUsage["dailyTokens"]) {
  const today = Math.floor(Date.now() / DAY_MS);
  let longest = 0;
  let streak = 0;
  let previous = -Infinity;
  for (const [date] of dailyTokens) {
    const day = Math.floor(Date.parse(date) / DAY_MS);
    if (day > today) break;
    streak = day === previous + 1 ? streak + 1 : 1;
    longest = Math.max(longest, streak);
    previous = day;
  }
  return { longest, current: previous >= today - 1 ? streak : 0 };
}

function durationLabel(ms: number | null): string {
  if (ms === null) return "—";
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

export default function ProfileStats({
  usage,
  notes,
  retry,
  loading,
  withoutAgentRecords,
  onAgentRecordsSettings,
}: ReturnType<typeof useProfileUsage> & { onAgentRecordsSettings?: () => void }) {
  const details = usage ? ["All machines", "UTC"] : [];
  if (usage && usage.undatedTokens > 0) details.push(`${compactTokens(usage.undatedTokens)} lifetime tokens have no activity date`);
  const status = (
    <div role="status" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span>
        {[...details, ...notes].join(" · ")}
        {withoutAgentRecords && <>
          {" · "}
          <AgentRecordsNote inline machines={withoutAgentRecords} onSettings={onAgentRecordsSettings} />
        </>}
      </span>
      {retry && <Button variant="outline" size="sm" onClick={retry}>Retry</Button>}
    </div>
  );
  if (!usage) return loading
    ? <p role="status" className="flex items-center justify-center gap-2 text-sm text-muted-foreground"><Spinner />Loading usage…</p>
    : status;
  const streaks = activityStreaks(usage.dailyTokens);
  const peak = usage.dailyTokens.reduce((max, [, tokens]) => Math.max(max, tokens), 0);
  const metrics = [
    { label: "Lifetime tokens", value: compactTokens(usage.lifetimeTokens) },
    { label: "Peak daily tokens", value: compactTokens(peak) },
    { label: "Longest turn", value: durationLabel(usage.longestTurnMs) },
    { label: "Longest streak", value: `${streaks.longest}d` },
    { label: "Current streak", value: `${streaks.current}d` },
  ];

  return (
    <div className="space-y-2">
      <dl className="grid grid-cols-6 gap-px overflow-hidden rounded-xl border border-hairline bg-hairline sm:grid-cols-5">
        {metrics.map(({ label, value }, index) => (
          <div key={label} className={cn("flex flex-col items-center gap-1 bg-background px-2 py-3.5 text-center sm:col-span-1",
            index < 3 ? "col-span-2" : "col-span-3")}>
            <dt className="order-1 text-xs text-muted-foreground">{label}</dt>
            <dd className="text-base font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {status}
    </div>
  );
}
