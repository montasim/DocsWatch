import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { ConfigError, scanRepository, type Diagnostic, type ScanResult } from "@docswatch/core";

type Format = "pretty" | "json";

interface Arguments {
  root: string;
  format: Format;
}

function usage(): string {
  return "Usage: docs-watch check [path] [--format pretty|json]";
}

function parseArguments(argv: string[]): Arguments {
  const args = [...argv];
  if (args.shift() !== "check") throw new Error(usage());
  let root = ".";
  let format: Format = "pretty";

  while (args.length > 0) {
    const value = args.shift()!;
    if (value === "--format") {
      const next = args.shift();
      if (next !== "pretty" && next !== "json") throw new Error("--format must be pretty or json");
      format = next;
    } else if (value.startsWith("-")) {
      throw new Error(`Unknown option: ${value}`);
    } else if (root === ".") {
      root = value;
    } else {
      throw new Error(`Unexpected argument: ${value}`);
    }
  }
  return { root: resolve(root), format };
}

function errorResult(root: string, error: unknown): ScanResult {
  const message = error instanceof Error ? error.message : String(error);
  const evidence = { error: message, requestedRepository: root };
  const item: Diagnostic = {
    ruleId: "DW000",
    severity: "error",
    message: `DocsWatch could not complete a trustworthy scan: ${message}`,
    evidence,
    fingerprint: createHash("sha256").update(JSON.stringify(["DW000", root, message])).digest("hex").slice(0, 20),
  };
  if (error instanceof ConfigError) item.primary = error.location;
  return {
    schemaVersion: 1,
    status: "errored",
    repository: root,
    rules: [],
    diagnostics: [item],
    summary: { errors: 1, warnings: 0, info: 0 },
  };
}

function renderPretty(result: ScanResult): string {
  const lines = [`DocsWatch: ${result.status.toUpperCase()}`];
  for (const item of result.diagnostics) {
    const source = item.primary
      ? ` ${item.primary.path}:${item.primary.line}${item.primary.column ? `:${item.primary.column}` : ""}`
      : "";
    lines.push(`${item.severity.toUpperCase()} ${item.ruleId}${source} ${item.message}`);
  }
  lines.push(
    `${result.summary.errors} error(s), ${result.summary.warnings} warning(s), ${result.summary.info} info finding(s)`,
  );
  return lines.join("\n");
}

let parsed: Arguments;
try {
  parsed = parseArguments(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
  process.exit();
}

let result: ScanResult;
try {
  result = await scanRepository(parsed.root);
} catch (error) {
  result = errorResult(parsed.root, error);
}

console.log(parsed.format === "json" ? JSON.stringify(result, null, 2) : renderPretty(result));
process.exitCode = result.status === "errored" ? 2 : result.summary.errors > 0 ? 1 : 0;
