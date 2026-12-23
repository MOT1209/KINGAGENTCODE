/** HTML to readable text, keeping headings, lists and code blocks. No page code is run. */
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", copy: "©", laquo: "«", raquo: "»" };

export const decodeEntities = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, name: string) => {
    if (name[0] !== "#") return NAMED[name.toLowerCase()] ?? m;
    const code = name[1]?.toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });

const stripTags = (s: string) => {
  let out = s;
  for (let before = ""; before !== out; ) {
    before = out;
    out = out.replace(/<[^<>]*>/g, "");
  }
  return out;
};

export function htmlToText(html: string): { title: string; text: string } {
  const title = decodeEntities(stripTags(/<title\b[^>]*>([\s\S]*?)<\/title\b[^>]*>/i.exec(html)?.[1] ?? "")).trim();
  const code: string[] = [];
  let body = html.replace(/<!--[\s\S]*?-->/g, " ");
  for (const tag of ["script", "style", "noscript", "svg", "head", "nav", "footer", "iframe", "template"]) {
    body = body.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?</${tag}\\b[^>]*>`, "gi"), " ");
  }
  body = body
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre\b[^>]*>/gi, (_m, inner: string) => `\n\u0000${code.push(stripTags(inner.replace(/<br\s*\/?>/gi, "\n"))) - 1}\u0000\n`)
    .replace(/\s+/g, " ")
    .replace(/<h([1-6])\b[^>]*>/gi, (_m, n: string) => `\n\n${"#".repeat(Number(n))} `)
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(td|th)\b[^>]*>/gi, " | ")
    .replace(/<\/?(p|div|section|article|table|ul|ol|blockquote)\b[^>]*>/gi, "\n\n")
    .replace(/<(br|tr|\/h[1-6])\b[^>]*>/gi, "\n");
  const text = stripTags(body)
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{2,}(?=- )/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\u0000(\d+)\u0000/g, (_m, i: string) => "```\n" + code[Number(i)]!.replace(/^\n+|\n+$/g, "") + "\n```");
  return { title, text: decodeEntities(text).trim() };
}
