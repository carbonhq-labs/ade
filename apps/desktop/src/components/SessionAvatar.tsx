import { useWorkspacePreview } from "@/components/WorkspacePreview";
import CrewAvatar from "@/components/CrewAvatar";

/// Session references share the crew's character even after the session is retitled.
export default function SessionAvatar({ sessionId, size, className }: {
  sessionId: string;
  name: string;
  size?: number;
  className?: string;
}) {
  const preview = useWorkspacePreview();
  if (preview) return <preview.Badge sessionId={sessionId} size={size} />;
  return <CrewAvatar sessionId={sessionId} size={size} className={className} lazy />;
}
