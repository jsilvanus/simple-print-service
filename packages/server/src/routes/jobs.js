import { HttpError } from "../errors.js";

const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,128}$/;

/**
 * The Idempotency-Key header of a service client's job request: required, 1 to 128 visible ASCII characters.
 * @param {unknown} value
 * @returns {string}
 */
export function idempotencyKeyOf(value) {
  if (value === undefined) throw new HttpError(400, "Idempotency-Key header is required for service callers");
  if (typeof value !== "string" || !IDEMPOTENCY_KEY.test(value)) {
    throw new HttpError(400, "Idempotency-Key must be 1 to 128 visible characters");
  }
  return value;
}

/**
 * Print job routes. The caller comes from the caller resolver (phone session cookie, device token or
 * Tunnus service token, see caller.js). Without one the routes answer 401, so nothing prints anonymously.
 * Service callers need the print:submit grant for jobs and print:read for the leaflet list.
 * @param {import("fastify").FastifyInstance} app
 * @param {{
 *   jobs: ReturnType<import("../jobs.js").createJobStore>,
 *   callerOf: (request: import("fastify").FastifyRequest) => Promise<{ scope: string, service: { jti: string | null } | null } | null>,
 *   requireGrant: (caller: any, action: "submit" | "read" | "generate" | "admin", printer?: string) => Promise<void>,
 *   leaflets: { list: (options: object) => Promise<object[]> },
 * }} deps
 */
export function registerJobRoutes(app, { jobs, callerOf, requireGrant, leaflets }) {
  /** @param {import("fastify").FastifyRequest} request */
  async function requireCaller(request) {
    const caller = await callerOf(request);
    if (!caller) throw new HttpError(401, "sign in with a phone session or a device token");
    return caller;
  }

  app.post("/api/v1/jobs", async (request, reply) => {
    const caller = await requireCaller(request);
    if (!caller.service) {
      // A valid X-Voucher-Token (see routes/vouchers.js) pays from the voucher instead of the scope quota.
      const job = await jobs.create(caller.scope, request.body, { voucherId: request.voucher?.id ?? null });
      return reply.code(201).send(job);
    }
    await requireGrant(caller, "submit");
    const idempotencyKey = idempotencyKeyOf(request.headers["idempotency-key"]);
    const { job, replayed } = await jobs.createForService(caller.scope, request.body, {
      idempotencyKey,
      jti: caller.service.jti,
    });
    // A repeat of an earlier request answers 200 with the original job; nothing is printed or charged again.
    return reply.code(replayed ? 200 : 201).send(job);
  });

  app.get("/api/v1/jobs", async (request) => {
    const caller = await requireCaller(request);
    await requireGrant(caller, "submit");
    return { items: await jobs.listForScope(caller.scope) };
  });

  app.get("/api/v1/jobs/:id", async (request) => {
    const caller = await requireCaller(request);
    await requireGrant(caller, "submit");
    return jobs.getForScope(request.params.id, caller.scope);
  });

  // For status displays and service clients: the leaflets that may be printed by services (serviceAllowed,
  // active, with a PDF). Needs print:read.
  app.get("/api/v1/service/leaflets", async (request) => {
    const caller = await requireCaller(request);
    if (!caller.service) throw new HttpError(403, "scope");
    await requireGrant(caller, "read");
    const items = (await leaflets.list({})).filter((leaflet) => leaflet.serviceAllowed && leaflet.hasPdf);
    return {
      items: items.map((leaflet) => ({ id: leaflet.id, title: leaflet.title, sides: leaflet.sides, pageCount: leaflet.pageCount })),
    };
  });
}
