import { bearerTokenOf, TokenRejected } from "./bearer-auth.js";
import { HttpError } from "./errors.js";

/**
 * Who is calling the API (docs/service-tokens-plan.md, 3.2 to 3.4 and 3.8).
 *
 *   phone session cookie  -> "phone:<session>"
 *   device token (Bearer) -> "device:<id>"
 *   service token (Bearer, Tunnus client_credentials) -> "service:<client_id>", with its scope grants
 *
 * A request with a Bearer header is judged by that header only: when it is neither a device token
 * nor a valid service token it is refused (401), and the phone cookie is never used instead.
 *
 * Scope grants are "print:<action>[:<printer>]": `print:submit` means every printer (same as
 * `print:submit:*`); `print:submit:default` is the one printer there is today (docs 3.8).
 */

export const DEFAULT_PRINTER = "default";
const SCOPE_GRANT = /^print:(submit|read|generate|admin)(?::([a-z0-9-]{1,32}|\*))?$/;
/** Claims that only a person's token carries. A service token never has them. */
const USER_CLAIMS = ["groups", "email", "preferred_username"];

/**
 * One granted scope string. Returns null for anything that is not a print grant (it grants nothing).
 * @param {string} text
 * @returns {{ action: string, printer: string } | null} printer "*" means every printer
 */
export function parseGrant(text) {
  const match = SCOPE_GRANT.exec(text);
  if (!match) return null;
  return { action: match[1], printer: match[2] ?? "*" };
}

/**
 * True when one of the granted scopes allows `action` on `printer`.
 * @param {string[]} grants
 * @param {"submit" | "read" | "generate" | "admin"} action
 * @param {string} [printer]
 */
export function allows(grants, action, printer = DEFAULT_PRINTER) {
  return grants.some((text) => {
    const grant = parseGrant(text);
    return grant !== null && grant.action === action && (grant.printer === "*" || grant.printer === printer);
  });
}

/**
 * Checks a verified token's claims against the service rules. Throws TokenRejected otherwise.
 * @param {Record<string, any>} claims
 * @param {string} resource SIPSI_SERVICE_RESOURCE (the audience)
 * @returns {{ clientId: string, grants: string[], jti: string | null }}
 */
export function serviceIdentity(claims, resource) {
  const clientId = typeof claims.client_id === "string" && claims.client_id ? claims.client_id : null;
  const who = { clientId, jti: typeof claims.jti === "string" ? claims.jti : null };
  if (!clientId) throw new TokenRejected("not-service", who);
  if (USER_CLAIMS.some((name) => claims[name] !== undefined)) throw new TokenRejected("user-claims", who);
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audience.includes(resource)) throw new TokenRejected("audience", who);
  if (claims.sub !== clientId) throw new TokenRejected("subject", who);
  if (typeof claims.scope !== "string") throw new TokenRejected("no-scope", who);
  return { clientId, grants: claims.scope.split(/\s+/).filter(Boolean), jti: who.jti };
}

/** A JWT has three dot-separated parts; device tokens are opaque strings without dots. */
function looksLikeJwt(token) {
  return token.split(".").length === 3;
}

/**
 * @param {{
 *   bearer: ReturnType<import("./bearer-auth.js").createBearerAuth> | null,
 *   serviceResource: string | null,
 *   servicePrinting: "on" | "off",
 *   devices: { verify: (token: string) => Promise<{ id: string } | null> },
 *   sessions: { verify: (cookie: string | undefined) => Promise<string | null> },
 *   audit: ReturnType<import("./audit.js").createAuditLog>,
 * }} deps
 */
export function createCallers({ bearer, serviceResource, servicePrinting, devices, sessions, audit }) {
  /** One identification per request, so that a rejected token is audited once. */
  const memo = new WeakMap();

  /** @param {unknown} error */
  async function refuse(error) {
    if (error instanceof TokenRejected) {
      await audit.writeRejected({ clientId: error.clientId, reason: error.reason, jti: error.jti }).catch(() => {});
    }
    throw new HttpError(401, "invalid or expired token");
  }

  /** @param {import("fastify").FastifyRequest} request */
  async function identify(request) {
    const auth = request.headers?.authorization;
    if (typeof auth === "string" && auth.startsWith("Bearer ")) {
      const token = bearerTokenOf(request);
      if (token && serviceResource && bearer && looksLikeJwt(token)) {
        let identity;
        try {
          identity = serviceIdentity(await bearer.verifyToken(token), serviceResource);
        } catch (error) {
          return refuse(error);
        }
        if (servicePrinting === "off") {
          throw new HttpError(503, "service printing is switched off");
        }
        return { kind: "service", scope: `service:${identity.clientId}`, service: identity };
      }
      const device = token ? await devices.verify(token) : null;
      if (device) return { kind: "device", scope: `device:${device.id}`, service: null };
      // Not a device token, not a service token: refused. No fall back to the phone cookie.
      return refuse(new TokenRejected("unknown-token"));
    }
    const phone = await sessions.verify(request.headers?.cookie);
    return phone ? { kind: "phone", scope: `phone:${phone}`, service: null } : null;
  }

  /**
   * The caller of a request, or null when nobody is signed in (phone cookie or Bearer).
   * @param {import("fastify").FastifyRequest} request
   * @returns {Promise<{ kind: "phone" | "device" | "service", scope: string, service: { clientId: string, grants: string[], jti: string | null } | null } | null>}
   */
  function resolveCaller(request) {
    let pending = memo.get(request);
    if (!pending) {
      pending = identify(request);
      memo.set(request, pending);
    }
    return pending;
  }

  /**
   * Scope check for a service caller. Phones and devices pass (they have no grants to check).
   * A missing grant is 403 with the body error "scope" and an audit row.
   * @param {Awaited<ReturnType<typeof resolveCaller>>} caller
   * @param {"submit" | "read" | "generate" | "admin"} action
   * @param {string} [printer]
   */
  async function requireGrant(caller, action, printer = DEFAULT_PRINTER) {
    if (!caller?.service) return;
    if (allows(caller.service.grants, action, printer)) return;
    await audit
      .write({
        actorType: "service",
        actorId: caller.service.clientId,
        action: "job.refused.scope",
        reason: `print:${action}:${printer}`,
        jti: caller.service.jti,
      })
      .catch(() => {});
    throw new HttpError(403, "scope");
  }

  return {
    resolveCaller,
    /** @param {import("fastify").FastifyRequest} request @returns {Promise<string | null>} */
    async resolveScope(request) {
      return (await resolveCaller(request))?.scope ?? null;
    },
    requireGrant,
  };
}
