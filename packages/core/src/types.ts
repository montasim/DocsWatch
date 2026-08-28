export type RuleId = "DW001" | "DW002" | "DW003" | "DW004";
export type Severity = "error" | "warning" | "info";

export interface Location {
  path: string;
  line: number;
  column?: number;
}

export interface Diagnostic {
  ruleId: RuleId | "DW000";
  severity: Severity;
  message: string;
  primary?: Location;
  related?: Array<{ message: string; location: Location }>;
  evidence: Record<string, unknown>;
  fingerprint: string;
}

export interface RuleOutcome {
  ruleId: RuleId;
  status: "passed" | "failed" | "not-applicable" | "errored";
  diagnosticCount: number;
}

export interface ScanResult {
  schemaVersion: 1;
  status: "passed" | "findings" | "errored";
  repository: string;
  rules: RuleOutcome[];
  diagnostics: Diagnostic[];
  summary: { errors: number; warnings: number; info: number };
}

export interface DocsWatchConfig {
  include: string[];
  exclude: string[];
  envExampleFiles: string[];
  packageFiles: string[];
  directoryIndexFiles: string[];
  directoryLinks: "allow" | "require-index";
  requireTypeScript: boolean;
  rules: Record<RuleId, Severity | "off">;
}

export interface MarkdownLink {
  url: string;
  location: Location;
}

export interface EnvReference {
  name: string;
  location: Location;
}

export interface ScriptReference {
  manager: "npm" | "pnpm" | "yarn" | "bun";
  script: string;
  location: Location;
}

export interface MarkdownDocument {
  path: string;
  headings: Map<string, Location>;
  links: MarkdownLink[];
  envReferences: EnvReference[];
  scriptReferences: ScriptReference[];
}
