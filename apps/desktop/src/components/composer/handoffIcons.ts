import type { ComponentType } from "react";
import { GitCommitHorizontal, GitPullRequest, MessageSquareText, Play } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import {
  BoltGlyph18, BookGlyph18, BrainGlyph18, BroomGlyph18, BugGlyph18, ClipboardCheckGlyph18,
  CodeBranchGlyph18, CodeGlyph18, CodeMergeGlyph18, DatabaseGlyph18, EyeGlyph18,
  FileContentGlyph18, FlaskGlyph18, GlobeGlyph18, HammerGlyph18, LightbulbGlyph18,
  ListTodoGlyph18, MagicWandGlyph18, MagnifierGlyph18, MessageGlyph18, PaperPlaneGlyph18,
  PenGlyph18, RefreshGlyph18, RobotGlyph18, RocketGlyph18, ShieldGlyph18, SparkleGlyph18,
  StarGlyph18, TerminalGlyph18, TrashGlyph18, WrenchGlyph18,
} from "@/components/icons/nucleo";
import type { HandoffAction, HandoffIconId } from "@/lib/handoff";

/// What a row button draws: a Lucide stroke icon or a Nucleo glyph. Both take
/// `className`, and a glyph ignores `strokeWidth` since its paths are fills.
export type HandoffIcon = ComponentType<{ className?: string; strokeWidth?: number }>;

/// One glyph per built-in handoff action.
///
/// The pull request glyph is the one the sidebar row and the panel toggle
/// already draw — the mark and the thing it leads to have to match wherever
/// they appear.
export const HANDOFF_ICONS: Record<NonNullable<HandoffAction["builtin"]>, LucideIcon> = {
  commit: GitCommitHorizontal,
  pr: GitPullRequest,
  runServer: Play,
};

/// A custom button left on the default: it is a prompt, and nothing here knows
/// what that prompt does.
export const CUSTOM_HANDOFF_ICON: LucideIcon = MessageSquareText;

/// The glyphs the reader picks from for a button of their own, with the name a
/// screen reader gives each in the picker.
export const CUSTOM_HANDOFF_ICONS: Record<HandoffIconId, { Icon: HandoffIcon; label: string }> = {
  message: { Icon: MessageGlyph18, label: "Message" },
  sparkle: { Icon: SparkleGlyph18, label: "Sparkle" },
  magicWand: { Icon: MagicWandGlyph18, label: "Magic wand" },
  robot: { Icon: RobotGlyph18, label: "Robot" },
  brain: { Icon: BrainGlyph18, label: "Brain" },
  lightbulb: { Icon: LightbulbGlyph18, label: "Light bulb" },
  rocket: { Icon: RocketGlyph18, label: "Rocket" },
  bolt: { Icon: BoltGlyph18, label: "Bolt" },
  code: { Icon: CodeGlyph18, label: "Code" },
  terminal: { Icon: TerminalGlyph18, label: "Terminal" },
  bug: { Icon: BugGlyph18, label: "Bug" },
  branch: { Icon: CodeBranchGlyph18, label: "Branch" },
  merge: { Icon: CodeMergeGlyph18, label: "Merge" },
  flask: { Icon: FlaskGlyph18, label: "Test flask" },
  todo: { Icon: ListTodoGlyph18, label: "To-do list" },
  clipboardCheck: { Icon: ClipboardCheckGlyph18, label: "Checklist" },
  pen: { Icon: PenGlyph18, label: "Pen" },
  broom: { Icon: BroomGlyph18, label: "Broom" },
  wrench: { Icon: WrenchGlyph18, label: "Wrench" },
  hammer: { Icon: HammerGlyph18, label: "Hammer" },
  magnifier: { Icon: MagnifierGlyph18, label: "Search" },
  eye: { Icon: EyeGlyph18, label: "Eye" },
  refresh: { Icon: RefreshGlyph18, label: "Refresh" },
  trash: { Icon: TrashGlyph18, label: "Trash" },
  book: { Icon: BookGlyph18, label: "Book" },
  file: { Icon: FileContentGlyph18, label: "Document" },
  database: { Icon: DatabaseGlyph18, label: "Database" },
  globe: { Icon: GlobeGlyph18, label: "Globe" },
  paperPlane: { Icon: PaperPlaneGlyph18, label: "Paper plane" },
  shield: { Icon: ShieldGlyph18, label: "Shield" },
  star: { Icon: StarGlyph18, label: "Star" },
};

/// The glyph a row button draws: the built-in's own, the one the reader picked,
/// or the shared default.
export function handoffIcon(builtin: HandoffAction["builtin"], icon?: HandoffIconId): HandoffIcon {
  if (builtin) return HANDOFF_ICONS[builtin];
  return icon ? CUSTOM_HANDOFF_ICONS[icon].Icon : CUSTOM_HANDOFF_ICON;
}
