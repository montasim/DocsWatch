# DocsWatch skill implementation plan

## 1. Goal

Build a Codex skill that finds verifiable documentation drift in TypeScript repositories. The skill should collect facts from source-controlled files, compare those facts using deterministic rules, and return evidence-backed diagnostics. An LLM may explain a diagnostic, but it must not decide whether the underlying inconsistency exists.

The first release covers:

- `.env.example` variables versus variables documented in Markdown
- `package.json` scripts versus commands shown in Markdown code blocks
- Markdown file references and internal links
- one consolidated Markdown report suitable for a pull-request comment

The same checking engine should later power a free GitHub Action. The skill is the local/agent interface, not a separate implementation of the rules.

## 2. Product boundary

### In scope for v0.1

- Repositories whose application code is TypeScript
- Markdown documentation in the repository
- Deterministic repository-wide checks
- Optional comparison against a Git base revision to prioritize changed files
- Human-readable and JSON output
- Non-zero exit status when configured error-level findings exist

### Out of scope for v0.1

- Rewriting documentation automatically
- Judging whether prose is “good enough”
- Inferring undocumented semantics from arbitrary code
- Runtime endpoint discovery
- JavaScript, Python, or polyglot source analysis
- Posting directly to GitHub from the skill
- Hosted storage, accounts, billing, and organization policies

The GitHub Action can post or update the PR comment. Keeping credentials and external mutations outside the skill makes local use safe and keeps the core engine portable.

## 3. User-facing behavior

Recommended skill name: `docs-watch`.

The skill should be model-invoked for requests such as:

- “Check this repository for documentation drift.”
- “Verify that the README still matches the env file and package scripts.”
- “Audit Markdown links before I open a PR.”

It should not activate for general copy editing, README creation, or requests to rewrite documentation.

Proposed frontmatter description:

> Detect verifiable documentation drift in TypeScript repositories by checking documented environment variables, package scripts, Markdown file references, and internal links. Use for evidence-backed documentation consistency audits; not for prose quality review or documentation rewriting.

The execution flow is:

1. Locate the repository root and DocsWatch configuration.
2. Confirm it is a TypeScript repository using an explicit configuration override, `tsconfig*.json`, or TypeScript source/package evidence.
3. Run the deterministic checker.
4. Read its JSON result.
5. Present one consolidated report, preserving rule IDs, evidence, and locations.
6. Offer fixes only when the user asks for them.

Completion criterion: every enabled rule either ran successfully or produced an explicit “not applicable” or “configuration error” result. A partial scan must not be presented as a clean repository.

## 4. Architecture

Use a small monorepo so every distribution channel shares the same contracts:

```text
DocsWatch/
├── package.json
├── tsconfig.json
├── docs-watch.config.json       # optional dogfood configuration
├── packages/
│   ├── core/                    # facts, rules, diagnostics, configuration
│   ├── cli/                     # filesystem adapter and terminal/JSON output
│   └── github-action/           # later: PR annotations and one comment
├── skills/
│   └── docs-watch/
│       ├── SKILL.md
│       ├── agents/openai.yaml
│       ├── scripts/
│       │   └── docs-watch.mjs    # generated standalone CLI bundle
│       └── references/
│           ├── configuration.md
│           └── findings.md
├── fixtures/                    # small repositories with known drift
└── .github/workflows/
```

Do not put drift logic in `SKILL.md`. The skill should invoke the CLI and interpret its stable result schema. The CLI should be thin; rules and parsers belong in `packages/core`.

For distribution, compile the CLI and its runtime dependencies into one generated `scripts/docs-watch.mjs` file inside the released skill. The TypeScript packages remain the only editable source of truth; a release test must rebuild the bundle and fail if the generated artifact differs. This makes the installed skill work offline without duplicating hand-maintained rule logic or installing dependencies into the user's repository.

### Core pipeline

```text
repository files
    → fact extractors
    → normalized fact index
    → deterministic rules
    → diagnostics
    → JSON / terminal / PR-comment renderers
```

This separation allows an extractor to improve without changing renderers and allows new rules to reuse existing facts.

## 5. Domain model and contracts

### Fact

A normalized observation with provenance:

```ts
interface Fact<TKind extends string, TValue> {
  kind: TKind;
  value: TValue;
  location: {
    path: string;
    line: number;
    column?: number;
  };
  source: "env-example" | "package-json" | "markdown";
}
```

Initial fact kinds:

- `env.declared`: variable declared in `.env.example`
- `env.documented`: variable named in a configured Markdown context
- `script.declared`: script key from `package.json`
- `script.referenced`: package-manager script invocation from a Markdown code block
- `file.referenced`: local file target from a Markdown link
- `heading.declared`: normalized Markdown heading and generated anchor
- `anchor.referenced`: local or cross-file Markdown fragment target

### Diagnostic

```ts
interface Diagnostic {
  ruleId: string;
  severity: "error" | "warning" | "info";
  message: string;
  primary: Location;
  related?: Array<{ message: string; location: Location }>;
  evidence: Record<string, unknown>;
  fingerprint: string;
}
```

Required properties:

- Stable `ruleId` for configuration and suppression
- Exact primary location where possible
- Machine-readable evidence containing compared values
- Stable fingerprint for deduplicating GitHub comments
- No unsupported remediation claim

### Rule result

Each rule returns one of `passed`, `failed`, `not-applicable`, or `errored`. The repository summary records all enabled rule outcomes so failure to parse a file cannot look like a pass.

## 6. MVP rules

### DW001 — `.env.example` variable is undocumented

Extract variable names from assignment lines in configured env example files. Support blank values, quoted values, `export NAME=...`, and comments. Ignore commented-out assignments unless configured otherwise.

Extract documented variable names only from high-confidence Markdown forms:

- inline code spans such as `` `DATABASE_URL` ``
- table cells containing a valid environment-variable token
- fenced code blocks labeled `env`, `dotenv`, `shell`, or `bash` when a token is used as an assignment or variable reference

Compare normalized exact names. Emit a finding for each env declaration absent from the documented set.

Default direction for v0.1: env file → docs only. A documented-but-absent variable can be an opt-in warning because documentation may intentionally mention platform-provided variables.

Acceptance fixtures:

- empty values and quoted values parse correctly
- commented assignments do not count
- a prose uppercase acronym does not count as documentation
- an inline-code variable does count
- duplicate declarations produce a configuration/parse diagnostic rather than silently overriding

### DW002 — documented package script does not exist

Extract script names from every configured `package.json`, retaining the package location for workspaces.

Recognize high-confidence commands in fenced Markdown code blocks:

- `npm run <script>`
- `pnpm run <script>` and `pnpm <script>`
- `yarn run <script>` and `yarn <script>`
- `bun run <script>` and `bun <script>`

Tokenize shell commands instead of applying one repository-wide regex. Handle prompt prefixes, line continuations, chained commands, and common flags. Ignore dynamic values such as `$SCRIPT`.

Emit a finding when a referenced script is absent from the relevant package. Resolve package context from configuration or the nearest package path mentioned by the documentation; when context is ambiguous, return an explicit ambiguity diagnostic instead of guessing.

Acceptance fixtures:

- renamed script is detected
- `npm install` is not interpreted as a script
- flags before and after a script do not corrupt the script name
- workspace package context is honored
- prose outside code fences does not trigger a finding

### DW003 — Markdown file reference is broken

Parse inline links, reference-style links, and image destinations with a Markdown parser. For local relative targets:

- strip query and fragment portions before checking the file
- percent-decode safe path segments
- resolve relative to the containing Markdown file
- treat directory links according to configurable index-file rules
- detect repository-root escapes
- respect exact case even on case-insensitive development machines

Ignore supported external schemes, email links, and configured virtual/generated paths. Emit the link location and resolved target.

Acceptance fixtures:

- reference-style and image links are checked
- spaces and percent-encoded paths resolve
- case-only mismatch is found
- missing target and root escape are distinct diagnostics
- external URLs are not fetched in v0.1

### DW004 — Markdown internal link is broken

Build a heading index for each Markdown file using the same anchor-generation algorithm as the configured renderer, defaulting to GitHub-compatible slugs. Include explicit HTML `id` attributes if supported by the parser.

Validate:

- `#fragment` against the current file
- `other.md#fragment` against the target file

Handle repeated headings and Unicode deterministically. Report both the reference and the closest available heading only as explanatory evidence; never treat fuzzy similarity as proof that a link is valid.

Acceptance fixtures:

- duplicate headings receive distinct anchors
- punctuation and Unicode normalization match the selected slugger
- cross-file fragments resolve
- a valid file with an invalid fragment fails only DW004

## 7. Configuration

Start with a schema-validated `docs-watch.config.json`. A data-only format preserves the rule that scans never execute repository code and can be consumed unchanged by the Action.

Minimum configuration:

```json
{
  "include": ["**/*.{md,markdown,mdown}"],
  "exclude": ["**/node_modules/**", "**/dist/**", "**/.git/**"],
  "envExampleFiles": [".env.example"],
  "packageFiles": ["package.json"],
  "rules": {
    "DW001": "error",
    "DW002": "error",
    "DW003": "error",
    "DW004": "error"
  }
}
```

Add suppressions only with a concrete need. Prefer narrow suppressions keyed by `ruleId`, path, and exact value, plus a required reason. Avoid a general “ignore this line” mechanism in the first release because it weakens auditability.

## 8. Skill package

Keep `SKILL.md` short and procedural. It should contain:

- the evidence-first purpose and boundary
- repository/config discovery
- the exact CLI command for JSON output
- TypeScript-repository eligibility and override behavior
- behavior for missing dependencies, malformed configuration, and partial scans
- how to summarize findings without changing their meaning
- pointers to configuration and finding-reference files

Use `references/configuration.md` only when configuring or suppressing rules. Use `references/findings.md` when interpreting rule IDs or helping fix a finding. Do not add a skill-level README.

`agents/openai.yaml` should provide a concise display name and default audit prompt. Keep implicit invocation enabled because documentation-drift requests should discover the skill automatically.

## 9. CLI contract

Proposed commands:

```text
docs-watch check [path] --format pretty
docs-watch check [path] --format json
docs-watch check [path] --base <git-ref> --format json
```

Exit codes:

- `0`: scan completed and no threshold-level findings exist
- `1`: scan completed and findings meet the failure threshold
- `2`: configuration, parsing, or execution prevented a trustworthy scan

The JSON schema is the compatibility boundary between the checker, skill, and Action. Version it from the first release:

```json
{
  "schemaVersion": 1,
  "status": "findings",
  "repository": ".",
  "rules": [],
  "diagnostics": [],
  "summary": { "errors": 0, "warnings": 0, "info": 0 }
}
```

Top-level status is `passed` when the completed scan has no diagnostics, `findings` when it completed with any blocking or non-blocking drift, and `errored` when the scan is untrustworthy. Exit status remains severity-aware: non-blocking findings may exit `0`, error-level findings exit `1`, and errored scans exit `2`.

## 10. Phased implementation

### Phase 0 — executable specification

Deliverables:

- rule IDs and JSON schema
- fixture format
- one positive and one negative fixture per rule
- architecture decision recording “deterministic evidence, optional LLM explanation”

Gate: the expected diagnostic for every fixture is reviewable without running an LLM.

### Phase 1 — core filesystem and Markdown facts

Deliverables:

- repository file discovery with include/exclude rules
- location-aware Markdown parsing
- heading, link, code-block, and inline-code fact extraction
- normalized paths and stable fingerprints

Gate: snapshot tests demonstrate stable facts and line locations across all fixtures.

### Phase 2 — four MVP rules

Implement DW001–DW004 independently against the fact index. Add unit tests for normalization and table-driven rule tests for each acceptance fixture.

Gate: each rule can be enabled or disabled independently, parse failures are visible, and no rule requires model inference.

### Phase 3 — CLI and configuration

Deliverables:

- config discovery and validation
- pretty and JSON renderers
- documented exit-code behavior
- workspace/package-context handling

Gate: end-to-end tests run the packaged CLI against fixture repositories and verify diagnostics, schema version, and exit codes.

### Phase 4 — Codex skill

Deliverables:

- initialized `skills/docs-watch` package
- concise `SKILL.md`
- `agents/openai.yaml`
- generated standalone checker bundle in `scripts/`
- configuration and findings references
- validated skill package

Run the bundled skill validator. Then test realistic prompts in temporary fixture repositories: a clean repo, one finding per rule, malformed configuration, and a partial scan.

Gate: the skill works in an offline fixture repository, never reports “clean” after an errored rule, and preserves the checker’s rule IDs, paths, and evidence.

### Phase 5 — GitHub Action

Deliverables:

- Action wrapper around the same CLI/core packages
- one idempotently updated PR comment using diagnostic fingerprints
- job summary and optional annotations
- changed-file prioritization using a base revision without hiding repository-wide contradictions

Gate: repeated runs update one comment, fork PRs run safely with restricted credentials, and the Action does not execute untrusted repository scripts.

### Phase 6 — dogfood and release

Deliverables:

- DocsWatch runs against its own repository
- packaged CLI and Action smoke tests
- performance budget recorded on small and medium TypeScript repositories
- public rule documentation and limitations

Gate: zero unexplained findings in the project, deterministic output across repeated runs, and a fresh clone can run the documented command.

## 11. Testing strategy

Use three layers:

1. Extractor unit tests: source text → facts with exact locations.
2. Rule tests: fact sets → diagnostics, independent of the filesystem.
3. Fixture tests: repository tree → versioned JSON result and exit code.

Add property-oriented tests for path normalization, heading slug collisions, and env-line parsing. Keep snapshots focused on stable public output; avoid snapshots of entire parser ASTs.

Every bug fix should add the smallest fixture that proves the former false positive or false negative.

## 12. Safety and trust requirements

- Never execute `package.json` scripts or repository code during a scan.
- Treat repository Markdown and configuration as untrusted input.
- Bound file sizes and total files to avoid denial-of-service behavior.
- Do not follow symlinks outside the repository root.
- Redact env values; diagnostics should contain variable names, not secrets.
- External URL validation remains off in the MVP to avoid network nondeterminism and request abuse.
- Distinguish “no findings” from “scan incomplete” in every renderer.

## 13. Success metrics

For the skill MVP:

- Precision: at least 95% on a labeled internal fixture corpus
- Recall: all seeded instances of the four supported drift types are found
- Determinism: identical tree and config produce byte-equivalent sorted JSON
- Explainability: every finding includes rule ID, compared values, and locations
- Speed: a typical small repository scans in a few seconds without network access
- Usability: one command produces the same evidence consumed by the skill and Action

## 14. Later expansion

After the MVP is stable, add capabilities as new fact extractors and rules:

- TypeScript exported symbols versus API/reference docs
- CLI option definitions versus documented examples
- route declarations/OpenAPI versus endpoint documentation
- configuration schema versus sample configuration
- organization-wide policy packs in a hosted dashboard

These should reuse the same diagnostic and renderer contracts. Add an LLM only for ranking, explaining, or proposing edits after deterministic evidence exists; never use it as the source of truth for whether drift occurred.

## 15. Recommended first milestone

Build a vertical slice for DW003 and DW004 first. Markdown file and anchor checks exercise file discovery, parsing, locations, diagnostics, configuration, JSON output, and skill reporting without requiring package-manager or env-specific heuristics. Once that slice is end-to-end, add DW001 and DW002 as additional extractors and rules.

The first milestone is complete when running the CLI on a fixture repository yields a versioned JSON report, the skill accurately summarizes it, and a deliberately broken link produces a stable diagnostic with exact source location.
