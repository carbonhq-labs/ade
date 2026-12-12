// Runs inside a React layer's sandboxed frame, never in Carbon's own window.
// vite.config.ts bundles it as one classic script that reactFrame.ts inlines.
import * as React from "react";
import * as ReactDOM from "react-dom";
import * as ReactDOMClient from "react-dom/client";
import * as JSXRuntime from "react/jsx-runtime";

type Config = {
  js: string;
  packages: Record<string, string>;
  stylesheets: string[];
  css: string;
  hug: { width: boolean; height: boolean };
};

const modules: Record<string, object> = {
  react: React,
  "react-dom": ReactDOM,
  "react-dom/client": ReactDOMClient,
  "react/jsx-runtime": JSXRuntime,
  "react/jsx-dev-runtime": { Fragment: JSXRuntime.Fragment, jsxDEV: JSXRuntime.jsx },
};
(globalThis as { __carbonReact?: object }).__carbonReact = modules;

function post(message: object) {
  parent.postMessage({ carbonReact: true, ...message }, "*");
}

function describe(error: unknown) {
  if (error instanceof Error) return error.message || error.name;
  return typeof error === "string" ? error : "Unknown error";
}

const config: Config = JSON.parse(document.getElementById("carbon-react-config")!.textContent!);
const script = (source: string) => URL.createObjectURL(new Blob([source], { type: "text/javascript" }));

// Packages from the CDN import "react" by name, so the import map hands them this frame's copy.
const imports: Record<string, string> = { ...config.packages };
for (const [name, module] of Object.entries(modules)) {
  const names = Object.keys(module).filter((key) => key !== "default" && /^[A-Za-z_$][\w$]*$/.test(key));
  imports[name] = script(
    `const m = globalThis.__carbonReact[${JSON.stringify(name)}];\n` +
      `export default m.default ?? m;\nexport const { ${names.join(", ")} } = m;\n`,
  );
}
const map = document.createElement("script");
map.type = "importmap";
map.textContent = JSON.stringify({ imports });
document.head.append(map);

for (const href of config.stylesheets) {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.onerror = () => post({ type: "error", message: "Couldn't load " + href });
  document.head.append(link);
}
if (config.css) {
  const style = document.createElement("style");
  style.textContent = config.css;
  document.head.append(style);
}

addEventListener("error", (e) => post({ type: "error", message: describe(e.error ?? e.message) }));
addEventListener("unhandledrejection", (e) => post({ type: "error", message: describe(e.reason) }));
// Bubble phase, so a component that handles Escape itself (a menu, a dialog) keeps it.
addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !e.defaultPrevented) post({ type: "escape" });
});

const root = document.getElementById("root")!;
if (config.hug.width || config.hug.height) {
  let previousViewport = { width: innerWidth, height: innerHeight };
  let requested = { width: innerWidth, height: innerHeight };
  new ResizeObserver(() => {
    const box = root.getBoundingClientRect();
    // A component sized in viewport units can grow every time its own Hug request lands.
    const viewport = { width: innerWidth, height: innerHeight };
    const next = { width: Math.ceil(box.width), height: Math.ceil(box.height) };
    for (const axis of ["width", "height"] as const) {
      if (config.hug[axis] && viewport[axis] !== previousViewport[axis] && viewport[axis] === requested[axis])
        next[axis] = requested[axis];
    }
    previousViewport = viewport;
    requested = next;
    post({ type: "size", ...next });
  }).observe(root);
}

const packages = Object.keys(config.packages);
import(/* @vite-ignore */ script(config.js))
  .catch((error) => {
    // WebKit names no specifier when a module fails to fetch, so say which ones were asked for.
    const fetchFailed = error instanceof TypeError && packages.length && /fetch|load.*module|module.*load/i.test(error.message);
    throw fetchFailed ? Error(`Couldn't load ${packages.join(", ")}. Check the package names and your connection.`) : error;
  })
  .then((module) => {
    const Component = module.default;
    if (typeof Component !== "function" && !(Component && typeof Component === "object" && "$$typeof" in Component))
      throw Error("The default export is not a React component.");
    // Ready on the first commit, not a frame: WebKit runs no frames while the window is hidden.
    function Ready() {
      React.useLayoutEffect(() => post({ type: "ready" }), []);
      return React.createElement(Component);
    }
    ReactDOMClient.createRoot(root, {
      onUncaughtError: (error) => post({ type: "error", fatal: true, message: describe(error) }),
    }).render(React.createElement(Ready));
  })
  .catch((error) => post({ type: "error", fatal: true, message: describe(error) }));
