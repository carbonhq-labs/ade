import { Globe, MessagesSquare } from "lucide-react";
import { QuickTimerOutline18, SlackGlyph32 } from "@/components/icons/nucleo";
import LinearIcon from "@/components/LinearIcon";
import type { Template } from "./templates";

export function Mark({ source }: { source: Template["source"] }) {
  switch (source) {
    case "Slack": return <SlackGlyph32 className="automation-slack" />;
    case "Linear": return <LinearIcon className="text-[#6872e5]" />;
    case "Sentry": return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" className="text-[#9685ef]">
      <path d="M1 14h3q0-2-1.7-2.9L3.7 9Q6.5 10.6 6.5 14h2.3q0-4.6-3.9-7L6.2 5Q11 8 11 14h3a.8.8 0 0 0 .7-1.2L8.6 2a.8.8 0 0 0-1.3 0L6.1 5" />
    </svg>;
    case "Schedule": return <QuickTimerOutline18 />;
    case "Board": return <MessagesSquare />;
    case "Webhook": return <Globe />;
  }
}
