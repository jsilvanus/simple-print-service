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
    "/api/v1/health": {
      get: {
        summary: "Health check",
        responses: { 200: { description: "Service is up" } },
      },
    },
    "/api/v1/leaflets": {
      get: {
        summary: "List leaflets",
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
  },
  components: {
    parameters: {
      LeafletId: { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
    },
    responses: {
      Error: { description: "Error", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
    },
    schemas: {
      Leaflet: {
        type: "object",
        required: ["id", "title", "description", "hasPdf", "sizeBytes", "createdAt", "updatedAt"],
        properties: {
          id: { type: "string", format: "uuid" },
          title: { type: "string", maxLength: 200 },
          description: { type: "string", maxLength: 2000 },
          hasPdf: { type: "boolean" },
          sizeBytes: { type: ["integer", "null"] },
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
        },
      },
      LeafletPatch: {
        type: "object",
        properties: {
          title: { type: "string", minLength: 1, maxLength: 200 },
          description: { type: "string", maxLength: 2000 },
        },
      },
      Error: {
        type: "object",
        required: ["error"],
        properties: { error: { type: "string" } },
      },
    },
  },
};
