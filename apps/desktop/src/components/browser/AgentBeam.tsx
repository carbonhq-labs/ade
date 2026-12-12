import { TabActivityBeam } from "@/components/layout/TabActivity";
import { useDriven } from "@/lib/browser";

export default function AgentBeam({ tab, top }: { tab: number; top?: boolean }) {
  return <TabActivityBeam active={useDriven(tab) !== null} top={top} />;
}
