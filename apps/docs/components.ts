import { defineComponents } from "blume";
import CjkFonts from "./components/CjkFonts.astro";

export default defineComponents({
  layout: {
    PageHeader: CjkFonts,
  },
});
