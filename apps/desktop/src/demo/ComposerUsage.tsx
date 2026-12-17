import { similar, useSessionDerived } from "@/lib/sessionStore";
import { amount, conversationSpend, toolbarCost } from "./composerSpend";
import { SpendPopover } from "@/components/workspace/SpendPopover";

export default function ComposerUsage({ sessionId }: { sessionId: string }) {
  const spend = useSessionDerived(sessionId, conversationSpend, similar);
  return <SpendPopover spend={{ ...spend, api: amount(spend.api) }} value={toolbarCost(spend)} />;
}
