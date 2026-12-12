import { lazy, useState, type ComponentType } from "react";

/// `lazy` with a `preload`. Once its code has arrived it renders at once, where `lazy`
/// suspends on first render even for code already fetched, and React then holds the
/// fallback on screen for 300ms: most of a first switch to Spaces (#400).
export function preloadable<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  let loaded: ComponentType<P> | null = null;
  const preload = () => load().then((module) => { loaded = module.default; return module; });
  const Lazy = lazy(preload);
  function Preloadable(props: P) {
    // Fixed per mount: swapping the type later would remount everything under it.
    const [Component] = useState<ComponentType<P>>(() => loaded ?? Lazy);
    return <Component {...props} />;
  }
  return Object.assign(Preloadable, { preload });
}
