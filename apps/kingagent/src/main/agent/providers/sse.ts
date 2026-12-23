/** Parse one SSE buffer; returns complete `data:` payloads and the unconsumed remainder. */
export function splitSse(buffer: string): { events: string[]; rest: string } {
  const events: string[] = [];
  const lines = buffer.split(/\r?\n/);
  const rest = lines.pop() ?? "";
  for (const line of lines) {
    if (line.startsWith("data:")) events.push(line.slice(5).trim());
  }
  return { events, rest };
}
