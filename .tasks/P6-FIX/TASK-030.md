# TASK-030: Extract Pure `isValidLocationSlug` Helper & Sync `MAX_SLUG_LENGTH = 64` Across Web (`apps/web`)
- **Phase:** P6-FIX
- **Security Gate:** NONE
- **Target Files:** apps/web/src/lib/slug.ts, apps/web/src/app/locations/[slug]/page.tsx, apps/web/src/components/viewer/LocationViewerShell.tsx, apps/web/src/lib/api.ts, apps/web/src/app/studio/page.tsx, apps/web/src/lib/__tests__/slug.test.ts

## Objective
Fix **BUG-02** (Issue #33) and **BUG-04** (Issue #35) by extracting the pure, server/client-safe slug validation helper out of `"use client"` `LocationViewerShell.tsx` into `apps/web/src/lib/slug.ts` and synchronizing `MAX_SLUG_LENGTH = 64` across all `apps/web/src/` consumers to match `crates/shared-models` and `0001_init.sql`.

## Acceptance Criteria
- [ ] `apps/web/src/lib/slug.ts` is a pure TypeScript module with **NO** `"use client"` directive and zero React/DOM/browser imports; exports canonical `MAX_SLUG_LENGTH = 64`, `LOCATION_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/`, and `isValidLocationSlug(slug: unknown): slug is string`.
- [ ] `apps/web/src/app/locations/[slug]/page.tsx` (React Server Component) imports `isValidLocationSlug` exclusively from `@/lib/slug` (never from `"use client"` `LocationViewerShell.tsx`), ensuring `GET /locations/<valid-slug>` renders with `HTTP 200` on Next.js standalone production builds and invalid slugs invoke `notFound()`.
- [ ] `apps/web/src/components/viewer/LocationViewerShell.tsx`, `apps/web/src/lib/api.ts`, and `apps/web/src/app/studio/page.tsx` remove all duplicated `MAX_SLUG_LENGTH = 100` / `slug.length > 100` / `SLUG_REGEX` definitions and use `MAX_SLUG_LENGTH` (`64`) and `isValidLocationSlug` from `@/lib/slug` (updating Studio UI validation error text from `1–100` to `1–64`; `LocationViewerShell.tsx` may re-export `isValidLocationSlug` from `@/lib/slug` if needed to preserve existing client/test imports without affecting RSC).
- [ ] `apps/web/src/lib/__tests__/slug.test.ts` adds unit tests verifying exact boundary behavior: 1-char and 64-char slugs pass (`true`), 0-char and 65-char slugs fail (`false`), uppercase/path-traversal/consecutive-hyphen/leading-trailing-hyphen slugs fail (`false`), and `getLocationBySlug` in `apps/web/src/lib/api.ts` rejects 65-char slugs while accepting 64-char slugs.
- [ ] Deterministic Gate verification: `cd apps/web && npm run lint && npx tsc --noEmit && npm test && npm run build` passes with exit code `0`, confirming the Next.js standalone production build compiles cleanly without RSC client-reference errors on `/locations/[slug]`.
- [ ] GitHub Issue linkage: The PR description MUST include `Closes #33` and `Closes #35`.
