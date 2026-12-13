import { ApiError, ConfigError } from "./errors.js";

/**
 * HTTP client for the SiPSi API. Uses the global fetch only (no dependencies).
 *
 * Two kinds of credential, both optional:
 *   - a Tunnus bearer token, sent as `Authorization: Bearer ...` (the leaflet routes accept it);
 *   - a session cookie, sent as `Cookie: ...` (the admin routes accept only this for now).
 * Neither is ever printed, and error messages carry only the server's `error` text.
 */

/**
 * Reads the connection settings from the environment.
 * @param {Record<string, string | undefined>} env
 * @returns {{ baseUrl: string, token: string | null, cookie: string | null }}
 */
export function readConfig(env) {
  const raw = (env.SIPSI_URL ?? "").trim();
  if (!raw) throw new ConfigError("SIPSI_URL is not set (the SiPSi base URL, for example https://sipsi.example)");
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ConfigError("SIPSI_URL is not a valid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ConfigError("SIPSI_URL must start with http:// or https://");
  }
  return {
    baseUrl: raw.replace(/\/+$/, ""),
    token: (env.SIPSI_TOKEN ?? "").trim() || null,
    cookie: (env.SIPSI_COOKIE ?? "").trim() || null,
  };
}

/**
 * @param {object} options
 * @param {string} options.baseUrl
 * @param {string | null} [options.token]
 * @param {string | null} [options.cookie]
 * @param {typeof fetch} [options.fetchImpl]
 */
export function createClient({ baseUrl, token = null, cookie = null, fetchImpl = globalThis.fetch }) {
  /**
   * Sends one request and returns the parsed JSON body (null for an empty body).
   * @param {string} method
   * @param {string} path            e.g. /api/v1/health
   * @param {{ query?: Record<string, string | number | boolean | undefined>, body?: unknown, form?: FormData }} [options]
   */
  async function request(method, path, { query, body, form } = {}) {
    let url = `${baseUrl}${path}`;
    if (query) {
      const search = new URL(url);
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value !== null && value !== "") search.searchParams.set(key, String(value));
      }
      url = search.toString();
    }
    /** @type {Record<string, string>} */
    const headers = { accept: "application/json" };
    if (token) headers.authorization = `Bearer ${token}`;
    if (cookie) headers.cookie = cookie;
    /** @type {RequestInit} */
    const init = { method, headers };
    if (form) {
      init.body = form;
    } else if (body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }

    let response;
    try {
      response = await fetchImpl(url, init);
    } catch (error) {
      const origin = new URL(baseUrl).origin;
      const reason = error?.cause?.code ?? error?.message ?? "request failed";
      throw new ApiError(null, `cannot reach SiPSi at ${origin} (${reason})`);
    }
    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (!response.ok) {
      const message = data && typeof data === "object" && typeof data.error === "string" ? data.error : `HTTP ${response.status}`;
      throw new ApiError(response.status, message);
    }
    return data;
  }

  return {
    baseUrl,
    request,
    get: (path, query) => request("GET", path, { query }),
    post: (path, body) => request("POST", path, { body }),
    put: (path, body) => request("PUT", path, { body }),
    patch: (path, body) => request("PATCH", path, { body }),
    delete: (path) => request("DELETE", path),
    putForm: (path, form) => request("PUT", path, { form }),
  };
}
