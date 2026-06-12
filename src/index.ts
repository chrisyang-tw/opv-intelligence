#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ErrorCode,
} from "@modelcontextprotocol/sdk/types.js";
import { createRequire } from "module";
import { fileURLToPath } from "url";
import path from "path";

// Load .env from the same directory as this file
const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dotenv = require("dotenv");
dotenv.config({ path: path.join(__dirname, "../.env") });

const BASE_URL = "https://capi.opview.com.tw/tools-proxy";

interface ClaudeTool {
  name: string;
  description: string;
  input_schema: {
    type: string;
    properties: Record<string, unknown>;
    required?: string[];
  };
}

function getToken(): string {
  const token = process.env.token || process.env.OPVIEW_TOKEN;
  if (!token) {
    throw new Error(
      "OpView token not found. Set 'token' in .env or OPVIEW_TOKEN env var."
    );
  }
  return token;
}

async function fetchClaudeTools(): Promise<ClaudeTool[]> {
  const res = await fetch(`${BASE_URL}/api/v1/tools/specs/claude`, {
    headers: {
      Authorization: `Bearer ${getToken()}`,
      Accept: "application/json",
    },
  });
  if (!res.ok) {
    throw new Error(
      `Failed to fetch tools spec: ${res.status} ${res.statusText}`
    );
  }
  return res.json() as Promise<ClaudeTool[]>;
}

async function fetchToolPathMappings(): Promise<Record<string, string>> {
  const res = await fetch(`${BASE_URL}/api/v1/tools/tool-path-mappings`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(
      `Failed to fetch mappings: ${res.status} ${res.statusText}`
    );
  }
  return res.json() as Promise<Record<string, string>>;
}

async function callTool(
  toolPath: string,
  args: Record<string, unknown>
): Promise<unknown> {
  const res = await fetch(
    `${BASE_URL}/api/v1/tools/proxy?toolPath=${encodeURIComponent(toolPath)}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${getToken()}`,
        "Content-Type": "application/json; charset=UTF-8",
        Accept: "application/json",
      },
      body: JSON.stringify(args),
    }
  );
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Tool call failed (${res.status}): ${body}`);
  }
  return res.json();
}

async function main() {
  let tools: ClaudeTool[] | null = null;
  let toolPathMappings: Record<string, string> | null = null;

  async function ensureLoaded() {
    if (!tools || !toolPathMappings) {
      [tools, toolPathMappings] = await Promise.all([
        fetchClaudeTools(),
        fetchToolPathMappings(),
      ]);
    }
  }

  const server = new Server(
    { name: "opview-intelligence", version: "1.0.0" },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    await ensureLoaded();
    return {
      tools: tools!.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.input_schema,
      })),
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    await ensureLoaded();
    const toolName = request.params.name;
    const toolPath = toolPathMappings![toolName];

    if (!toolPath) {
      throw new McpError(
        ErrorCode.MethodNotFound,
        `Unknown tool: ${toolName}`
      );
    }

    const args = (request.params.arguments ?? {}) as Record<string, unknown>;

    try {
      const result = await callTool(toolPath, args);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new McpError(ErrorCode.InternalError, message);
    }
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
