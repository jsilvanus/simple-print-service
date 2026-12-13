/** Longest `return` value the phone page accepts (characters). */
export const RETURN_URL_MAX_LENGTH = 2048;

/**
 * Checks the `return` query value of the phone page (Sissi tap-to-print and kiosk). Returns the
 * normalised absolute URL when it is an http or https URL without credentials, else null.
 *
 * This function is also inlined into the page script (its source text is put into the page with
 * `safeReturnUrl.toString()`), so it must stay self-contained: no imports, no module-level names.
 * @param {unknown} value
 * @returns {string | null}
 */
export function safeReturnUrl(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return null;
  // No spaces or control characters at all: a return address is typed by a tool, not by a person.
  if (/[\u0000- \u007f]/.test(value)) return null;
  const schemeEnd = value.indexOf("://");
  if (schemeEnd < 0) return null;
  // Credentials would sit before the first "/", "?" or "#" of the authority, marked by "@".
  const authority = value.slice(schemeEnd + 3).split(/[/?#]/)[0];
  if (authority.includes("@")) return null;
  let url;
  try {
    url = new URL(value);
  } catch (error) {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;
  if (!url.hostname) return null;
  return url.href;
}
