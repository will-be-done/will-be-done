import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { noopBackendAnalytics, type BackendAnalytics } from "../analytics";
import { authenticateRequest } from "../services/authentication";
import { createMcpServer } from "./server";

interface McpRoutesOptions {
  analytics?: BackendAnalytics;
}

function toWebRequest(request: FastifyRequest) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      headers.append(name, item);
    }
  }
  return new Request(`${request.protocol}://${request.host}${request.url}`, {
    method: request.method,
    headers,
  });
}

function calledTool(body: unknown) {
  if (typeof body !== "object" || body === null) return undefined;
  const { method, params } = body as { method?: unknown; params?: unknown };
  if (method !== "tools/call" || typeof params !== "object" || !params) {
    return undefined;
  }
  const name = (params as { name?: unknown }).name;
  return typeof name === "string" ? name : undefined;
}

// Stateless Streamable HTTP: every POST builds a server for its user, so no
// session state lives in the process and any instance can answer.
export const mcpRoutes: FastifyPluginAsync<McpRoutesOptions> = async (
  server,
  { analytics = noopBackendAnalytics },
) => {
  server.post("/mcp", async (request, reply) => {
    const user = await authenticateRequest(request);
    if (!user) {
      return reply
        .code(401)
        .header("WWW-Authenticate", "Bearer")
        .send({
          jsonrpc: "2.0",
          error: { code: -32001, message: "A valid bearer token is required" },
          id: null,
        });
    }

    const mcp = createMcpServer(user.id);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await mcp.connect(transport);
    try {
      const response = await transport.handleRequest(toWebRequest(request), {
        parsedBody: request.body,
      });
      const body = await response.text();

      const tool = calledTool(request.body);
      if (tool) {
        analytics.capture({
          name: "public_api_used",
          distinctId: user.id,
          properties: {
            method: "MCP",
            operation: `mcp:${tool}`,
            status_class: `${Math.floor(response.status / 100)}xx`,
          },
        });
      }

      reply.code(response.status);
      for (const [name, value] of response.headers) reply.header(name, value);
      return reply.send(body);
    } finally {
      await mcp.close();
    }
  });

  const methodNotAllowed = async (
    _request: FastifyRequest,
    reply: FastifyReply,
  ) =>
    reply
      .code(405)
      .header("Allow", "POST")
      .send({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Method not allowed" },
        id: null,
      });
  server.get("/mcp", methodNotAllowed);
  server.delete("/mcp", methodNotAllowed);
};
