import type { Metadata } from "next";
import { Deck } from "./Deck";

export const metadata: Metadata = {
  title: "Carbon — Business plan",
  description: "Carbon's business plan deck.",
  robots: { index: false, follow: false },
};

export default function DeckPage() {
  return <Deck />;
}
