# TASK-018: Cinema UI Shell, Tailwind Styling & Standalone Next.js Config (`apps/web`)
- **Phase:** P4-WEB
- **Security Gate:** NONE
- **Target Files:** apps/web/next.config.mjs, apps/web/tailwind.config.ts, apps/web/postcss.config.mjs, apps/web/src/app/globals.css, apps/web/src/app/layout.tsx

## Objective
Configure Next.js 14 standalone build output, Tailwind CSS dark cinema theme tokens, and the persistent App Router navigation UI shell (`Explore` and `Studio`) without introducing hardcoded hosts or CORS headers.

## Acceptance Criteria
- [ ] `apps/web/next.config.mjs` enables `reactStrictMode: true`, `output: "standalone"`, `poweredByHeader: false`, and `images: { unoptimized: true }` (compatible with relative `/storage/*` proxied assets); contains zero hardcoded hostnames/ports, zero secrets, and zero CORS headers (strict CORS remains exclusively in `infra/nginx`).
- [ ] `apps/web/tailwind.config.ts` and `apps/web/postcss.config.mjs` configure Tailwind content scanning across `./src/**/*.{ts,tsx}` with dark cinema surface/accent utility tokens and standard `tailwindcss` + `autoprefixer` plugins.
- [ ] `apps/web/src/app/globals.css` defines `@tailwind base`, `@tailwind components`, `@tailwind utilities`, and full-bleed dark viewport styling suited for 3D WebGL canvases (`overflow-x-hidden`, crisp focus rings, custom range input styling).
- [ ] `apps/web/src/app/layout.tsx` imports `./globals.css` and renders a responsive top navigation shell linking to `/` (Explore) and `/studio` (Studio) using Next.js `<Link>`, semantic `<header>`/`<main>` landmarks, and accessible keyboard focus states.
- [ ] Deterministic Gate verification: `npm run lint`, `npx tsc --noEmit`, and `npm run build` in `apps/web` all exit with code `0`.
