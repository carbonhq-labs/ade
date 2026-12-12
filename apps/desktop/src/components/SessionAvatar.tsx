import CrewAvatar from "@/components/CrewAvatar";

/// Session references share the crew's character even after the session is retitled.
export default function SessionAvatar({ sessionId, size, className }: {
  sessionId: string;
  name: string;
  size?: number;
  className?: string;
}) {
  return <CrewAvatar sessionId={sessionId} size={size} className={className} lazy />;
}
