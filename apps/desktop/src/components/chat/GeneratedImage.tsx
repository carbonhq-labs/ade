import { Component, lazy, Suspense, useCallback, useState, useSyncExternalStore, type ReactNode } from "react";

import ImageRow from "@/components/chat/ImageRow";
import { useSessionPath } from "@/hooks/useChatSession";
import { fileSrc } from "@/lib/transport";
import type { ToolResult } from "@/types/events";

const ImageGenerationEffect = lazy(() => import("./ImageGenerationEffect"));
const motionPreference = () => window.matchMedia("(prefers-reduced-motion: reduce)");
const reducedMotion = () => motionPreference().matches;
function subscribeMotion(update: () => void) {
  const query = motionPreference();
  query.addEventListener("change", update);
  return () => query.removeEventListener("change", update);
}

class EffectBoundary extends Component<{ fallback: ReactNode; children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export default function GeneratedImage({ result }: { result?: ToolResult }) {
  const onServer = useSessionPath();
  const reduce = useSyncExternalStore(subscribeMotion, reducedMotion);
  // Only a row mounted during generation gets a reveal. History opens on the image.
  const [animate, setAnimate] = useState(!result);
  const finish = useCallback(() => setAnimate(false), []);
  const image = result?.images.find((image) => image.path || image.url);
  const src = image?.path ? fileSrc(onServer(image.path)) : image?.url;
  const fallback = result ? <ImageRow images={result.images} /> : (
    <div role="status" className="grid aspect-square w-80 max-w-full place-items-center rounded-md bg-muted text-chat text-muted-foreground">
      Generating image…
    </div>
  );

  if (!animate || reduce) return fallback;
  return (
    <EffectBoundary fallback={fallback}>
      <Suspense fallback={fallback}>
        <ImageGenerationEffect src={src} onFinish={finish} />
      </Suspense>
    </EffectBoundary>
  );
}
