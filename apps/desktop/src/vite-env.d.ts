/// <reference types="vite/client" />

/// The branch the dev server was started on, read once at config load in
/// `vite.config.ts` and folded to a constant by `define` — so the dev badge
/// that reads it costs a production bundle nothing. `null` outside a repository
/// and on a detached HEAD.
declare const __DEV_BRANCH__: string | null;

/// React and the frame bootstrap, plus Tailwind's browser build, as script
/// text for a React layer's sandboxed frame. Built in `vite.config.ts`.
declare module "virtual:react-frame-runtime" {
  export const runtime: string;
  export const tailwind: string;
}
