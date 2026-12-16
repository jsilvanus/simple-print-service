/**
 * Tunnus Service Discovery registration and heartbeat for SiPSi.
 * Registers SiPSi as `type: "print"` with an `export_target` for Canva (`pdf_standard`, `a4`).
 */

/**
 * Builds the Tunnus Discovery service registration payload for SiPSi.
 * @param {object} options
 * @param {string} options.publicUrl
 * @param {string} [options.serviceId]
 * @param {string} [options.serviceName]
 * @param {string} [options.venue]
 * @param {string} [options.clientId]
 * @param {string} [options.organization] shown in names as "Sipsi - ... (organization)"
 */
export const DEFAULT_ORGANIZATION = "Riihimäen seurakunta";

export function buildSipsiDiscoveryPayload({
  publicUrl,
  serviceId = "sipsi",
  serviceName = `Sipsi (${DEFAULT_ORGANIZATION})`,
  venue = "parish-wide",
  clientId,
  organization = DEFAULT_ORGANIZATION,
}) {
  const baseUrl = String(publicUrl || "").replace(/\/+$/, "");
  const org = String(organization || "").trim() || DEFAULT_ORGANIZATION;
  return {
    id: serviceId,
    name: serviceName,
    type: "print",
    venue,
    endpoint_url: baseUrl,
    ui_url: `${baseUrl}/admin`,
    openapi_url: `${baseUrl}/api/v1/openapi.json`,
    endpoints: {
      health: `${baseUrl}/api/v1/health`,
      admin: `${baseUrl}/admin`,
      api: `${baseUrl}/api/v1`,
    },
    auth: clientId ? { type: "oidc", client_id: clientId } : { type: "none" },
    capabilities: ["print_leaflet", "media_library", "export_target"],
    metadata: {
      organization: org,
      media_library: {
        list_endpoint: "/api/v1/leaflets?includeInactive=true",
        thumbnail_endpoint: "/api/v1/leaflets/{id}/thumbnail",
        page_image_endpoint: "/api/v1/leaflets/{id}/pages/{page}/image",
        supports_overwrite: true,
      },
      export_targets: [
        {
          id: "sipsi-leaflets",
          name: `Sipsi - Esitteiden itsetulostus (${org})`,
          description: "Esitteiden itsetulostus",
          category: "print",
          formats: ["pdf_standard"],
          document_size: "a4",
          multi_page: false,
          ingest: {
            path: "/api/v1/leaflets",
            method: "POST",
            content_type: "application/json",
          },
        },
      ],
    },
    disabled: false,
  };
}

/**
 * Starts Tunnus discovery registration and periodic heartbeats.
 * @param {object} options
 * @param {string} options.tunnusUrl
 * @param {string} options.clientId
 * @param {string} options.clientSecret
 * @param {string} options.publicUrl
 * @param {string} [options.serviceId]
 * @param {string} [options.serviceName]
 * @param {string} [options.venue]
 * @param {string} [options.organization]
 * @param {number} [options.heartbeatIntervalMs]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {(message: string) => void} [options.log]
 */
export function startDiscoveryRegistration({
  tunnusUrl,
  clientId,
  clientSecret,
  publicUrl,
  serviceId = "sipsi",
  serviceName = `Sipsi (${DEFAULT_ORGANIZATION})`,
  venue = "parish-wide",
  organization = DEFAULT_ORGANIZATION,
  heartbeatIntervalMs = 60_000,
  fetchImpl = fetch,
  log = () => {},
}) {
  const base = String(tunnusUrl || "").replace(/\/+$/, "");
  const serviceEndpoint = `${base}/api/v1/discovery/services/${encodeURIComponent(serviceId)}`;
  const basicAuth = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
  const payload = buildSipsiDiscoveryPayload({
    publicUrl,
    serviceId,
    serviceName,
    venue,
    clientId,
    organization,
  });

  let timer = null;
  let stopped = false;

  async function register() {
    const res = await fetchImpl(serviceEndpoint, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: basicAuth,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(`discovery register failed (${res.status})`);
    }
    log(`discovery: registered '${serviceId}' at ${base}`);
  }

  async function heartbeat() {
    if (stopped) return;
    try {
      const res = await fetchImpl(`${serviceEndpoint}/heartbeat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: basicAuth,
        },
        body: JSON.stringify({}),
      });
      if (res.status === 404) {
        await register();
      } else if (!res.ok) {
        log(`discovery: heartbeat returned ${res.status}`);
      }
    } catch (err) {
      log(`discovery: heartbeat error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const initialPromise = register().catch((err) => {
    log(`discovery: initial registration failed: ${err instanceof Error ? err.message : String(err)}`);
  });

  if (heartbeatIntervalMs > 0) {
    timer = setInterval(() => {
      void heartbeat();
    }, heartbeatIntervalMs);
    timer.unref?.();
  }

  return {
    ready: initialPromise,
    payload,
    async stop() {
      stopped = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      try {
        await fetchImpl(serviceEndpoint, {
          method: "DELETE",
          headers: { Authorization: basicAuth },
        });
      } catch {
        // Best-effort deregistration on shutdown
      }
    },
  };
}
