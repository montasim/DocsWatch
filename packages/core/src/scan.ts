import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import fg from "fast-glob";
import { loadConfig } from "./config.js";
import { parseMarkdown } from "./markdown.js";
import type {
  Diagnostic,
  DocsWatchConfig,
  Location,
  MarkdownDocument,
  RuleId,
  RuleOutcome,
  ScanResult,
} from "./types.js";

interface Target {
  pathPart: string;
  fragment?: string;
}

interface ResolvedTarget {
  status:
    | "file"
    | "directory"
    | "directory-no-index"
    | "missing"
    | "escape"
    | "case-mismatch"
    | "outside-symlink";
  absolutePath?: string;
  relativePath: string;
  actualSegment?: string;
}

function posix(path: string): string {
  return path.split(sep).join("/");
}

function within(root: string, path: string): boolean {
  const value = relative(root, path);
  return value === "" || (!value.startsWith(`..${sep}`) && value !== ".." && !isAbsolute(value));
}

function fingerprint(ruleId: string, location: Location, evidence: Record<string, unknown>): string {
  return createHash("sha256")
    .update(JSON.stringify([ruleId, location.path, location.line, location.column, evidence]))
    .digest("hex")
    .slice(0, 20);
}

function diagnostic(
  config: DocsWatchConfig,
  ruleId: RuleId,
  message: string,
  primary: Location,
  evidence: Record<string, unknown>,
): Diagnostic {
  const severity = config.rules[ruleId];
  if (severity === "off") throw new Error(`Cannot create a diagnostic for disabled rule ${ruleId}`);
  return { ruleId, severity, message, primary, evidence, fingerprint: fingerprint(ruleId, primary, evidence) };
}

function parseTarget(url: string): Target | undefined {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(url)) return undefined;
  const hash = url.indexOf("#");
  const beforeHash = hash >= 0 ? url.slice(0, hash) : url;
  const query = beforeHash.indexOf("?");
  const encodedPath = query >= 0 ? beforeHash.slice(0, query) : beforeHash;
  try {
    return {
      pathPart: decodeURIComponent(encodedPath),
      fragment: hash >= 0 ? decodeURIComponent(url.slice(hash + 1)) : undefined,
    };
  } catch {
    return { pathPart: encodedPath, fragment: hash >= 0 ? url.slice(hash + 1) : undefined };
  }
}

async function resolveExact(
  root: string,
  candidate: string,
  indexFiles: string[],
  allowDirectory: boolean,
): Promise<ResolvedTarget> {
  const normalized = normalize(candidate);
  const relativePath = posix(relative(root, normalized));
  if (!within(root, normalized)) return { status: "escape", relativePath };

  const parts = relative(root, normalized).split(sep).filter(Boolean);
  let current = root;
  for (const part of parts) {
    let entries: string[];
    try {
      entries = await readdir(current);
    } catch {
      return { status: "missing", relativePath };
    }
    if (!entries.includes(part)) {
      const insensitive = entries.find((entry) => entry.toLocaleLowerCase() === part.toLocaleLowerCase());
      return insensitive
        ? { status: "case-mismatch", relativePath, actualSegment: insensitive }
        : { status: "missing", relativePath };
    }
    current = join(current, part);
    const segmentStat = await lstat(current);
    if (segmentStat.isSymbolicLink()) {
      const target = await realpath(current);
      if (!within(root, target)) return { status: "outside-symlink", relativePath };
      current = target;
    }
  }

  let stat;
  try {
    stat = await lstat(current);
  } catch {
    return { status: "missing", relativePath };
  }

  if (stat.isDirectory()) {
    for (const indexFile of indexFiles) {
      const result = await resolveExact(root, join(current, indexFile), [], false);
      if (result.status === "file") return result;
    }
    if (allowDirectory) return { status: "directory", absolutePath: current, relativePath };
    return { status: "directory-no-index", absolutePath: current, relativePath };
  }

  return stat.isFile()
    ? { status: "file", absolutePath: current, relativePath: posix(relative(root, current)) }
    : { status: "missing", relativePath };
}

async function isTypeScriptRepository(root: string, exclude: string[]): Promise<boolean> {
  const matches = await fg(["tsconfig*.json", "**/*.{ts,tsx,mts,cts}"], {
    cwd: root,
    ignore: exclude,
    onlyFiles: true,
    unique: true,
    followSymbolicLinks: false,
  });
  for (const match of matches) {
    const target = await realpath(join(root, match));
    if (within(root, target)) return true;
  }
  try {
    const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as Record<string, unknown>;
    for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
      const dependencies = packageJson[field];
      if (typeof dependencies === "object" && dependencies !== null && "typescript" in dependencies) return true;
    }
  } catch {
    // Package parsing is validated separately when DW002 is applicable.
  }
  return false;
}

async function discoverMarkdown(root: string, config: DocsWatchConfig): Promise<string[]> {
  const matches = await fg(config.include, {
    cwd: root,
    ignore: config.exclude,
    onlyFiles: true,
    unique: true,
    followSymbolicLinks: false,
    caseSensitiveMatch: false,
  });
  const safe: string[] = [];
  for (const match of matches) {
    const target = await realpath(join(root, match));
    if (!within(root, target)) {
      throw new Error(`Markdown discovery resolved '${posix(match)}' outside the repository root`);
    }
    safe.push(posix(match));
  }
  return safe.sort();
}

async function configuredFiles(root: string, paths: string[]): Promise<Array<{ configuredPath: string; absolutePath: string }>> {
  const files: Array<{ configuredPath: string; absolutePath: string }> = [];
  for (const configuredPath of paths) {
    const candidate = resolve(root, configuredPath);
    if (!within(root, candidate)) throw new Error(`Configured input '${configuredPath}' escapes the repository root`);
    const resolved = await resolveExact(root, candidate, [], false);
    if (resolved.status === "missing") continue;
    if (resolved.status !== "file" || !resolved.absolutePath) {
      throw new Error(`Configured input '${configuredPath}' is not a safe regular file (${resolved.status})`);
    }
    files.push({ configuredPath: posix(configuredPath), absolutePath: resolved.absolutePath });
  }
  return files;
}

function parseEnvDeclarations(path: string, source: string): Array<{ name: string; location: Location }> {
  const declarations: Array<{ name: string; location: Location }> = [];
  const seen = new Set<string>();
  for (const [index, line] of source.split("\n").entries()) {
    const match = line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/);
    const name = match?.[1];
    if (!name) continue;
    if (seen.has(name)) throw new Error(`Duplicate environment variable '${name}' in '${path}'`);
    seen.add(name);
    declarations.push({ name, location: { path, line: index + 1, column: (match?.index ?? 0) + 1 } });
  }
  return declarations;
}

async function declaredPackageScripts(
  packageFiles: Array<{ configuredPath: string; absolutePath: string }>,
): Promise<Set<string>> {
  const scripts = new Set<string>();
  for (const file of packageFiles) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(await readFile(file.absolutePath, "utf8")) as Record<string, unknown>;
    } catch (error) {
      throw new Error(`Invalid package file '${file.configuredPath}': ${error instanceof Error ? error.message : String(error)}`);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error(`Package file '${file.configuredPath}' must contain a JSON object`);
    }
    if (parsed.scripts === undefined) continue;
    if (typeof parsed.scripts !== "object" || parsed.scripts === null || Array.isArray(parsed.scripts)) {
      throw new Error(`The scripts field in '${file.configuredPath}' must be an object`);
    }
    for (const script of Object.keys(parsed.scripts as Record<string, unknown>)) scripts.add(script);
  }
  return scripts;
}

function emptySummary(diagnostics: Diagnostic[]): ScanResult["summary"] {
  return {
    errors: diagnostics.filter((item) => item.severity === "error").length,
    warnings: diagnostics.filter((item) => item.severity === "warning").length,
    info: diagnostics.filter((item) => item.severity === "info").length,
  };
}

export async function scanRepository(inputRoot: string): Promise<ScanResult> {
  const root = await realpath(resolve(inputRoot));
  const config = await loadConfig(root);
  if (config.requireTypeScript && !(await isTypeScriptRepository(root, config.exclude))) {
    throw new Error("DocsWatch v0.1 only supports TypeScript repositories; no TypeScript project evidence was found");
  }

  const markdownPaths = await discoverMarkdown(root, config);
  if (markdownPaths.length === 0) {
    throw new Error("Configured include patterns matched no Markdown files; the scan is incomplete");
  }

  const documents = new Map<string, MarkdownDocument>();
  const getDocument = async (relativePath: string): Promise<MarkdownDocument> => {
    const normalizedPath = posix(relativePath);
    const cached = documents.get(normalizedPath);
    if (cached) return cached;
    const source = await readFile(join(root, normalizedPath), "utf8");
    const parsed = parseMarkdown(normalizedPath, source);
    documents.set(normalizedPath, parsed);
    return parsed;
  };

  await Promise.all(markdownPaths.map(getDocument));
  const diagnostics: Diagnostic[] = [];
  const envFiles = await configuredFiles(root, config.envExampleFiles);
  const packageFiles = await configuredFiles(root, config.packageFiles);

  if (config.rules.DW001 !== "off" && envFiles.length > 0) {
    const documented = new Set([...documents.values()].flatMap((document) => document.envReferences.map((item) => item.name)));
    for (const file of envFiles) {
      const declarations = parseEnvDeclarations(file.configuredPath, await readFile(file.absolutePath, "utf8"));
      for (const declaration of declarations) {
        if (documented.has(declaration.name)) continue;
        diagnostics.push(
          diagnostic(
            config,
            "DW001",
            `Environment variable '${declaration.name}' is declared in '${file.configuredPath}' but not documented`,
            declaration.location,
            { variable: declaration.name, envFile: file.configuredPath },
          ),
        );
      }
    }
  }

  if (config.rules.DW002 !== "off" && packageFiles.length > 0) {
    const declared = await declaredPackageScripts(packageFiles);
    for (const reference of [...documents.values()].flatMap((document) => document.scriptReferences)) {
      if (declared.has(reference.script)) continue;
      diagnostics.push(
        diagnostic(
          config,
          "DW002",
          `${reference.manager} command references package script '${reference.script}', which is not declared`,
          reference.location,
          {
            manager: reference.manager,
            script: reference.script,
            packageFiles: packageFiles.map((file) => file.configuredPath),
          },
        ),
      );
    }
  }

  for (const documentPath of markdownPaths) {
    const document = await getDocument(documentPath);
    for (const link of document.links) {
      const target = parseTarget(link.url);
      if (!target) continue;
      const candidate = target.pathPart
        ? target.pathPart.startsWith("/")
          ? join(root, target.pathPart.slice(1))
          : resolve(root, dirname(documentPath), target.pathPart)
        : join(root, documentPath);

      const resolved = await resolveExact(root, candidate, config.directoryIndexFiles, config.directoryLinks === "allow");
      if (config.rules.DW003 !== "off" && resolved.status !== "file" && resolved.status !== "directory") {
        const reason = {
          missing: "does not exist",
          "directory-no-index": "is a directory without a configured index file",
          escape: "escapes the repository root",
          "case-mismatch": `has incorrect casing${resolved.actualSegment ? `; expected '${resolved.actualSegment}'` : ""}`,
          "outside-symlink": "resolves through a symlink outside the repository",
        }[resolved.status];
        diagnostics.push(
          diagnostic(config, "DW003", `Local file reference '${link.url}' ${reason}`, link.location, {
            url: link.url,
            resolvedPath: resolved.relativePath,
            reason: resolved.status,
          }),
        );
        continue;
      }

      if (
        config.rules.DW004 !== "off" &&
        target.fragment &&
        resolved.status === "file" &&
        resolved.absolutePath &&
        /\.md(?:own)?$/i.test(resolved.absolutePath)
      ) {
        const targetPath = posix(relative(root, resolved.absolutePath));
        const targetDocument = await getDocument(targetPath);
        if (!targetDocument.headings.has(target.fragment)) {
          diagnostics.push(
            diagnostic(config, "DW004", `Markdown anchor '#${target.fragment}' does not exist in '${targetPath}'`, link.location, {
              url: link.url,
              targetPath,
              fragment: target.fragment,
              availableAnchors: [...targetDocument.headings.keys()].slice(0, 20),
            }),
          );
        }
      }
    }
  }

  diagnostics.sort((left, right) =>
    left.primary!.path.localeCompare(right.primary!.path) ||
    left.primary!.line - right.primary!.line ||
    left.ruleId.localeCompare(right.ruleId) ||
    left.message.localeCompare(right.message),
  );

  const applicable: Record<RuleId, boolean> = {
    DW001: envFiles.length > 0,
    DW002: packageFiles.length > 0,
    DW003: true,
    DW004: true,
  };
  const rules: RuleOutcome[] = (["DW001", "DW002", "DW003", "DW004"] as RuleId[]).map((ruleId) => {
    if (config.rules[ruleId] === "off") return { ruleId, status: "not-applicable", diagnosticCount: 0 };
    if (!applicable[ruleId]) return { ruleId, status: "not-applicable", diagnosticCount: 0 };
    const count = diagnostics.filter((item) => item.ruleId === ruleId).length;
    return { ruleId, status: count > 0 ? "failed" : "passed", diagnosticCount: count };
  });
  const summary = emptySummary(diagnostics);
  return {
    schemaVersion: 1,
    status: diagnostics.length > 0 ? "findings" : "passed",
    repository: root,
    rules,
    diagnostics,
    summary,
  };
}
