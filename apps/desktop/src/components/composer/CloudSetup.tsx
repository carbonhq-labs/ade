import { Check, CircleAlert, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CloudPicker } from "@/hooks/useCloud";

export default function CloudSetup({ cloud }: { cloud: CloudPicker }) {
  const { state, start, cancel } = cloud;
  if (!state) return null;
  return (
    <div className="mb-2 flex items-center gap-2 px-1 text-ui">
      {state.error ? <CircleAlert className="size-4 shrink-0 text-destructive" />
        : state.ready ? <Check className="size-4 shrink-0 text-accent-add" />
        : <LoaderCircle className="size-4 shrink-0 motion-safe:animate-spin" />}
      <span role="status" className="min-w-0 flex-1 break-words">
        {state.error ?? (state.ready ? `Cloud ready · ${state.ready.branch}` : state.progress ?? "Checking the pushed branch…")}
      </span>
      {state.error && <Button type="button" size="sm" onClick={() => start(state.project)}>Retry</Button>}
      {!state.ready && <Button type="button" size="sm" variant="ghost" onClick={cancel}>Cancel</Button>}
    </div>
  );
}
