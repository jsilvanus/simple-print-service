import { HttpError } from "../errors.js";

/**
 * Print job routes. The caller's scope comes from the scope resolver (phone session or device
 * token). Without one, the routes answer 401, so nothing prints anonymously.
 * @param {import("fastify").FastifyInstance} app
 * @param {{ jobs: ReturnType<import("../jobs.js").createJobStore>, resolveScope: (request: import("fastify").FastifyRequest) => string | null }} deps
 */
export function registerJobRoutes(app, { jobs, resolveScope }) {
  /** @param {import("fastify").FastifyRequest} request */
  function scopeOf(request) {
    const scope = resolveScope(request);
    if (!scope) throw new HttpError(401, "sign in with a phone session or a device token");
    return scope;
  }

  app.post("/api/v1/jobs", async (request, reply) => {
    // A valid X-Voucher-Token (see routes/vouchers.js) pays from the voucher instead of the scope quota.
    const job = await jobs.create(scopeOf(request), request.body, { voucherId: request.voucher?.id ?? null });
    return reply.code(201).send(job);
  });

  app.get("/api/v1/jobs", async (request) => ({ items: await jobs.listForScope(scopeOf(request)) }));

  app.get("/api/v1/jobs/:id", async (request) => jobs.getForScope(request.params.id, scopeOf(request)));
}
