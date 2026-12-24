# TASK-017: Next.js 14+ Web Bootstrap, TypeScript Strict Mode & ESLint Gate (`apps/web`)
- **Phase:** P4-WEB
- **Security Gate:** NONE
- **Target Files:** apps/web/package.json, apps/web/package-lock.json, apps/web/tsconfig.json, apps/web/.eslintrc.json, apps/web/src/app/layout.tsx

## Objective
Bootstrap the `apps/web` Next.js 14+ (App Router) TypeScript workspace with pinned dependencies (`next`, `react`, `react-dom`, `three`, `@types/three`, `zustand`, `tailwindcss`, `vitest`, `eslint-config-next`) so the GitHub Actions `web-check` Deterministic Gate (`npm ci`, `npm run lint`, `npx tsc --noEmit`) passes immediately.

## Acceptance Criteria
- [ ] `apps/web/package.json` and deterministic `apps/web/package-lock.json` (Node 20 compatible, `npm ci` clean) pin `next` (14.x), `react` / `react-dom` (18.x), `three` + `@types/three`, `zustand`, `tailwindcss`, `postcss`, `autoprefixer`, `typescript`, `eslint`, `eslint-config-next`, `vitest`, and `jsdom`, and define scripts: `dev`, `build`, `start`, `lint`, `typecheck` (`tsc --noEmit`), and `test` (`vitest run`).
- [ ] `apps/web/tsconfig.json` enables `"strict": true`, `"noEmit": true`, `"noUncheckedIndexedAccess": true`, `"moduleResolution": "bundler"`, Next.js TypeScript plugin, and the `@/*` -> `./src/*` path alias.
- [ ] `apps/web/.eslintrc.json` extends `next/core-web-vitals` and `next/typescript` (or equivalent non-interactive Next.js 14 TypeScript lint config) so `npm run lint` runs non-interactively in CI with zero prompts and zero warnings/errors.
- [ ] `apps/web/src/app/layout.tsx` provides a minimal valid App Router `RootLayout` (`html`, `body`, typed `Metadata`) so `next lint` and `npx tsc --noEmit` discover valid inputs immediately.
- [ ] Deterministic Gate verification: running `npm ci && npm run lint && npx tsc --noEmit` in `apps/web` exits with code `0`.
