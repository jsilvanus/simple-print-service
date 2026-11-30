import { createAdminAuth } from "./admin-auth.js";
import { readCookie, SESSION_COOKIE } from "./routes/admin-auth.js";

/**
 * Reads the admin sign-in settings from the environment. All of them are required together;
 * a partial setup keeps the admin routes closed and says which setting is missing.
 * @param {Record<string, string | undefined>} env
 * @param {{ fetchImpl?: typeof fetch, now?: () => number, log?: (message: string) => void }} [options]
 * @returns {{ resolveAdmin: (request: import("fastify").FastifyRequest) => boolean, adminAuth: { auth: ReturnType<typeof createAdminAuth>, secure: boolean, log: (m: string) => void } } | null}
 */
export function adminFromEnv(env, { fetchImpl, now, log = () => {} } = {}) {
  const required = {
    SIPSI_TUNNUS_ISSUER: env.SIPSI_TUNNUS_ISSUER,
    SIPSI_TUNNUS_CLIENT_ID: env.SIPSI_TUNNUS_CLIENT_ID,
    SIPSI_TUNNUS_CLIENT_SECRET: env.SIPSI_TUNNUS_CLIENT_SECRET,
    SIPSI_PUBLIC_URL: env.SIPSI_PUBLIC_URL,
    SIPSI_ADMIN_GROUP: env.SIPSI_ADMIN_GROUP,
    SIPSI_SESSION_SECRET: env.SIPSI_SESSION_SECRET,
  };
  const missing = Object.entries(required)
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length > 0) {
    log(`admin sign-in not configured (missing ${missing.join(", ")}): admin routes stay closed`);
    return null;
  }
  const publicUrl = new URL(env.SIPSI_PUBLIC_URL);
  // The app may sit under a path prefix behind Traefik (e.g. /sipsi). Keep it in every redirect.
  const prefix = publicUrl.pathname.replace(/\/+$/, "");
  const auth = createAdminAuth({
    issuer: env.SIPSI_TUNNUS_ISSUER,
    clientId: env.SIPSI_TUNNUS_CLIENT_ID,
    clientSecret: env.SIPSI_TUNNUS_CLIENT_SECRET,
    redirectUri: `${publicUrl.origin}${prefix}/api/auth/callback`,
    basePath: prefix,
    adminGroup: env.SIPSI_ADMIN_GROUP,
    sessionSecret: env.SIPSI_SESSION_SECRET,
    fetchImpl,
    now,
  });
  return {
    resolveAdmin: (request) => auth.isAdminSession(readCookie(request.headers.cookie, SESSION_COOKIE)),
    adminAuth: { auth, secure: publicUrl.protocol === "https:", basePath: prefix, log },
  };
}
