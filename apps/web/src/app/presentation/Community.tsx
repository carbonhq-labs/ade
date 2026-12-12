"use client";

import { ArrowRight, ArrowUpRight, Command, Palette, PanelRight, Plus } from "lucide-react";
import Image from "next/image";
import { GitHubGlyph } from "@/components/GitHubGlyph";
import { DiscordLogo } from "../evolution/Parts";
import { DISCORD, REPO } from "@/lib/links";
import styles from "./community.module.css";

export type CommunityLink = "roadmap" | "credits" | "showcase";

const ways: { chapter: CommunityLink; title: string; line: string }[] = [
  { chapter: "roadmap", title: "Vote on the roadmap", line: "Upvote what should ship next, one vote per card." },
  { chapter: "credits", title: "Get credited", line: "Releases name their contributors, and features name their voters." },
  { chapter: "showcase", title: "Show what you built", line: "Add your project to the Showcase wall." },
];

/// Discord beside the other ways in, each opening the chapter that shows it.
export function CommunityScene({ onOpen }: { onOpen: (chapter: CommunityLink) => void }) {
  return (
    <div className={styles.community}>
      <a className={styles.discord} href={DISCORD} target="_blank" rel="noreferrer">
        <DiscordLogo className={styles.discordMark} />
        <strong>Join the crew on Discord.</strong>
        <span>Ask questions, share what you build with your agents, and say what should come next.</span>
        <span className={styles.invite}>{DISCORD.replace("https://", "")} <ArrowUpRight aria-hidden="true" /></span>
      </a>
      <ul className={styles.ways}>
        {ways.map(({ chapter, title, line }) => (
          <li key={chapter}>
            <button type="button" onClick={() => onOpen(chapter)}>
              <span><strong>{title}</strong>{line}</span>
              <ArrowRight aria-hidden="true" />
            </button>
          </li>
        ))}
        <li>
          <a href={REPO} target="_blank" rel="noreferrer">
            <span><strong>Read the code</strong>Free and open source on GitHub. Issues and pull requests welcome.</span>
            <GitHubGlyph />
          </a>
        </li>
      </ul>
    </div>
  );
}

/// Two features not built yet. Both cards say so, since a promise here reads
/// as a bug report once someone goes looking for it.
export function ComingScene() {
  return (
    <ul className={styles.coming}>
      <li className={styles.card}>
        <div className={styles.art}>
          <Image src="/presentation/campaign/next-atoms.webp" alt="" fill sizes="560px" unoptimized />
        </div>
        <div className={styles.copy}>
          <span className={styles.badge}>Coming soon</span>
          <h2>The Atoms gallery.</h2>
          <p>Publish an Atom to a gallery on carbonhq.sh: its role, its look and its routines. Others browse it and add it to their Carbon. Its memory stays yours.</p>
        </div>
      </li>
      <li className={styles.card}>
        <div className={styles.art} data-art="mods" aria-hidden="true">
          <div className={styles.window}>
            <span className={styles.lights}><i /><i /><i /></span>
            <span className={styles.sidebar} />
            <span className={styles.main} />
            <span className={styles.slot}><Plus /> Mod</span>
          </div>
          <div className={styles.kinds}>
            <span><PanelRight /> Panels</span>
            <span><Command /> Commands</span>
            <span><Palette /> Themes</span>
          </div>
        </div>
        <div className={styles.copy}>
          <span className={styles.badge}>Coming soon</span>
          <h2>Mods.</h2>
          <p>Bring new features to your Carbon. Mods add panels, commands and themes to the app. Find them in the Mods directory, share your own, or ask your agent to write one.</p>
        </div>
      </li>
    </ul>
  );
}
