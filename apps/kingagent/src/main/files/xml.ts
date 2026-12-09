/**
 * Minimal, bounded XML reader for Office Open XML and OpenDocument parts (Gate 4O).
 *
 * Builds a small element tree (names keep their namespace prefix, e.g. "w:p"). It does not
 * fetch DTDs or expand custom entities (no XXE, no entity bombs): only the five predefined
 * entities and numeric character references are decoded. Iterative, so deep nesting cannot
 * overflow the stack. Malformed input raises XmlError with the offset.
 */

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
}
export type XmlNode = XmlElement | string;

export class XmlError extends Error {
  constructor(
    message: string,
    readonly offset: number,
  ) {
    super(`${message} (at character ${offset})`);
    this.name = "XmlError";
  }
}

export const MAX_XML_CHARS = 64 * 1024 * 1024;

const NAMED: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, ref: string) => {
    if (ref[0] === "#") {
      const cp = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    return NAMED[ref] ?? m;
  });
}

const ATTR = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g;

export function parseXml(text: string): XmlElement {
  if (text.length > MAX_XML_CHARS) throw new XmlError("XML part is too large", 0);
  const root: XmlElement = { name: "#document", attrs: {}, children: [] };
  const stack: XmlElement[] = [root];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const lt = text.indexOf("<", i);
    if (lt < 0) {
      const tail = text.slice(i);
      if (tail.trim()) stack[stack.length - 1]!.children.push(decodeEntities(tail));
      break;
    }
    if (lt > i) {
      const t = text.slice(i, lt);
      if (stack.length > 1) stack[stack.length - 1]!.children.push(decodeEntities(t));
    }
    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4);
      if (end < 0) throw new XmlError("Unterminated comment", lt);
      i = end + 3;
    } else if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt + 9);
      if (end < 0) throw new XmlError("Unterminated CDATA section", lt);
      stack[stack.length - 1]!.children.push(text.slice(lt + 9, end));
      i = end + 3;
    } else if (text.startsWith("<?", lt)) {
      const end = text.indexOf("?>", lt + 2);
      if (end < 0) throw new XmlError("Unterminated processing instruction", lt);
      i = end + 2;
    } else if (text.startsWith("<!", lt)) {
      // DOCTYPE and other declarations are skipped, never interpreted (no DTD, no entities).
      const end = text.indexOf(">", lt + 2);
      if (end < 0) throw new XmlError("Unterminated declaration", lt);
      if (/\[/.test(text.slice(lt, end))) throw new XmlError("Internal DTD subsets are not accepted", lt);
      i = end + 1;
    } else if (text[lt + 1] === "/") {
      const end = text.indexOf(">", lt + 2);
      if (end < 0) throw new XmlError("Unterminated end tag", lt);
      const name = text.slice(lt + 2, end).trim();
      const top = stack.pop();
      if (!top || top === root || top.name !== name) throw new XmlError(`Mismatched end tag </${name}>${top && top !== root ? ` (open: <${top.name}>)` : ""}`, lt);
      i = end + 1;
    } else {
      // Find the end of the tag, skipping ">" inside quoted attribute values.
      let j = lt + 1;
      let quote = "";
      for (; j < n; j++) {
        const c = text[j]!;
        if (quote) {
          if (c === quote) quote = "";
        } else if (c === '"' || c === "'") quote = c;
        else if (c === ">") break;
      }
      if (j >= n) throw new XmlError("Unterminated start tag", lt);
      let body = text.slice(lt + 1, j);
      const selfClosing = body.endsWith("/");
      if (selfClosing) body = body.slice(0, -1);
      const sp = body.search(/\s/);
      const name = (sp < 0 ? body : body.slice(0, sp)).trim();
      if (!name || /[<&]/.test(name)) throw new XmlError("Invalid tag name", lt);
      const attrs: Record<string, string> = {};
      if (sp >= 0) {
        for (const m of body.slice(sp).matchAll(ATTR)) attrs[m[1]!] = decodeEntities(m[3] ?? m[4] ?? "");
      }
      const el: XmlElement = { name, attrs, children: [] };
      stack[stack.length - 1]!.children.push(el);
      if (!selfClosing) stack.push(el);
      i = j + 1;
    }
  }
  if (stack.length > 1) throw new XmlError(`Unclosed element <${stack[stack.length - 1]!.name}>`, n);
  const top = root.children.find((c): c is XmlElement => typeof c !== "string");
  if (!top) throw new XmlError("No root element", 0);
  return top;
}

/* ---------- small query helpers ---------- */

export const isEl = (n: XmlNode): n is XmlElement => typeof n !== "string";

/** Local name without the namespace prefix. */
export const local = (name: string) => name.slice(name.indexOf(":") + 1);

export function childrenNamed(el: XmlElement, name: string): XmlElement[] {
  return el.children.filter((c): c is XmlElement => isEl(c) && c.name === name);
}

export function firstChild(el: XmlElement, name: string): XmlElement | undefined {
  return el.children.find((c): c is XmlElement => isEl(c) && c.name === name);
}

/** All descendants with this name, in document order (iterative). */
export function descendants(el: XmlElement, name: string): XmlElement[] {
  const out: XmlElement[] = [];
  const stack: XmlNode[] = [...el.children].reverse();
  while (stack.length) {
    const n = stack.pop()!;
    if (!isEl(n)) continue;
    if (n.name === name) out.push(n);
    for (let k = n.children.length - 1; k >= 0; k--) stack.push(n.children[k]!);
  }
  return out;
}

/** Concatenated text of an element and its descendants. */
export function textOf(el: XmlElement): string {
  let s = "";
  const stack: XmlNode[] = [el];
  while (stack.length) {
    const n = stack.pop()!;
    if (typeof n === "string") s += n;
    else for (let k = n.children.length - 1; k >= 0; k--) stack.push(n.children[k]!);
  }
  return s;
}
