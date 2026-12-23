export const MAX_SLUG_LENGTH = 64;

export const LOCATION_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isValidLocationSlug(slug: unknown): slug is string {
  return (
    typeof slug === "string" &&
    slug.length > 0 &&
    slug.length <= MAX_SLUG_LENGTH &&
    LOCATION_SLUG_REGEX.test(slug)
  );
}
