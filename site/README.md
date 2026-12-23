# Robo-Pi research site

Astro + MDX, static output. English only.

```sh
npm install --ignore-scripts
npm run dev       # http://localhost:4321
npm run build     # static site in dist/, deployable to here.now as before
```

- `src/styles/tokens.css`: colors, type scale, spacing, motion tokens (light and dark).
- `src/styles/brand.css`: the brand palette; `src/styles/brand-pages.css` applies it to the blog, home, Skills, Moments and Methods pages (`brand: true` in their frontmatter).
- `src/components/`: post building blocks (SectionHead, TLDR, Summary, Figure, Term, Ev, NumberCards).
- `src/components/hero/FishReplay.astro`: the hero replay. Frames come from `src/data/fish-trial.ts`; add `{ t, src, alt }` entries there when per-frame trial data is available.
- `src/components/placement/PlacementMap.astro`: the timescale x reversibility figure with the ablation drill-down. Numbers live in `src/data/ablations.ts`.
- `src/components/charts/`: the blog's hover figures (1, 8 and 10). Their numbers are in `src/data/charts.json`, written by `python3 -I scripts/derive-charts.py <analysis dir>`.
- `src/lib/plotly-theme.ts`: the shared Plotly look. Plotly is loaded only when a chart scrolls near the viewport.
- `/dev/` renders the developer workbench, runtime schematic, and 26-item capability catalog.
- `/design/` renders the design system.

Animations respect `prefers-reduced-motion`: the replay jumps to its end state and transitions are instant.
