import React from "react";
import ReactDOM from "react-dom/client";

import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { playCelebration, playDictationSound, playNotification } from "@/lib/sound";
import "../App.css";

/// Every sound Carbon makes, and where each one plays.
///
/// Played through the app's own functions, so volume and clip are what the
/// reader hears. The macOS sounds play from local copies in
/// `demo/system-sounds/`, which is gitignored: Apple's sounds are read off the
/// system by the app and never shipped. Remake them with
/// `afconvert -f WAVE -d LEI16 <system file> demo/system-sounds/<name>.wav`;
/// a row whose copy is missing plays nothing.

/// A local copy of a macOS sound; see above.
const system = (name: string) => () => void new Audio(`/demo/system-sounds/${name}.wav`).play().catch(() => {});

type Sound = {
  name: string;
  file: string;
  play?: () => void;
  where: string[];
};

const APP: Sound[] = [
  {
    name: "Notification",
    file: "public/notification.wav",
    play: playNotification,
    where: [
      "A session finished, asked for permission or asked a question, while the window is focused and the session is not on screen. Beside the in-app notice.",
      "A permission or question card raised in the crew column: the sound alone, no card.",
      "A pull request turned ready to merge. Beside its notice.",
      "⌘S saved the composer's text as a draft.",
    ],
  },
  {
    name: "Celebration",
    file: "public/celebration.wav",
    play: playCelebration,
    where: ["A session settled, from its row or its menu."],
  },
  {
    name: "Dictation start",
    file: "src/assets/dictate-start.wav",
    play: () => playDictationSound("start"),
    where: [
      "The microphone opened for dictation, at 35% volume. Cancel makes no sound.",
      "Heard with Mute while recording on too: the mute waits until the tone has played.",
    ],
  },
  {
    name: "Dictation stop",
    file: "src/assets/dictate-stop.wav",
    play: () => playDictationSound("stop"),
    where: ["The dictated words landed in the composer, not when the microphone closed. Text outcomes only."],
  },

];

const BANNER: Sound[] = [
  {
    name: "System default",
    file: "macOS: the reader's alert sound",
    where: ["The desktop banner for a finished session, while the reader is in another app."],
  },
  {
    name: "Ping",
    file: "macOS: /System/Library/Sounds/Ping.aiff",
    play: system("ping"),
    where: ["The desktop banner for a permission or question, so it stands out from the default."],
  },
];

function Section({ title, note, sounds }: { title: string; note: string; sounds: Sound[] }) {
  return (
    <section className="flex flex-col gap-2">
      <div>
        <h2 className="font-semibold">{title}</h2>
        <p className="text-muted-foreground">{note}</p>
      </div>
      <ul className="flex flex-col gap-2">
        {sounds.map((s) => (
          <li key={s.name + s.file} className="flex items-start gap-3 rounded-lg border border-border p-3">
            <div className="min-w-0 flex-1">
              <div className="font-medium">{s.name}</div>
              <div className="font-mono text-xs text-muted-foreground">{s.file}</div>
              <ul className="mt-1.5 list-disc pl-4 text-muted-foreground">
                {s.where.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
            {s.play && (
              <Button size="sm" variant="outline" onClick={s.play}>
                Play
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Demo() {
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-8 p-8 text-ui">
      <DemoThemeBar />
      <div>
        <h1 className="text-lg font-semibold">Sounds</h1>
        <p className="text-muted-foreground">Every sound Carbon makes, and where each one plays.</p>
      </div>
      <Section title="Carbon" note="Played in the window." sounds={APP} />
      <Section
        title="Desktop banners"
        note="macOS plays these with the banner. The default is whatever alert sound the reader picked."
        sounds={BANNER}
      />
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <TooltipProvider>
      <Demo />
    </TooltipProvider>
  </React.StrictMode>,
);
