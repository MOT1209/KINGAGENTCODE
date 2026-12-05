// A real stdio MCP server (official SDK) for KingAgent's MCP lifecycle tests.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

if (process.env.FAKE_MCP_FAIL_START === "1") {
  process.stderr.write("fake server refusing to start\n");
  process.exit(3);
}

const server = new Server({ name: "fake-mcp", version: "1.0.0" }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    { name: "echo", description: "Echo text back", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
    { name: "fail", description: "Return a tool error", inputSchema: { type: "object", properties: {} } },
    { name: "crash", description: "Exit the server process", inputSchema: { type: "object", properties: {} } },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params;
  if (name === "echo") return { content: [{ type: "text", text: `echo:${args?.text}` }] };
  if (name === "fail") return { content: [{ type: "text", text: "something went wrong" }], isError: true };
  if (name === "crash") {
    setTimeout(() => process.exit(1), 10);
    return { content: [{ type: "text", text: "bye" }] };
  }
  throw new Error(`unknown tool ${name}`);
});

process.stderr.write("fake server ready\n");
await server.connect(new StdioServerTransport());
