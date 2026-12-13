import { HttpError } from "../errors.js";

/**
 * Print job routes. The caller's scope comes from the scope resolver (phone session cookie or device
 * token, see phone-session.js). Without one, the routes answer 401, so nothing prints anonymously.
 * @param {import("fastify").FastifyInstance} app
 * @param {{ jobs: ReturnType<import("../jobs.js").createJobStore>, resolveScope: (request: import("fastify").FastifyRequest) => Promise<string | null> }} deps
 */
export function registerJobRoutes(app, { jobs, resolveScope }) {
  /** @param {import("fastify").FastifyRequest} request */
  async function scopeOf(request) {
    const scope = await resolveScope(request);
    if (!scope) throw new HttpError(401, "sign in with a phone session or a device token");
    return scope;
  }

  app.post("/api/v1/jobs", async (request, reply) => {
    const scope = await scopeOf(request);
    // A valid X-Voucher-Token (see routes/vouchers.js) pays from the voucher instead of the scope quota.
    const job = await jobs.create(scope, request.body, { voucherId: request.voucher?.id ?? null });
    return reply.code(201).send(job);
  });

  app.get("/api/v1/jobs", async (request) => ({ items: await jobs.listForScope(await scopeOf(request)) }));

  app.get("/api/v1/jobs/:id", async (request) => jobs.getForScope(request.params.id, await scopeOf(request)));
}
