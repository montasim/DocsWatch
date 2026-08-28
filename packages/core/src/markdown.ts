import GithubSlugger from "github-slugger";
import { toString } from "mdast-util-to-string";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { parseFragment } from "parse5";
import type { Definition, Root } from "mdast";
import type { Node, Parent } from "unist";
import type { EnvReference, Location, MarkdownDocument, MarkdownLink, ScriptReference } from "./types.js";

function location(path: string, node: Node): Location {
  return {
    path,
    line: node.position?.start.line ?? 1,
    column: node.position?.start.column,
  };
}

function walk(node: Node, visit: (node: Node) => void): void {
  visit(node);
  if ("children" in node) {
    for (const child of (node as Parent).children) walk(child, visit);
  }
}

interface HtmlNode {
  tagName?: string;
  attrs?: Array<{ name: string; value: string }>;
  childNodes?: HtmlNode[];
  sourceCodeLocation?: {
    startLine: number;
    startCol: number;
    attrs?: Record<string, { startLine: number; startCol: number }>;
  };
}

function htmlLocation(path: string, markdownNode: Node, htmlNode: HtmlNode, attribute: string): Location {
  const baseLine = markdownNode.position?.start.line ?? 1;
  const baseColumn = markdownNode.position?.start.column ?? 1;
  const position = htmlNode.sourceCodeLocation?.attrs?.[attribute] ?? htmlNode.sourceCodeLocation;
  if (!position) return location(path, markdownNode);
  return {
    path,
    line: baseLine + position.startLine - 1,
    column: position.startLine === 1 ? baseColumn + position.startCol - 1 : position.startCol,
  };
}

function extractHtml(path: string, markdownNode: Node, value: string, headings: Map<string, Location>, links: MarkdownLink[]): void {
  const fragment = parseFragment(value, { sourceCodeLocationInfo: true }) as unknown as HtmlNode;
  const visit = (node: HtmlNode): void => {
    const attributes = new Map(node.attrs?.map((attribute) => [attribute.name.toLowerCase(), attribute.value]) ?? []);
    const id = attributes.get("id");
    if (id) headings.set(id, htmlLocation(path, markdownNode, node, "id"));
    const name = node.tagName === "a" ? attributes.get("name") : undefined;
    if (name) headings.set(name, htmlLocation(path, markdownNode, node, "name"));

    const resourceAttributes: Record<string, string[]> = {
      a: ["href"],
      img: ["src", "srcset"],
      video: ["src", "poster"],
      audio: ["src"],
      source: ["src", "srcset"],
      track: ["src"],
      iframe: ["src"],
      object: ["data"],
    };
    for (const attribute of resourceAttributes[node.tagName ?? ""] ?? []) {
      const raw = attributes.get(attribute);
      if (!raw) continue;
      const urls = attribute === "srcset" ? parseSrcset(raw) : [raw];
      for (const url of urls) links.push({ url, location: htmlLocation(path, markdownNode, node, attribute) });
    }
    for (const child of node.childNodes ?? []) visit(child);
  };
  visit(fragment);
}

function parseSrcset(value: string): string[] {
  if (/^\s*data:/i.test(value)) return [];
  return value
    .split(",")
    .map((candidate) => candidate.trim().split(/\s+/, 1)[0])
    .filter(Boolean);
}

function lineLocation(path: string, node: Node, offset: number, column = 1): Location {
  return { path, line: (node.position?.start.line ?? 1) + offset, column };
}

function shellSegments(line: string): string[] {
  const segments: string[] = [];
  let current = "";
  let quote: "'" | '"' | undefined;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === "\\" && index + 1 < line.length) {
      current += character + line[++index];
      continue;
    }
    if (quote) {
      current += character;
      if (character === quote) quote = undefined;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      current += character;
      continue;
    }
    if (character === ";" || (character === "&" && line[index + 1] === "&") || (character === "|" && line[index + 1] === "|")) {
      if (current.trim()) segments.push(current.trim());
      current = "";
      if (character !== ";") index += 1;
      continue;
    }
    current += character;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

function shellTokens(segment: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | undefined;
  for (let index = 0; index < segment.length; index += 1) {
    const character = segment[index];
    if (character === "\\" && index + 1 < segment.length) {
      current += segment[++index];
      continue;
    }
    if (quote) {
      if (character === quote) quote = undefined;
      else current += character;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    if (/\s/.test(character)) {
      if (current) tokens.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  if (current) tokens.push(current);
  return tokens;
}

const managerBuiltins = new Set([
  "add",
  "audit",
  "config",
  "create",
  "dlx",
  "exec",
  "help",
  "init",
  "install",
  "link",
  "list",
  "outdated",
  "pack",
  "publish",
  "remove",
  "run",
  "search",
  "set",
  "unlink",
  "update",
  "version",
  "why",
]);

function scriptFromTokens(tokens: string[]): { manager: ScriptReference["manager"]; script: string } | undefined {
  while (tokens[0] === "$" || tokens[0] === ">") tokens.shift();
  const manager = tokens.shift() as ScriptReference["manager"] | undefined;
  if (!manager || !(["npm", "pnpm", "yarn", "bun"] as string[]).includes(manager)) return undefined;

  const runIndex = tokens.indexOf("run");
  if (runIndex >= 0) {
    const script = tokens[runIndex + 1];
    return script && !script.startsWith("-") && !/[\$<>{}]/.test(script) ? { manager, script } : undefined;
  }
  const script = tokens[0];
  if (
    !script ||
    script.startsWith("-") ||
    manager === "npm" ||
    managerBuiltins.has(script) ||
    /[\$<>{}]/.test(script) ||
    (manager === "bun" && script === "test")
  ) {
    return undefined;
  }
  return { manager, script };
}

function extractCodeFacts(
  path: string,
  node: Node,
  value: string,
  lang: string | null | undefined,
  envReferences: EnvReference[],
  scriptReferences: ScriptReference[],
): void {
  const normalizedLang = lang?.toLowerCase();
  const isShell = !normalizedLang || ["bash", "sh", "shell", "console", "terminal", "zsh"].includes(normalizedLang);
  const isEnv = isShell || ["env", "dotenv"].includes(normalizedLang ?? "");
  for (const [index, line] of value.split("\n").entries()) {
    if (isEnv) {
      const assignment = line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/);
      if (assignment?.[1]) envReferences.push({ name: assignment[1], location: lineLocation(path, node, index + 1) });
      for (const match of line.matchAll(/\$(?:\{([A-Z][A-Z0-9_]*)\}|([A-Z][A-Z0-9_]*))/g)) {
        const name = match[1] ?? match[2];
        if (name) envReferences.push({ name, location: lineLocation(path, node, index + 1, (match.index ?? 0) + 1) });
      }
    }
    if (isShell) {
      for (const segment of shellSegments(line)) {
        const reference = scriptFromTokens(shellTokens(segment));
        if (reference) scriptReferences.push({ ...reference, location: lineLocation(path, node, index + 1) });
      }
    }
  }
}

export function parseMarkdown(path: string, source: string): MarkdownDocument {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(source) as Root;
  const definitions = new Map<string, Definition>();
  const headings = new Map<string, Location>();
  const links: MarkdownLink[] = [];
  const envReferences: EnvReference[] = [];
  const scriptReferences: ScriptReference[] = [];
  const slugger = new GithubSlugger();

  walk(tree, (node) => {
    if (node.type === "definition") {
      const definition = node as Definition;
      definitions.set(definition.identifier.toLowerCase(), definition);
    }
  });

  walk(tree, (node) => {
    if (node.type === "heading") {
      headings.set(slugger.slug(toString(node as never)), location(path, node));
      return;
    }
    if (node.type === "inlineCode") {
      const value = (node as unknown as { value: string }).value.trim();
      if (/^[A-Z][A-Z0-9_]*$/.test(value)) envReferences.push({ name: value, location: location(path, node) });
      for (const segment of shellSegments(value)) {
        const reference = scriptFromTokens(shellTokens(segment));
        if (reference) scriptReferences.push({ ...reference, location: location(path, node) });
      }
      return;
    }
    if (node.type === "tableCell") {
      const value = toString(node as never).trim();
      if (/^[A-Z][A-Z0-9_]*$/.test(value)) envReferences.push({ name: value, location: location(path, node) });
      return;
    }
    if (node.type === "code") {
      const code = node as unknown as { value: string; lang?: string | null };
      extractCodeFacts(path, node, code.value, code.lang, envReferences, scriptReferences);
      return;
    }
    if (node.type === "html") {
      const value = (node as unknown as { value: string }).value;
      extractHtml(path, node, value, headings, links);
      return;
    }
    if (node.type === "link" || node.type === "image") {
      links.push({ url: (node as unknown as { url: string }).url, location: location(path, node) });
      return;
    }
    if (node.type === "linkReference" || node.type === "imageReference") {
      const identifier = (node as unknown as { identifier: string }).identifier.toLowerCase();
      const definition = definitions.get(identifier);
      if (definition) links.push({ url: definition.url, location: location(path, node) });
    }
  });

  return { path, headings, links, envReferences, scriptReferences };
}
