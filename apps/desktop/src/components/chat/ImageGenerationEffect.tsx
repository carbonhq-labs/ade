import {
  createInstance, createReveal, destroyInstance, PRESETS, setInstanceVisible,
  updateInstanceSize, type Instance,
} from "img-fx";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useTheme } from "@/hooks/useTheme";

export default function ImageGenerationEffect({ src, onFinish }: {
  src?: string | null;
  onFinish: () => void;
}) {
  const { resolvedMode } = useTheme();
  const card = useRef<HTMLDivElement>(null);
  const shader = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const instance = useRef<Instance | null>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const preset = PRESETS["pixels-organic"].modes[resolvedMode];

  useLayoutEffect(() => {
    const element = card.current!;
    const canvas = shader.current!;
    const size = { cssWidth: element.clientWidth, cssHeight: element.clientHeight };
    const fx = createInstance({ canvas, preset, ...size });
    try {
      fx.reveal = createReveal({ canvas: overlay.current!, shaderCanvas: canvas, ...size });
    } catch (error) {
      destroyInstance(fx);
      throw error;
    }
    instance.current = fx;
    const resize = new ResizeObserver(() => updateInstanceSize(fx, element.clientWidth, element.clientHeight));
    const visibility = new IntersectionObserver(([entry]) => setInstanceVisible(fx, entry.isIntersecting));
    resize.observe(element);
    visibility.observe(element);
    return () => {
      resize.disconnect();
      visibility.disconnect();
      destroyInstance(fx);
      instance.current = null;
    };
  }, [preset]);

  useEffect(() => {
    const fx = instance.current;
    if (!fx?.reveal || !image) return;
    const element = card.current!;
    fx.reveal.startReveal({
      image, cssWidth: element.clientWidth, cssHeight: element.clientHeight, onRevealComplete: onFinish,
    });
    // Offscreen canvases stop ticking. Start this fallback only after the image has loaded.
    const timeout = window.setTimeout(onFinish, 5000);
    return () => clearTimeout(timeout);
  }, [image, preset, onFinish]);

  const scale = image ? Math.min(320 / image.naturalHeight, 1) : 1;
  return (
    <div
      ref={card}
      role="status"
      aria-label={src ? "Revealing generated image" : "Generating image"}
      className="relative max-w-full self-start overflow-hidden rounded-md"
      style={{
        width: image ? image.naturalWidth * scale : 320,
        aspectRatio: image ? image.naturalWidth / image.naturalHeight : 1,
        backgroundColor: preset.cardBg,
      }}
    >
      <canvas ref={shader} aria-hidden="true" className="absolute inset-0 size-full" />
      <canvas ref={overlay} aria-hidden="true" className="absolute inset-0 size-full" />
      {src && <img key={src} src={src} alt="" hidden onLoad={(event) => setImage(event.currentTarget)} onError={onFinish} />}
    </div>
  );
}
