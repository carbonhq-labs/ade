# Carbon for designers: two landing page directions

Two design options for a designer-focused Carbon landing page, built around the Design workspace (same copy, same Carbon assets, different style). They share the hero and the closing sections; only the dark middle differs.

- **Option A, Figma style** (`/figma-style`): agent cursors select, clear and draw the real canvas prototype; agents retype the copy and bring in the screen-size board; feature cards (point and say, DESIGN.md, resizing); design notes as comments on the page grid with each writer's cursor; the FAQ as pinned questions on the workspace's parts.
- **Option B, Apple style** (`/`): the product window opens on Design behind "Build with agents" and lets visitors switch to Home, Spaces, and Issues. The page continues with a word-by-word statement, the screen-size canvas, figures, quotes, the highlights carousel, and the animated FAQ.

## Viewing

Start the marketing site:

```bash
cd apps/web
pnpm dev
```

Open `/figma-style` and `/` on that server. The templates and demo assets live in `apps/web/public/design-proposals/carbon-for-designers/`. The legacy `/apple-style` and `/design-workspace` URLs redirect to the homepage.

## Notes

- `demos/` contains the Design workspace board, switch, and Theme tab. Figma style uses the bundled `CanvasPreview`. Apple style uses `/preview/product-window` for its four product views. See [the bundle build notes](vendor/canvas-demo.BUILD.md).
- Both pages use the marketing site's Carbon Sans variable font.
- The testimonials (other than one) and the figures are the design workspace page's illustrative samples.
