import type { SessionRecord } from "./types";

/** A conversation as Markdown: what was said and which tools ran; no thinking, no tool output. */
export function transcriptMarkdown(record: Pick<SessionRecord, "title" | "createdAt" | "transcript">, names = { user: "User", agent: "KingAgent" }): string {
  const out = [`# ${record.title.replace(/\s+/g, " ")}`, `_${record.createdAt.slice(0, 10)}_`];
  let speaker = "";
  const say = (who: string, text: string) => {
    if (speaker !== who) out.push(`## ${who}`);
    speaker = who;
    out.push(text);
  };
  for (const item of record.transcript) {
    if (item.kind === "user") say(names.user, item.text);
    else if (item.kind === "assistant" && item.text.trim()) say(names.agent, item.text);
    else if (item.kind === "tool") say(names.agent, `> \`${item.name}\` (${item.status})`);
  }
  return out.join("\n\n") + "\n";
}
