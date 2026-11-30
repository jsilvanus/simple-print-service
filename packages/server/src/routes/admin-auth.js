import { HttpError } from "../errors.js";

export const SESSION_COOKIE = "sipsi_admin";
export const STATE_COOKIE = "sipsi_admin_login";

/**
 * Reads one cookie from a Cookie header.
 * @param {string | undefined} header
 * @param {string} name
 * @returns {string | undefined}
 */
export function readCookie(header, name) {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

/**
 * @param {string} name
 * @param {string} value
 * @param {{ maxAge: number, secure: boolean }} options
 */
function cookieHeader(name, value, { maxAge, secure }) {
  const parts = [`${name}=${value}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAge}`];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

/**
 * Admin sign-in routes. Login starts at GET /admin/login, Tunnus sends the browser back to
 * GET /api/auth/callback, and POST /admin/logout clears the session. Nothing else is affected.
 * @param {import("fastify").FastifyInstance} app
 * @param {{ auth: ReturnType<import("../admin-auth.js").createAdminAuth>, secure: boolean, basePath?: string, log?: (message: string) => void }} deps
 */
export function registerAdminAuthRoutes(app, { auth, secure, basePath = "", log = () => {} }) {
  app.get("/admin/login", async (request, reply) => {
    const { location, stateCookie } = await auth.beginLogin();
    reply.header("set-cookie", cookieHeader(STATE_COOKIE, stateCookie, { maxAge: 600, secure }));
    return reply.code(302).header("location", location).send();
  });

  app.get("/api/auth/callback", async (request, reply) => {
    const { code, state, error } = request.query ?? {};
    const stateCookie = readCookie(request.headers.cookie, STATE_COOKIE);
    if (error || typeof code !== "string" || typeof state !== "string") {
      throw new HttpError(400, "sign-in was not completed");
    }
    let result;
    try {
      result = await auth.finishLogin({ code, state, stateCookie });
    } catch (err) {
      // The reason stays in the log, never in the response.
      log(`admin sign-in refused: ${err instanceof Error ? err.message : String(err)}`);
      throw new HttpError(403, "admin sign-in required");
    }
    const maxAge = 8 * 60 * 60;
    reply.header("set-cookie", [
      cookieHeader(SESSION_COOKIE, result.sessionCookie, { maxAge, secure }),
      cookieHeader(STATE_COOKIE, "", { maxAge: 0, secure }),
    ]);
    return reply.code(302).header("location", `${basePath}/admin`).send();
  });

  app.post("/admin/logout", async (request, reply) => {
    reply.header("set-cookie", cookieHeader(SESSION_COOKIE, "", { maxAge: 0, secure }));
    return reply.code(204).send();
  });
}
