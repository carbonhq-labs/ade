"use client";

import { useEffect, useRef } from "react";
import { mountFooterWordmark } from "../../../public/design-proposals/carbon-for-designers/footer-wordmark.js";
import styles from "./marketing-footer.module.css";

export function FooterWordmark() {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (canvas.current) return mountFooterWordmark(canvas.current);
  }, []);

  return <canvas ref={canvas} className={styles.wordmark} width={1320} height={240} role="img" aria-label="Carbon" />;
}
