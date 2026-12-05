// A scripted Agent Client Protocol agent for tests: newline-delimited JSON-RPC on stdio.
import readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin });
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
const pending = new Map();
let nextId = 1000;
let prompts = 0;
const request = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    send({ id, method, params });
  });
const update = (sessionId, u) => send({ method: "session/update", params: { sessionId, update: u } });

// Noise that a real agent might print; the client must skip it.
process.stdout.write("fake agent starting\n");

rl.on("line", async (line) => {
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method) {
    pending.get(msg.id)?.(msg.result);
    pending.delete(msg.id);
    return;
  }
  const { id, method, params } = msg;
  if (method === "initialize") {
    send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false }, authMethods: [] } });
  } else if (method === "session/new") {
    send({ id, result: { sessionId: "sess-1" } });
  } else if (method === "session/prompt") {
    prompts++;
    const sid = params.sessionId;
    const text = params.prompt[0].text;
    update(sid, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } });
    update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `prompt#${prompts} hasSystem=${text.includes("You are KingAgent")} ` } });
    update(sid, { sessionUpdate: "tool_call", toolCallId: "t1", title: "Edit greet.js", kind: "edit", status: "pending", rawInput: { path: "greet.js" } });
    const res = await request("session/request_permission", {
      sessionId: sid,
      toolCall: {
        toolCallId: "t1",
        title: "Edit greet.js",
        kind: "edit",
        content: [{ type: "diff", path: "greet.js", oldText: "Hello", newText: "Hello from ACP" }],
      },
      options: [
        { optionId: "yes", name: "Allow", kind: "allow_once" },
        { optionId: "always", name: "Always", kind: "allow_always" },
        { optionId: "no", name: "Reject", kind: "reject_once" },
      ],
    });
    const chosen = res?.outcome?.optionId ?? res?.outcome?.outcome;
    update(sid, {
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      status: chosen === "yes" ? "completed" : "failed",
      content: [{ type: "content", content: { type: "text", text: `permission:${chosen}` } }],
    });
    update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `permission:${chosen}` } });
    send({ id, result: { stopReason: "end_turn" } });
  } else if (method === "session/cancel") {
    /* notification */
  } else if (id !== undefined) {
    send({ id, error: { code: -32601, message: "unknown" } });
  }
});
