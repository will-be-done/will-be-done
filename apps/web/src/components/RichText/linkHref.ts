const SAFE_SCHEME = /^(?:https?|mailto|tel):/i;
const ANY_SCHEME = /^[a-z][a-z\d+.-]*:/i;

// The href a stored link opens, or undefined for schemes such as
// `javascript:` that must not be followed.
export function linkHref(href: string, text = "") {
  if (!href) return undefined;
  // Bare www. links get a secure scheme, as linkified text did before.
  if (href === `http://${text}` && text.startsWith("www.")) {
    return `https://${text}`;
  }
  if (SAFE_SCHEME.test(href)) return href;
  if (ANY_SCHEME.test(href)) return undefined;
  if (/^[/#?.]/.test(href)) return href;
  return `https://${href}`;
}
