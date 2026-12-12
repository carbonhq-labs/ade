type Testimonial = {
  name: string;
  text: string;
  designText?: string;
  avatar: string;
  kind: "real" | "sample";
};

type Statistic = {
  kind: "statistic";
  value: string;
  label: string;
};

export const REVIEWS_AND_STATS: (Testimonial | Statistic)[] = [
  {
    name: "Lucas Huang",
    avatar: "/avatars/lucas-huang.jpg",
    text: "I can atest it’s a game changer",
    kind: "real",
  },
  { kind: "statistic", value: "2.4k", label: "Monthly active users" },
  {
    name: "Lucas Poyart",
    avatar: "/avatars/lucas-poyart.jpg",
    text: "I love being able to connect multiple agents and have them work side by side on my designs. It definitely improved my workflows.",
    kind: "real",
  },
  { kind: "statistic", value: "86k", label: "Agent sessions run" },
  {
    name: "Elise Rasinger",
    avatar: "/avatars/elise-rasinger.jpg",
    text: "I think of Carbon as the best alternative to Codex or Claude Code for designers who code, or engineers who design.",
    kind: "real",
  },
  { kind: "statistic", value: "220k", label: "Pull requests merged" },
  {
    name: "Sai Ganesh Kalimisetty",
    avatar: "/avatars/sai-ganesh-kalimisetty.jpg",
    text: "Being able to design with Gemini + Claude + ChatGPT at the same time, on the same canvas. This is crazy.",
    kind: "real",
  },
  { kind: "statistic", value: "6.8k", label: "Total downloads" },
  {
    name: "Ayush Dwivedi",
    avatar: "/avatars/ayush-dwivedi.jpg",
    text: "Since I discovered Carbon, I’m able to work on multiple threads, on multiple machines, side by side. It is so empowering.",
    kind: "real",
  },
];
