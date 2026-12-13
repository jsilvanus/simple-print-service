/**
 * OpenAPI 3.1 description of the SiPSi API served at /api/v1/openapi.json.
 * Keep it in step with src/routes/*.js; test/openapi.test.js checks the paths.
 */
export const openapiDocument = {
  openapi: "3.1.0",
  info: {
    title: "SiPSi API",
    version: "0.1.0",
    description: "SiPSi (Simple Print Service): leaflet library and print API.",
  },
  paths: {
    "/api/v1/admin/devices": {
      get: {
        summary: "List print agent devices (admin)",
        responses: {
          200: { description: "Devices", content: { "application/json": { schema: { type: "object", properties: { items: { type: "array", items: { $ref: "#/components/schemas/Device" } } } } } } },
          403: { $ref: "#/components/responses/Error" },
        },
      },
      post: {
        summary: "Create a device token (admin); the token is returned once",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["name"], properties: { name: { type: "string", minLength: 1, maxLength: 64 } } } } } },
        responses: {
          201: { description: "Created", content: { "application/json": { schema: { $ref: "#/components/schemas/DeviceCreated" } } } },
          400: { $ref: "#/components/responses/Error" },
          403: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/admin/devices/{id}/revoke": {
      post: {
        summary: "Revoke a device token (admin); the device can no longer connect",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: {
          200: { description: "Revoked", content: { "application/json": { schema: { $ref: "#/components/schemas/Device" } } } },
          403: { $ref: "#/components/responses/Error" },
          404: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/admin/leaflets": {
      get: {
        summary: "List all leaflets, inactive ones included (admin). Hidden voucher uploads only with includeVoucherUploads=true",
        parameters: [{ name: "includeVoucherUploads", in: "query", required: false, schema: { type: "string", enum: ["true", "false"] } }],
        responses: {
          200: { description: "Leaflets in display order", content: { "application/json": { schema: { $ref: "#/components/schemas/LeafletList" } } } },
          403: { $ref: "#/components/responses/Error" },
        },
      },
      post: {
        summary: "Create a leaflet (admin); it goes last in the display order; upload the PDF separately",
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/LeafletInput" } } } },
        responses: {
          201: { description: "Created", content: { "application/json": { schema: { $ref: "#/components/schemas/Leaflet" } } } },
          400: { $ref: "#/components/responses/Error" },
          403: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/admin/leaflets/order": {
      put: {
        summary: "Set the display order (admin): ids get positions 1..n; leaflets not listed follow in their current order",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["ids"],
                properties: { ids: { type: "array", items: { type: "string", format: "uuid" }, uniqueItems: true } },
              },
            },
          },
        },
        responses: {
          200: { description: "All leaflets in the new order", content: { "application/json": { schema: { $ref: "#/components/schemas/LeafletList" } } } },
          400: { $ref: "#/components/responses/Error" },
          403: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/admin/leaflets/{id}": {
      parameters: [{ $ref: "#/components/parameters/LeafletId" }],
      patch: {
        summary: "Change a leaflet's metadata, including isActive (admin)",
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/LeafletPatch" } } } },
        responses: {
          200: { description: "Updated", content: { "application/json": { schema: { $ref: "#/components/schemas/Leaflet" } } } },
          400: { $ref: "#/components/responses/Error" },
          403: { $ref: "#/components/responses/Error" },
          404: { $ref: "#/components/responses/Error" },
        },
      },
      delete: {
        summary: "Delete a leaflet and its files (admin); refused with 409 when print jobs refer to it",
        responses: {
          204: { description: "Deleted" },
          403: { $ref: "#/components/responses/Error" },
          404: { $ref: "#/components/responses/Error" },
          409: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/admin/leaflets/{id}/pdf": {
      parameters: [{ $ref: "#/components/parameters/LeafletId" }],
      put: {
        summary: "Upload or replace the leaflet PDF (admin; multipart field 'file')",
        requestBody: {
          required: true,
          content: { "multipart/form-data": { schema: { type: "object", properties: { file: { type: "string", format: "binary" } }, required: ["file"] } } },
        },
        responses: {
          200: { description: "Stored", content: { "application/json": { schema: { $ref: "#/components/schemas/Leaflet" } } } },
          400: { $ref: "#/components/responses/Error" },
          403: { $ref: "#/components/responses/Error" },
          404: { $ref: "#/components/responses/Error" },
          413: { $ref: "#/components/responses/Error" },
          415: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/admin/jobs": {
      get: {
        summary: "Print job log, all scopes, newest first (admin)",
        parameters: [
          { name: "status", in: "query", schema: { type: "string", enum: ["QUEUED", "PRINTING", "DONE", "FAILED", "CANCELLED"] } },
          { name: "leafletId", in: "query", schema: { type: "string", format: "uuid" } },
          { name: "scope", in: "query", schema: { type: "string" }, description: "Exact scope, e.g. phone:... or device:..." },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 200, default: 50 } },
          { name: "before", in: "query", schema: { type: "string" }, description: "Cursor: nextBefore of the previous page; returns older jobs" },
        ],
        responses: {
          200: { description: "Jobs", content: { "application/json": { schema: { $ref: "#/components/schemas/AdminJobList" } } } },
          400: { $ref: "#/components/responses/Error" },
          403: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/admin/jobs/{id}/cancel": {
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
      post: {
        summary: "Cancel a job that is still QUEUED and has not been sent to a printer (admin)",
        responses: {
          200: { description: "Cancelled", content: { "application/json": { schema: { $ref: "#/components/schemas/AdminJob" } } } },
          403: { $ref: "#/components/responses/Error" },
          404: { $ref: "#/components/responses/Error" },
          409: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/admin/supplies": {
      get: {
        summary: "Printer state and supplies per device, revoked devices excluded (admin)",
        responses: {
          200: { description: "Devices", content: { "application/json": { schema: { $ref: "#/components/schemas/SupplyList" } } } },
          403: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/vouchers/redeem": {
      post: {
        summary: "Redeem a voucher code and PIN for a short-lived token (public; 404 when the voucher feature is off)",
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/VoucherRedeemInput" } } } },
        responses: {
          200: { description: "Token", content: { "application/json": { schema: { $ref: "#/components/schemas/VoucherRedeemed" } } } },
          400: { $ref: "#/components/responses/Error" },
          401: { $ref: "#/components/responses/Error" },
          404: { $ref: "#/components/responses/Error" },
          429: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/vouchers/config": {
      get: {
        summary: "Which voucher features are on: redeem (codes) and upload (PDF from a voucher). Public",
        responses: {
          200: { description: "Switches", content: { "application/json": { schema: { $ref: "#/components/schemas/VoucherConfig" } } } },
        },
      },
    },
    "/api/v1/vouchers/print": {
      post: {
        summary: "Upload a PDF and queue it to print, paid from the voucher's sheets (404 unless SIPSI_PHONE_PDF_UPLOAD=on)",
        description:
          "Needs a phone session or device token, and a valid X-Voucher-Token. The PDF is stored as a hidden leaflet (kept 24 h after its job is finished). Sheets are pages times copies, one-sided. The filename is not stored. Limits: SIPSI_MAX_VOUCHER_PDF_BYTES (default 10 MB, and never above SIPSI_MAX_PDF_BYTES) and SIPSI_MAX_VOUCHER_PDF_PAGES (default 20).",
        parameters: [
          { name: "X-Voucher-Token", in: "header", required: true, schema: { type: "string" } },
          { name: "copies", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 10, default: 1 } },
          { name: "color", in: "query", required: false, schema: { type: "boolean", default: true } },
        ],
        requestBody: {
          required: true,
          content: { "multipart/form-data": { schema: { type: "object", properties: { file: { type: "string", format: "binary" } }, required: ["file"] } } },
        },
        responses: {
          201: { description: "Queued", content: { "application/json": { schema: { $ref: "#/components/schemas/Job" } } } },
          400: { $ref: "#/components/responses/Error" },
          401: { $ref: "#/components/responses/Error" },
          403: { $ref: "#/components/responses/Error" },
          404: { $ref: "#/components/responses/Error" },
          413: { $ref: "#/components/responses/Error" },
          429: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/admin/vouchers": {
      get: {
        summary: "List vouchers with used, left and state; never the PIN (admin)",
        responses: {
          200: { description: "Vouchers", content: { "application/json": { schema: { $ref: "#/components/schemas/VoucherList" } } } },
          403: { $ref: "#/components/responses/Error" },
        },
      },
      post: {
        summary: "Issue a voucher (admin); the code and PIN are returned once",
        requestBody: { required: false, content: { "application/json": { schema: { $ref: "#/components/schemas/VoucherInput" } } } },
        responses: {
          201: { description: "Issued", content: { "application/json": { schema: { $ref: "#/components/schemas/VoucherIssued" } } } },
          400: { $ref: "#/components/responses/Error" },
          403: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/admin/vouchers/{id}/revoke": {
      post: {
        summary: "Revoke a voucher (admin); its token and code stop working",
        parameters: [{ $ref: "#/components/parameters/VoucherId" }],
        responses: {
          200: { description: "Revoked", content: { "application/json": { schema: { $ref: "#/components/schemas/Voucher" } } } },
          403: { $ref: "#/components/responses/Error" },
          404: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/admin/vouchers/audit": {
      get: {
        summary: "Voucher audit log, newest first; filter with voucherId (admin)",
        parameters: [{ name: "voucherId", in: "query", schema: { type: "string", format: "uuid" } }],
        responses: {
          200: { description: "Entries", content: { "application/json": { schema: { $ref: "#/components/schemas/VoucherAuditList" } } } },
          403: { $ref: "#/components/responses/Error" },
          404: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/admin/sticker": {
      get: {
        summary: "The sticker token and the full sticker URL (admin)",
        responses: {
          200: { description: "Sticker", content: { "application/json": { schema: { $ref: "#/components/schemas/Sticker" } } } },
          403: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/admin/sticker/rotate": {
      post: {
        summary: "Replace the sticker token (admin); the old sticker URL answers 404 and phone sessions end",
        responses: {
          200: { description: "New sticker", content: { "application/json": { schema: { $ref: "#/components/schemas/Sticker" } } } },
          403: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/admin/limits": {
      get: {
        summary: "Hourly sheet limits (admin)",
        responses: {
          200: { description: "Limits", content: { "application/json": { schema: { $ref: "#/components/schemas/Limits" } } } },
          403: { $ref: "#/components/responses/Error" },
        },
      },
      put: {
        summary: "Change one or more hourly sheet limits (admin); the new values apply to the next check",
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/LimitsInput" } } } },
        responses: {
          200: { description: "Limits after the change", content: { "application/json": { schema: { $ref: "#/components/schemas/Limits" } } } },
          400: { $ref: "#/components/responses/Error" },
          403: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/admin/generators": {
      get: {
        summary: "List the generators (admin): enabled, config (token masked), the leaflet they feed, last run and last error",
        responses: {
          200: { description: "Generators", content: { "application/json": { schema: { $ref: "#/components/schemas/GeneratorList" } } } },
          403: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/admin/generators/{id}": {
      put: {
        summary: "Change a generator (admin): enabled and/or config. A config that does not check is refused and nothing is saved",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", enum: ["church-year", "event-list"] } }],
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/GeneratorInput" } } } },
        responses: {
          200: { description: "Generator after the change", content: { "application/json": { schema: { $ref: "#/components/schemas/Generator" } } } },
          400: { $ref: "#/components/responses/Error" },
          403: { $ref: "#/components/responses/Error" },
          404: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/admin/generators/{id}/run": {
      post: {
        summary: "Run a generator now (admin): builds the sheet and refreshes its leaflet. A failed run is reported in lastError",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", enum: ["church-year", "event-list"] } }],
        responses: {
          200: { description: "Generator after the run", content: { "application/json": { schema: { $ref: "#/components/schemas/Generator" } } } },
          403: { $ref: "#/components/responses/Error" },
          404: { $ref: "#/components/responses/Error" },
          409: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/phone/leaflets/{id}/download-link": {
      get: {
        summary: "Short-lived signed link to a leaflet PDF (phone session or device token; needs SIPSI_LINK_SECRET)",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: {
          200: { description: "Link", content: { "application/json": { schema: { $ref: "#/components/schemas/DownloadLink" } } } },
          401: { $ref: "#/components/responses/Error" },
          404: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/health": {
      get: {
        summary: "Health check",
        responses: { 200: { description: "Service is up" } },
      },
    },
    "/api/v1/leaflets": {
      get: {
        summary: "List leaflets",
        parameters: [
          { name: "includeInactive", in: "query", schema: { type: "boolean" } },
          { name: "q", in: "query", schema: { type: "string" } },
          { name: "tag", in: "query", schema: { type: "string" } },
        ],
        responses: { 200: { description: "Leaflet list", content: { "application/json": { schema: { $ref: "#/components/schemas/LeafletList" } } } } },
      },
      post: {
        summary: "Create a leaflet (metadata only; upload the PDF separately)",
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/LeafletInput" } } } },
        responses: {
          201: { description: "Created", content: { "application/json": { schema: { $ref: "#/components/schemas/Leaflet" } } } },
          400: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/leaflets/tags": {
      get: {
        summary: "List distinct leaflet tags",
        parameters: [
          { name: "includeInactive", in: "query", schema: { type: "boolean" } },
          { name: "q", in: "query", schema: { type: "string" } },
        ],
        responses: {
          200: {
            description: "Tag list",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["items"],
                  properties: { items: { type: "array", items: { type: "string" } } },
                },
              },
            },
          },
        },
      },
    },
    "/api/v1/leaflets/{id}": {
      parameters: [{ $ref: "#/components/parameters/LeafletId" }],
      get: {
        summary: "Get a leaflet",
        responses: {
          200: { description: "Leaflet", content: { "application/json": { schema: { $ref: "#/components/schemas/Leaflet" } } } },
          404: { $ref: "#/components/responses/Error" },
        },
      },
      patch: {
        summary: "Change title or description",
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/LeafletPatch" } } } },
        responses: {
          200: { description: "Updated", content: { "application/json": { schema: { $ref: "#/components/schemas/Leaflet" } } } },
          400: { $ref: "#/components/responses/Error" },
          404: { $ref: "#/components/responses/Error" },
        },
      },
      delete: {
        summary: "Delete a leaflet and its PDF",
        responses: {
          204: { description: "Deleted" },
          404: { $ref: "#/components/responses/Error" },
          409: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/leaflets/{id}/thumbnail": {
      parameters: [{ $ref: "#/components/parameters/LeafletId" }],
      get: {
        summary: "Download page 1 PNG thumbnail",
        responses: {
          200: { description: "PNG thumbnail", content: { "image/png": { schema: { type: "string", format: "binary" } } } },
          404: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/leaflets/{id}/pages/{page}/image": {
      parameters: [
        { $ref: "#/components/parameters/LeafletId" },
        { name: "page", in: "path", required: true, schema: { type: "integer", minimum: 1 } },
      ],
      get: {
        summary: "Render a 1-based PDF page as PNG",
        responses: {
          200: { description: "PNG page image", content: { "image/png": { schema: { type: "string", format: "binary" } } } },
          404: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/leaflets/{id}/pdf": {
      parameters: [{ $ref: "#/components/parameters/LeafletId" }],
      get: {
        summary: "Download the leaflet PDF",
        responses: {
          200: { description: "PDF", content: { "application/pdf": {} } },
          404: { $ref: "#/components/responses/Error" },
        },
      },
      put: {
        summary: "Upload or replace the leaflet PDF (multipart field 'file')",
        requestBody: {
          required: true,
          content: { "multipart/form-data": { schema: { type: "object", properties: { file: { type: "string", format: "binary" } }, required: ["file"] } } },
        },
        responses: {
          200: { description: "Stored", content: { "application/json": { schema: { $ref: "#/components/schemas/Leaflet" } } } },
          400: { $ref: "#/components/responses/Error" },
          404: { $ref: "#/components/responses/Error" },
          413: { $ref: "#/components/responses/Error" },
          415: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/jobs": {
      get: {
        summary: "List my print jobs (the caller's scope; newest first, up to 100)",
        responses: {
          200: { description: "Job list", content: { "application/json": { schema: { $ref: "#/components/schemas/JobList" } } } },
          401: { $ref: "#/components/responses/Error" },
        },
      },
      post: {
        summary: "Queue a print job within the caller's sheet quota, or paid from a voucher when X-Voucher-Token is sent. Service callers (Bearer service token) need print:submit and send Idempotency-Key",
        parameters: [
          { name: "X-Voucher-Token", in: "header", required: false, description: "Token from POST /api/v1/vouchers/redeem. The job then counts against the voucher's sheets, not the phone or device hourly limit; the global hourly cap still applies. Ignored for service callers.", schema: { type: "string" } },
          { name: "Idempotency-Key", in: "header", required: false, description: "Required for service callers (Bearer service token). 1 to 128 visible ASCII characters. A repeat within 24 hours answers 200 with the original job, queues nothing and charges no sheets. Use one key per print request, and send the same key when retrying.", schema: { type: "string", minLength: 1, maxLength: 128 } },
        ],
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/JobInput" } } } },
        responses: {
          201: { description: "Queued", content: { "application/json": { schema: { $ref: "#/components/schemas/Job" } } } },
          200: { description: "Idempotent replay: the original job (service callers only)", content: { "application/json": { schema: { $ref: "#/components/schemas/Job" } } } },
          400: { $ref: "#/components/responses/Error" },
          401: { $ref: "#/components/responses/Error" },
          403: { description: "Scope missing (error \"scope\"), or leaflet not allowed for services (error \"leaflet not allowed for services\")", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
          429: { description: "Quota or queue refused; Retry-After in seconds, details with limit and used", headers: { "Retry-After": { schema: { type: "integer" } } }, content: { "application/json": { schema: { $ref: "#/components/schemas/QuotaError" } } } },
          503: { description: "Service printing is switched off (SIPSI_SERVICE_PRINTING=off)", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        },
      },
    },
    "/api/v1/service/leaflets": {
      get: {
        summary: "Leaflets service clients may print (serviceAllowed, active, with a PDF). Service callers need print:read",
        responses: {
          200: { description: "Leaflets", content: { "application/json": { schema: { type: "object", required: ["items"], properties: { items: { type: "array", items: { type: "object", required: ["id", "title", "sides", "pageCount"], properties: { id: { type: "string" }, title: { type: "string" }, sides: { type: "string" }, pageCount: { type: ["integer", "null"] } } } } } } } } },
          401: { $ref: "#/components/responses/Error" },
          403: { $ref: "#/components/responses/Error" },
          503: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/admin/services": {
      get: {
        summary: "Service clients that have printed (last job, sheets per hour and day, refusals), their limits, and the kill switch state (admin)",
        responses: {
          200: { description: "Services", content: { "application/json": { schema: { $ref: "#/components/schemas/ServiceList" } } } },
          403: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/admin/services/{clientId}/limits": {
      put: {
        summary: "Per-client limits for one service client (admin); a field not sent keeps its override, null removes it",
        parameters: [{ name: "clientId", in: "path", required: true, schema: { type: "string" } }],
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/ServiceLimitsInput" } } } },
        responses: {
          200: { description: "Limits after the change", content: { "application/json": { schema: { type: "object", properties: { clientId: { type: "string" }, perHour: { type: "integer" }, perDay: { type: "integer" }, overridden: { type: "boolean" } } } } } },
          400: { $ref: "#/components/responses/Error" },
          403: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/admin/audit": {
      get: {
        summary: "Audit log, newest first (admin only). Rows are kept SIPSI_AUDIT_RETENTION_DAYS days (default 90)",
        parameters: [
          { name: "actorType", in: "query", required: false, schema: { type: "string", enum: ["service", "phone", "device", "unknown"] } },
          { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 200, default: 50 } },
          { name: "before", in: "query", required: false, description: "nextBefore of the previous page", schema: { type: "string" } },
        ],
        responses: {
          200: { description: "Audit rows", content: { "application/json": { schema: { $ref: "#/components/schemas/AuditList" } } } },
          400: { $ref: "#/components/responses/Error" },
          403: { $ref: "#/components/responses/Error" },
        },
      },
    },
    "/api/v1/jobs/{id}": {
      get: {
        summary: "Get one of my print jobs (other scopes get 404)",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: {
          200: { description: "Job", content: { "application/json": { schema: { $ref: "#/components/schemas/Job" } } } },
          401: { $ref: "#/components/responses/Error" },
          404: { $ref: "#/components/responses/Error" },
        },
      },
    },
  },
  components: {
    parameters: {
      LeafletId: { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
      VoucherId: { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
    },
    responses: {
      Error: { description: "Error", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
    },
    schemas: {
      Sticker: {
        type: "object",
        required: ["token", "url"],
        properties: {
          token: { type: "string", description: "Secret part of the sticker URL" },
          url: { type: "string", description: "Full sticker URL (PUBLIC_URL/p/token), or /p/token when no public URL is set" },
        },
      },
      Limits: {
        type: "object",
        required: ["phonePerHour", "devicePerHour", "globalPerHour", "servicePerHour", "servicePerDay", "serviceTotalPerHour"],
        properties: {
          phonePerHour: { type: "integer", minimum: 0, maximum: 10000, default: 10 },
          devicePerHour: { type: "integer", minimum: 0, maximum: 10000, default: 20 },
          globalPerHour: { type: "integer", minimum: 0, maximum: 10000, default: 60 },
          servicePerHour: { type: "integer", minimum: 0, maximum: 10000, default: 30, description: "Sheets per hour for each service client (overridable per client)" },
          servicePerDay: { type: "integer", minimum: 0, maximum: 10000, default: 100, description: "Sheets per 24 hours for each service client (overridable per client)" },
          serviceTotalPerHour: { type: "integer", minimum: 0, maximum: 10000, default: 40, description: "Sheets per hour for all service clients together; the rest of the global cap stays for phones and devices" },
        },
      },
      LimitsInput: {
        type: "object",
        minProperties: 1,
        additionalProperties: false,
        properties: {
          phonePerHour: { type: "integer", minimum: 0, maximum: 10000 },
          devicePerHour: { type: "integer", minimum: 0, maximum: 10000 },
          globalPerHour: { type: "integer", minimum: 0, maximum: 10000 },
          servicePerHour: { type: "integer", minimum: 0, maximum: 10000 },
          servicePerDay: { type: "integer", minimum: 0, maximum: 10000 },
          serviceTotalPerHour: { type: "integer", minimum: 0, maximum: 10000 },
        },
      },
      ServiceClient: {
        type: "object",
        required: ["clientId", "lastJobAt", "sheetsLastHour", "sheetsLastDay", "refusalsLastDay", "rejectedTokensLastDay", "perHour", "perDay", "overridden"],
        properties: {
          clientId: { type: "string", description: "Tunnus client id of the service (no secret)" },
          lastJobAt: { type: ["string", "null"] },
          sheetsLastHour: { type: "integer" },
          sheetsLastDay: { type: "integer", description: "Last 24 hours" },
          refusalsLastDay: { type: "integer", description: "Quota, queue and scope refusals in the last 24 hours" },
          rejectedTokensLastDay: { type: "integer" },
          perHour: { type: "integer", description: "Effective hourly limit (override or default)" },
          perDay: { type: "integer", description: "Effective daily limit (override or default)" },
          overridden: { type: "boolean" },
        },
      },
      ServiceList: {
        type: "object",
        required: ["printing", "tokensEnabled", "limits", "items"],
        properties: {
          printing: { type: "string", enum: ["on", "off"], description: "SIPSI_SERVICE_PRINTING; off answers 503 to service callers. Change it in the environment, not here" },
          tokensEnabled: { type: "boolean", description: "False when SIPSI_SERVICE_RESOURCE is not set: service tokens are refused" },
          limits: { $ref: "#/components/schemas/Limits" },
          items: { type: "array", items: { $ref: "#/components/schemas/ServiceClient" } },
        },
      },
      ServiceLimitsInput: {
        type: "object",
        additionalProperties: false,
        minProperties: 1,
        properties: {
          perHour: { type: ["integer", "null"], minimum: 0, maximum: 10000, description: "null removes this override; a field not sent keeps its override" },
          perDay: { type: ["integer", "null"], minimum: 0, maximum: 10000, description: "null removes this override; a field not sent keeps its override" },
        },
      },
      AuditEntry: {
        type: "object",
        required: ["id", "at", "actorType", "action"],
        properties: {
          id: { type: "integer" },
          at: { type: "string" },
          actorType: { type: "string", enum: ["service", "phone", "device", "unknown"] },
          actorId: { type: ["string", "null"], description: "Client id for services, device id for devices; never a person" },
          action: { type: "string", enum: ["job.create", "job.refused.quota", "job.refused.scope", "token.rejected"] },
          jobId: { type: ["string", "null"] },
          leafletId: { type: ["string", "null"] },
          sheets: { type: ["integer", "null"] },
          reason: { type: ["string", "null"], description: "For refusals: quota reason (service, service-day, service-total, global, queue) or the missing grant; for token.rejected: why" },
          jti: { type: ["string", "null"], description: "Token id, when the token had one" },
        },
      },
      AuditList: {
        type: "object",
        required: ["items", "nextBefore"],
        properties: {
          items: { type: "array", items: { $ref: "#/components/schemas/AuditEntry" } },
          nextBefore: { type: ["string", "null"], description: "Pass as before= for the next (older) page" },
        },
      },
      QuotaError: {
        type: "object",
        required: ["error"],
        properties: {
          error: { type: "string" },
          details: {
            type: "object",
            required: ["limit", "used"],
            properties: {
              limit: { type: "integer" },
              used: { type: "integer" },
              reason: { type: "string", enum: ["scope", "service", "service-day", "service-total", "global", "queue"] },
            },
          },
        },
      },
      DownloadLink: {
        type: "object",
        required: ["url", "expiresAt"],
        properties: {
          url: { type: "string", description: "Path of the signed PDF download (valid for five minutes)" },
          expiresAt: { type: "string", format: "date-time" },
        },
      },
      Generator: {
        type: "object",
        required: ["id", "label", "enabled", "config", "sourceConfigured", "leafletId", "lastRunAt", "lastError"],
        properties: {
          id: { type: "string", enum: ["church-year", "event-list"] },
          label: { type: "string" },
          enabled: { type: "boolean" },
          config: { type: "object", description: "The normalised config. For event-list the token is the mask, never the value" },
          sourceConfigured: { type: "boolean", description: "The source URL is set (church-year: SIPSI_ANNO_URL; event-list: config.url)" },
          leafletId: { type: ["string", "null"], format: "uuid" },
          lastRunAt: { type: ["string", "null"] },
          lastError: { type: ["string", "null"] },
        },
      },
      GeneratorList: {
        type: "object",
        required: ["items"],
        properties: { items: { type: "array", items: { $ref: "#/components/schemas/Generator" } } },
      },
      GeneratorInput: {
        type: "object",
        additionalProperties: false,
        properties: {
          enabled: { type: "boolean" },
          config: { type: "object", description: "church-year: weekday, date, format, mapping. event-list: url, token, query, mapping, format, moreUrl" },
        },
      },
      Leaflet: {
        type: "object",
        required: ["id", "title", "description", "hasPdf", "sizeBytes", "sides", "enableOn", "disableOn", "isActive", "tags", "position", "createdAt", "updatedAt"],
        properties: {
          id: { type: "string", format: "uuid" },
          title: { type: "string", maxLength: 200 },
          description: { type: "string", maxLength: 2000 },
          hasPdf: { type: "boolean" },
          sizeBytes: { type: ["integer", "null"] },
          position: { type: "integer", minimum: 0, description: "Display order: lower comes first; ties by creation time" },
          sides: { type: "string", enum: ["one-sided", "two-sided-long-edge", "two-sided-short-edge"], default: "one-sided" },
          enableOn: { type: ["string", "null"], description: "ISO date or datetime when the leaflet becomes active" },
          disableOn: { type: ["string", "null"], description: "ISO date or datetime when the leaflet expires" },
          isActive: { type: "boolean" },
          tags: { type: "array", items: { type: "string", maxLength: 50 } },
          generatedKind: { type: ["string", "null"], enum: ["church-year", "event-list", null], description: "Set on leaflets a generator feeds; a refresh replaces their PDF in place" },
          serviceAllowed: { type: "boolean", description: "Service clients (Tunnus service tokens) may print this leaflet. Off by default" },
          generatedAt: { type: ["string", "null"] },
          createdAt: { type: "string" },
          updatedAt: { type: "string" },
        },
      },
      LeafletList: {
        type: "object",
        required: ["items"],
        properties: { items: { type: "array", items: { $ref: "#/components/schemas/Leaflet" } } },
      },
      LeafletInput: {
        type: "object",
        required: ["title"],
        properties: {
          title: { type: "string", minLength: 1, maxLength: 200 },
          description: { type: "string", maxLength: 2000 },
          sides: { type: "string", enum: ["one-sided", "two-sided-long-edge", "two-sided-short-edge"], default: "one-sided" },
          isActive: { type: "boolean" },
          enableOn: { type: ["string", "null"] },
          disableOn: { type: ["string", "null"] },
          designId: { type: ["string", "null"], pattern: "^[A-Za-z0-9_-]{3,64}$" },
          tags: { type: "array", items: { type: "string", maxLength: 50 }, maxItems: 20 },
          serviceAllowed: { type: "boolean" },
        },
      },
      LeafletPatch: {
        type: "object",
        properties: {
          title: { type: "string", minLength: 1, maxLength: 200 },
          description: { type: "string", maxLength: 2000 },
          sides: { type: "string", enum: ["one-sided", "two-sided-long-edge", "two-sided-short-edge"] },
          enableOn: { type: ["string", "null"] },
          disableOn: { type: ["string", "null"] },
          designId: { type: ["string", "null"], pattern: "^[A-Za-z0-9_-]{3,64}$" },
          tags: { type: ["array", "null"], items: { type: "string", maxLength: 50 }, maxItems: 20 },
          serviceAllowed: { type: "boolean", description: "Allow service clients to print this leaflet (admin toggle)" },
        },
      },
      Job: {
        type: "object",
        required: ["id", "leafletId", "copies", "color", "sheets", "status", "error", "createdAt", "updatedAt"],
        properties: {
          id: { type: "string", format: "uuid" },
          leafletId: { type: "string", format: "uuid" },
          copies: { type: "integer", minimum: 1, maximum: 10 },
          color: { type: "boolean" },
          sheets: { type: "integer" },
          status: { type: "string", enum: ["QUEUED", "PRINTING", "DONE", "FAILED", "CANCELLED"] },
          error: { type: ["string", "null"] },
          createdAt: { type: "string" },
          updatedAt: { type: "string" },
        },
      },
      JobList: {
        type: "object",
        required: ["items"],
        properties: { items: { type: "array", items: { $ref: "#/components/schemas/Job" } } },
      },
      JobInput: {
        type: "object",
        required: ["leafletId"],
        properties: {
          leafletId: { type: "string", format: "uuid" },
          copies: { type: "integer", minimum: 1, maximum: 10, default: 1 },
          color: { type: "boolean", default: true },
        },
      },
      AdminJob: {
        allOf: [{ $ref: "#/components/schemas/Job" }],
        required: ["leafletTitle", "scope", "actor"],
        properties: {
          leafletTitle: { type: ["string", "null"] },
          scope: { type: "string", description: "Who prints: phone:..., device:... or service:<client_id>" },
          actor: { type: ["string", "null"], description: "Who the job is attributed to: phone, device:<id> or service:<client_id>. Null for jobs made before the audit log" },
        },
      },
      AdminJobList: {
        type: "object",
        required: ["items", "nextBefore"],
        properties: {
          items: { type: "array", items: { $ref: "#/components/schemas/AdminJob" } },
          nextBefore: { type: ["string", "null"], description: "Pass as before= for the next (older) page; null when this is the last page" },
        },
      },
      SupplyMarker: {
        type: "object",
        required: ["name", "level", "color", "type"],
        properties: {
          name: { type: "string" },
          level: { type: ["integer", "null"], minimum: 0, maximum: 100, description: "Percent left; null when the printer does not know" },
          color: { type: ["string", "null"] },
          type: { type: ["string", "null"] },
        },
      },
      SupplyDevice: {
        type: "object",
        required: ["id", "name", "lastSeenAt", "online", "printer", "markers", "suppliesAt", "low"],
        properties: {
          id: { type: "string", format: "uuid" },
          name: { type: "string" },
          lastSeenAt: { type: ["string", "null"] },
          online: { type: "boolean", description: "True while the device holds an open agent connection" },
          printer: {
            type: ["object", "null"],
            properties: {
              state: { type: "string" },
              acceptingJobs: { type: "boolean" },
              stateReasons: { type: "array", items: { type: "string" } },
            },
          },
          markers: { type: "array", items: { $ref: "#/components/schemas/SupplyMarker" } },
          suppliesAt: { type: ["string", "null"], description: "When the agent last reported; older than 15 minutes is stale" },
          low: { type: "array", items: { type: "string" }, description: "Names of markers at or below 15 percent" },
        },
      },
      SupplyList: {
        type: "object",
        required: ["items"],
        properties: { items: { type: "array", items: { $ref: "#/components/schemas/SupplyDevice" } } },
      },
      Device: {
        type: "object",
        required: ["id", "name", "createdAt"],
        properties: {
          id: { type: "string", format: "uuid" },
          name: { type: "string", maxLength: 64 },
          createdAt: { type: "string" },
          revokedAt: { type: ["string", "null"] },
          lastSeenAt: { type: ["string", "null"] },
          supplies: { type: ["object", "null"], description: "Latest report from the agent: printer state and markers" },
        },
      },
      DeviceCreated: {
        type: "object",
        required: ["device", "token"],
        properties: {
          device: { $ref: "#/components/schemas/Device" },
          token: { type: "string", description: "Shown once. Only its hash is stored." },
        },
      },
      Voucher: {
        type: "object",
        required: ["id", "code", "sheetsTotal", "sheetsUsed", "sheetsLeft", "expiresAt", "createdAt", "state"],
        properties: {
          id: { type: "string", format: "uuid" },
          code: { type: "string", description: "Eight characters from an alphabet without 0, 1, I, L and O" },
          purpose: { type: ["string", "null"], maxLength: 200, description: "Free text; no personal data" },
          sheetsTotal: { type: "integer" },
          sheetsUsed: { type: "integer" },
          sheetsLeft: { type: "integer" },
          expiresAt: { type: "string" },
          revokedAt: { type: ["string", "null"] },
          createdAt: { type: "string" },
          state: { type: "string", enum: ["active", "used", "expired", "revoked"] },
        },
      },
      VoucherList: {
        type: "object",
        required: ["items"],
        properties: { items: { type: "array", items: { $ref: "#/components/schemas/Voucher" } } },
      },
      VoucherInput: {
        type: "object",
        properties: {
          sheets: { type: "integer", minimum: 1, maximum: 500, default: 50 },
          expiresInDays: { type: "integer", minimum: 1, maximum: 365, default: 30 },
          purpose: { type: ["string", "null"], maxLength: 200 },
        },
      },
      VoucherIssued: {
        type: "object",
        required: ["voucher", "code", "pin"],
        properties: {
          voucher: { $ref: "#/components/schemas/Voucher" },
          code: { type: "string", description: "Shown once" },
          pin: { type: "string", pattern: "^[0-9]{6}$", description: "Shown once; only its scrypt hash is stored" },
        },
      },
      VoucherRedeemInput: {
        type: "object",
        required: ["code", "pin"],
        properties: { code: { type: "string" }, pin: { type: "string" } },
      },
      VoucherRedeemed: {
        type: "object",
        required: ["token", "expiresAt", "sheetsLeft"],
        properties: {
          token: { type: "string", description: "Send as X-Voucher-Token. Valid for 15 minutes." },
          expiresAt: { type: "string" },
          sheetsLeft: { type: "integer" },
        },
      },
      VoucherConfig: {
        type: "object",
        required: ["redeem", "upload"],
        properties: {
          redeem: { type: "boolean", description: "Codes can be redeemed (SIPSI_VOUCHER_SECRET is set)" },
          upload: { type: "boolean", description: "Vouchers can upload a PDF (also SIPSI_PHONE_PDF_UPLOAD=on)" },
        },
      },
      VoucherAuditEntry: {
        type: "object",
        required: ["id", "at", "event"],
        properties: {
          id: { type: "integer" },
          at: { type: "string" },
          voucherId: { type: ["string", "null"] },
          event: { type: "string", enum: ["issue", "redeem", "use", "revoke", "reject"] },
          deviceScope: { type: ["string", "null"] },
          sheets: { type: ["integer", "null"] },
          jobId: { type: ["string", "null"] },
          reason: { type: ["string", "null"], description: "For reject: locked, unknown-code, wrong-pin, revoked, expired or used-up" },
        },
      },
      VoucherAuditList: {
        type: "object",
        required: ["items"],
        properties: { items: { type: "array", items: { $ref: "#/components/schemas/VoucherAuditEntry" } } },
      },
      Error: {
        type: "object",
        required: ["error"],
        properties: { error: { type: "string" } },
      },
    },
  },
};
