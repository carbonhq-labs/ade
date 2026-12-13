import { stances, type Spec } from "@/components/automations/types";
import { isUnsetModel } from "@/lib/model";
import { honoursMode } from "@/lib/permission";
import type { ApprovalPolicy, Harness, SessionIndexItem } from "@/types/events";

/// The stance an unattended run takes from the session it came from. Nobody is
/// there to answer a card, so asking becomes Auto, and so does any mode the
/// editor cannot offer; a harness with no Auto keeps asking, which the editor warns of.
export function automationStance(harness: Harness, mode: ApprovalPolicy): ApprovalPolicy {
  const offered = stances.some((s) => s.id === mode) && mode !== "manual";
  const wanted = offered ? mode : "auto";
  return honoursMode(harness, wanted) ? wanted : "manual";
}

/// The automation fields "Automate this session" fills in. The prompt is left
/// to the draft, and the schedule to the editor's own default.
export function automationFromSession(item: SessionIndexItem, project: string): Partial<Spec> {
  const model = isUnsetModel(item.model) ? "" : item.model;
  return {
    name: item.title,
    project,
    harness: item.harness,
    model,
    // An effort belongs to its model; with the agent's default model there is none to name.
    effort: model ? item.effort : null,
    stance: automationStance(item.harness, item.permissionMode),
  };
}
