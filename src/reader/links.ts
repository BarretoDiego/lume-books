// The book's trusted spine provides the base. EPUB-supplied <base> stays blocked.
export function resolveBookLink(
  href: string,
  sectionHref: string,
): string | null {
  const value = href.trim();
  if (!value || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(value)) return null;
  try {
    const target = new URL(value, new URL(sectionHref, "https://epub.local/"));
    if (target.origin !== "https://epub.local") return null;
    return decodeURIComponent(target.pathname.slice(1)) + target.hash;
  } catch {
    return null;
  }
}
