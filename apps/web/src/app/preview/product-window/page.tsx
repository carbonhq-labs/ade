import type { Metadata } from "next";
import { ProductWindow } from "./ProductWindow";

export const metadata: Metadata = {
  title: "Carbon product preview",
  robots: { index: false, follow: false },
};

export default function ProductWindowPage() {
  return <ProductWindow />;
}
