"use client";

import { Check, Copy } from "lucide-react";
import { useRef, useState } from "react";

import s from "./FontInstallation.module.css";

export function FontCodeBlock({ code, label }: { code: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const snippet = useRef<HTMLElement>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      if (snippet.current) window.getSelection()?.selectAllChildren(snippet.current);
    }
  }

  return (
    <div className={s.snippet}>
      <pre><code ref={snippet}>{code}</code></pre>
      <button type="button" onClick={copy} className={s.copy} aria-label={`Copy ${label}`}>
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        <span className={s.hidden} role="status">{copied ? "Copied" : ""}</span>
      </button>
    </div>
  );
}
