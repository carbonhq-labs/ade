import type { Metadata } from "next";
import { Admin } from "./Admin";

export const metadata: Metadata = {
  title: "Showcase admin - Carbon",
  robots: { index: false, follow: false },
};

export default function ShowcaseAdmin() {
  return <Admin />;
}
