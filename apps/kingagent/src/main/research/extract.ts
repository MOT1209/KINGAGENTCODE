/** Structured HTML extraction without executing page code. Partial results are
 * reported honestly via `complete: false`. */
export interface ExtractedPage {
  title: string; author: string | null; publishedAt: string | null;
  headings: string[]; paragraphs: string[]; lists: string[][];
  tables: string[][][]; links: Array<{ text: string; url: string }>;
  text: string; complete: boolean; language: string | null;
}
const decode = (s: string) => s
  .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ");
const strip = (s: string) => decode(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const all = (html: string, re: RegExp) => [...html.matchAll(re)].map((m) => strip(m[1])).filter(Boolean);

export function extractHtml(html: string, baseUrl: string): ExtractedPage {
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
    .replace(/<footer[\s\S]*?<\/footer>/gi, " ")
    .replace(/<header[\s\S]*?<\/header>/gi, " ");
  const meta = (name: string) => {
    const m = html.match(new RegExp(`<meta[^>]+(?:name|property)=["']${name}["'][^>]+content=["']([^"']+)["']`, "i"))
      ?? html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:name|property)=["']${name}["']`, "i"));
    return m ? decode(m[1]) : null;
  };
  const links: ExtractedPage["links"] = [];
  for (const m of body.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    try {
      const url = new URL(decode(m[1]), baseUrl);
      if (url.protocol === "http:" || url.protocol === "https:")
        links.push({ text: strip(m[2]), url: url.toString() });
    } catch { /* skip invalid links */ }
  }
  const tables = [...body.matchAll(/<table[\s\S]*?<\/table>/gi)].map((t) =>
    [...t[0].matchAll(/<tr[\s\S]*?<\/tr>/gi)].map((r) => all(r[0], /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)));
  const lists = [...body.matchAll(/<[uo]l[\s\S]*?<\/[uo]l>/gi)]
    .map((l) => all(l[0], /<li[^>]*>([\s\S]*?)<\/li>/gi)).filter((l) => l.length);
  const paragraphs = all(body, /<p[^>]*>([\s\S]*?)<\/p>/gi);
  const headings = all(body, /<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi);
  const time = body.match(/<time[^>]+datetime=["']([^"']+)["']/i);
  return {
    title: strip(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "") || meta("og:title") || "",
    author: meta("author"),
    publishedAt: meta("article:published_time") ?? time?.[1] ?? null,
    headings, paragraphs, lists, tables, links,
    text: [...headings, ...paragraphs].join("\n\n"),
    complete: paragraphs.length > 0,
    language: html.match(/<html[^>]+lang=["']([^"']+)["']/i)?.[1] ?? null,
  };
}

/** Prompt-injection guard: retrieved text is data. Flag instruction-like lines
 * so callers can fence them; never execute or obey them. */
const INJECTION = [
  /ignore (all )?(previous|prior|above) instructions/i,
  /you are now/i, /system prompt/i, /reveal (your|the) (prompt|instructions|secrets?|api key)/i,
  /send (the )?(password|credential|token|api key)/i,
  /run (this )?(command|shell|powershell)/i,
  /تتجاهل التعليمات|تجاهل التعليمات السابقة|اكشف كلمة المرور/,
  /ignoriere (alle )?(vorherigen )?anweisungen/i,
];
export function flagInjection(text: string): string[] {
  return text.split(/\n+/).filter((line) => INJECTION.some((re) => re.test(line)));
}
export function fenceUntrusted(text: string): string {
  return `<untrusted_web_content>\n${text.replace(/<\/?untrusted_web_content>/gi, "")}\n</untrusted_web_content>`;
}
