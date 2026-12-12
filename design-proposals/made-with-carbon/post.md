# #MadeWithCarbon

A call for people to share what they make with Carbon. Posters live on the
"Made with Carbon" canvas; PNGs are in `out/`.

| Poster | 16:9 (X, LinkedIn) | 4:5 (Instagram) |
| --- | --- | --- |
| Open call | `open-call-16x9.png` | `open-call-4x5.png` |
| Open call, dark | `open-call-dark-16x9.png` | `open-call-dark-4x5.png` |
| What you built | `what-you-built-16x9.png` | `what-you-built-4x5.png` |
| Your Atom | `your-atom-16x9.png` | `your-atom-4x5.png` |
| Your setup | `your-setup-16x9.png` | `your-setup-4x5.png` |
| Rewards | `rewards-16x9.png` | `rewards-4x5.png` |

## Launch post

### X (open call poster)

> Made something with Carbon? Show us.
>
> The app you shipped, the Atom you shaped, the setup you work in. Post it with #MadeWithCarbon and we'll repost our favourites.
>
> carbonhq.sh

### LinkedIn (open call poster)

> Carbon is free and open source, and we want to see what you make with it.
>
> Post it with #MadeWithCarbon:
>
> → What you built: an app, a site, a design, a tool.
> → Your Atom: its shape, its name, the job you gave it.
> → Your setup: your sessions side by side, your theme, your crew.
>
> We'll repost our favourites. Built something worth keeping? Add it to the Showcase at carbonhq.sh/showcase.

### Instagram (open call 4:5, or all four as a carousel)

> Made with Carbon. Show us what you make with it.
>
> Your build, your Atom, your setup. Tag #MadeWithCarbon.
>
> carbonhq.sh

## Follow-ups, one angle each

Post these over the following days, each with its own poster.

**What you built**
> Built it with Carbon? Show us. Post it with #MadeWithCarbon, and add it to the Showcase: carbonhq.sh/showcase

**Your Atom**
> Show us your Atom. Its shape, its name, the job you gave it. #MadeWithCarbon

**Your setup**
> Show us your setup. Screenshot your sessions, your theme, your crew. #MadeWithCarbon

## Rewards (rewards poster)

The three most viral #MadeWithCarbon posts win. #1: Carbon merch + $100. #2: Carbon Sweatshirt + Cap. #3: Carbon T-shirt. Ends December 31.

**X**
> The most viral #MadeWithCarbon posts win.
>
> #1 Carbon merch + $100
> #2 Carbon Sweatshirt + Cap
> #3 Carbon T-shirt
>
> Show us what you built, your Atom or your setup. Ends December 31.

**LinkedIn / Instagram**
> Post what you make with Carbon and tag #MadeWithCarbon. The three most viral posts win: Carbon merch plus $100 for #1, a Carbon Sweatshirt and Cap for #2, and a Carbon T-shirt for #3. Ends December 31.

## Remaking the posters

The mascot is the app's own Atom, drawn by `apps/web/src/components/atoms/halftoneMolecule.ts`.
`atom-svg.ts` runs that painter and writes each Atom to `atoms/` as SVG paths.
`build.mjs` turns those into one HTML group per poster for `carbon canvas layer html`.
