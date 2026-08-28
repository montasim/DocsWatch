import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DocsWatchConfig, RuleId, Severity } from "./types.js";

export const defaultConfig: DocsWatchConfig = {
  include: ["**/*.{md,markdown,mdown}"],
  exclude: ["**/node_modules/**", "**/dist/**", "**/.git/**"],
  envExampleFiles: [".env.example"],
  packageFiles: ["package.json"],
  directoryIndexFiles: ["README.md", "index.md"],
  directoryLinks: "allow",
  requireTypeScript: true,
  rules: { DW001: "error", DW002: "error", DW003: "error", DW004: "error" },
};

const severities = new Set<Severity | "off">(["error", "warning", "info", "off"]);
const fields = new Set([
  "include",
  "exclude",
  "envExampleFiles",
  "packageFiles",
  "directoryIndexFiles",
  "directoryLinks",
  "requireTypeScript",
  "rules",
]);

export class ConfigError extends Error {
  readonly location = { path: "docs-watch.config.json", line: 1 };
}

function stringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new ConfigError(`${field} must be an array of strings`);
  }
  return value;
}

export async function loadConfig(root: string): Promise<DocsWatchConfig> {
  const path = join(root, "docs-watch.config.json");
  let source: string;
  try {
    source = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return structuredClone(defaultConfig);
    throw error;
  }

  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(source) as Record<string, unknown>;
  } catch (error) {
    throw new ConfigError(`Invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ConfigError("Configuration root must be an object");
  }
  for (const field of Object.keys(raw)) {
    if (!fields.has(field)) throw new ConfigError(`Unknown configuration field '${field}'`);
  }
  const config = structuredClone(defaultConfig);
  if (raw.include !== undefined) config.include = stringArray(raw.include, "include");
  if (raw.exclude !== undefined) config.exclude = stringArray(raw.exclude, "exclude");
  if (raw.envExampleFiles !== undefined) config.envExampleFiles = stringArray(raw.envExampleFiles, "envExampleFiles");
  if (raw.packageFiles !== undefined) config.packageFiles = stringArray(raw.packageFiles, "packageFiles");
  if (raw.directoryIndexFiles !== undefined) {
    config.directoryIndexFiles = stringArray(raw.directoryIndexFiles, "directoryIndexFiles");
  }
  if (raw.directoryLinks !== undefined) {
    if (raw.directoryLinks !== "allow" && raw.directoryLinks !== "require-index") {
      throw new ConfigError("directoryLinks must be allow or require-index");
    }
    config.directoryLinks = raw.directoryLinks;
  }
  if (raw.requireTypeScript !== undefined) {
    if (typeof raw.requireTypeScript !== "boolean") throw new ConfigError("requireTypeScript must be a boolean");
    config.requireTypeScript = raw.requireTypeScript;
  }
  if (raw.rules !== undefined) {
    if (typeof raw.rules !== "object" || raw.rules === null || Array.isArray(raw.rules)) {
      throw new ConfigError("rules must be an object");
    }
    for (const ruleId of Object.keys(raw.rules as Record<string, unknown>)) {
      if (!(["DW001", "DW002", "DW003", "DW004"] as string[]).includes(ruleId)) {
        throw new ConfigError(`Unknown rule '${ruleId}'`);
      }
    }
    for (const ruleId of ["DW001", "DW002", "DW003", "DW004"] as RuleId[]) {
      const value = (raw.rules as Record<string, unknown>)[ruleId];
      if (value === undefined) continue;
      if (typeof value !== "string" || !severities.has(value as Severity | "off")) {
        throw new ConfigError(`${ruleId} must be error, warning, info, or off`);
      }
      config.rules[ruleId] = value as Severity | "off";
    }
  }
  return config;
}
