import { PullOptions } from "@/components/workspace/PullOptions";
import ProfileAvatar from "@/components/profile/ProfileAvatar";
import type { PullState } from "./pullPreview";

const labelColors: Record<string, string> = {
  accessibility: "#ef3997", bug: "#e34351", cloud: "#5ca8fb", desktop: "#b39df3",
  documentation: "#2483db", duplicate: "#c5cbd0", enhancement: "#92e6ea",
  "good first issue": "#705aff", "help wanted": "#248d78", invalid: "#dedf5b",
  question: "#cd69da", wontfix: "var(--foreground)",
};
const reviewers = ["AlphaxCanisxMajoris", "alex", "jordan", "sam", "maya", "nico"];
type Field = "reviewers" | "labels";

function Mark({ field, name }: { field: Field; name: string }) {
  if (field === "labels") return <span className="size-1.5 shrink-0 rounded-full" style={{ background: labelColors[name] }} />;
  if (name === "AlphaxCanisxMajoris") return (
    <svg viewBox="0 0 6 6" aria-hidden className="size-4! shrink-0 rounded-[40%] bg-[#ededed]">
      <path fill="#5780d6" d="M1.5.5h1v1h1v-1h1v1h1v1h-2v1h-1v-1h-2v-1h1zM1.5 4.5h1v1h-1zm2 0h1v1h-1z" />
    </svg>
  );
  return <ProfileAvatar name={name} avatar={null} size={16} />;
}

export function PullPicker({ field, state, refresh }: { field: Field; state: PullState; refresh: () => void }) {
  const selected = state[field];
  function toggle(name: string) {
    state[field] = selected.includes(name) ? selected.filter(item => item !== name) : [...selected, name];
    refresh();
  }
  return <PullOptions field={field} selected={selected} options={field === "reviewers" ? reviewers : Object.keys(labelColors)}
    mark={name => <Mark field={field} name={name}/>} toggle={toggle} />;
}
