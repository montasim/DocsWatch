import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { scanRepository } from "../src/scan.js";

async function fixture(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "docs-watch-"));
  for (const [path, contents] of Object.entries({ "tsconfig.json": "{}", ...files })) {
    const destination = join(root, path);
    await mkdir(join(destination, ".."), { recursive: true });
    await writeFile(destination, contents);
  }
  return root;
}

test("passes valid files, directory indexes, anchors, images, and reference links", async (context) => {
  const root = await fixture({
    "README.md": [
      "# Home",
      "",
      "[Guide](docs/Guide.md#install)",
      "[Docs directory](docs/)",
      "![Logo][logo]",
      "[self](#home)",
      "[external](https://example.com/no-check)",
      "",
      "[logo]: assets/logo.svg",
    ].join("\n"),
    "docs/Guide.md": "# Install\n",
    "docs/README.md": "# Documentation\n",
    "assets/logo.svg": "<svg></svg>\n",
  });
  context.after(() => rm(root, { recursive: true, force: true }));

  const result = await scanRepository(root);

  assert.equal(result.status, "passed");
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(
    result.rules.map(({ ruleId, status }) => ({ ruleId, status })),
    [
      { ruleId: "DW001", status: "not-applicable" },
      { ruleId: "DW002", status: "not-applicable" },
      { ruleId: "DW003", status: "passed" },
      { ruleId: "DW004", status: "passed" },
    ],
  );
});

test("reports missing, case-mismatched, escaping, and broken-anchor targets", async (context) => {
  const root = await fixture({
    "README.md": [
      "# Home",
      "",
      "[Missing](missing.md)",
      "[Wrong case](docs/guide.md)",
      "[Escape](../secret.md)",
      "[Broken anchor](docs/Guide.md#missing)",
    ].join("\n"),
    "docs/Guide.md": "# Install\n",
  });
  context.after(() => rm(root, { recursive: true, force: true }));

  const result = await scanRepository(root);

  assert.equal(result.status, "findings");
  assert.deepEqual(
    result.diagnostics.map((item) => ({ ruleId: item.ruleId, reason: item.evidence.reason })),
    [
      { ruleId: "DW003", reason: "missing" },
      { ruleId: "DW003", reason: "case-mismatch" },
      { ruleId: "DW003", reason: "escape" },
      { ruleId: "DW004", reason: undefined },
    ],
  );
  assert.equal(new Set(result.diagnostics.map((item) => item.fingerprint)).size, 4);
});

test("marks disabled rules not applicable", async (context) => {
  const root = await fixture({
    "README.md": "[Missing](missing.md)\n",
    "docs-watch.config.json": JSON.stringify({ rules: { DW003: "off", DW004: "off" } }),
  });
  context.after(() => rm(root, { recursive: true, force: true }));

  const result = await scanRepository(root);

  assert.equal(result.status, "passed");
  assert.deepEqual(
    result.rules.map(({ status }) => status),
    ["not-applicable", "not-applicable", "not-applicable", "not-applicable"],
  );
});

test("finds env declarations missing from Markdown documentation", async (context) => {
  const root = await fixture({
    ".env.example": ["DATABASE_URL=", "export API_TOKEN=", "UNDOCUMENTED_FLAG=false", "# COMMENTED_OUT=yes"].join("\n"),
    "README.md": ["Use `DATABASE_URL`.", "", "| Variable |", "| --- |", "| API_TOKEN |"].join("\n"),
  });
  context.after(() => rm(root, { recursive: true, force: true }));

  const result = await scanRepository(root);
  const findings = result.diagnostics.filter((item) => item.ruleId === "DW001");

  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.primary?.path, ".env.example");
  assert.equal(findings[0]?.primary?.line, 3);
  assert.deepEqual(findings[0]?.evidence, { variable: "UNDOCUMENTED_FLAG", envFile: ".env.example" });
});

test("finds documented package commands whose scripts do not exist", async (context) => {
  const root = await fixture({
    "package.json": JSON.stringify({ scripts: { build: "tsc", start: "node dist.js", test: "node --test" } }),
    "README.md": [
      "```bash",
      "npm run build && pnpm start",
      "yarn run serve",
      "bun test",
      "npm install",
      "```",
    ].join("\n"),
  });
  context.after(() => rm(root, { recursive: true, force: true }));

  const result = await scanRepository(root);
  const findings = result.diagnostics.filter((item) => item.ruleId === "DW002");

  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.primary?.path, "README.md");
  assert.equal(findings[0]?.primary?.line, 3);
  assert.equal(findings[0]?.evidence.script, "serve");
});

test("accepts TypeScript module extensions and package dependency evidence", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "docs-watch-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src/index.mts"), "export const value: number = 1;\n");
  await writeFile(join(root, "package.json"), JSON.stringify({ devDependencies: { typescript: "^7" } }));
  await writeFile(join(root, "README.md"), "# Module\n");

  const result = await scanRepository(root);

  assert.equal(result.status, "passed");
});

test("rejects primitive configuration roots", async (context) => {
  const root = await fixture({ "README.md": "# Project\n", "docs-watch.config.json": "42" });
  context.after(() => rm(root, { recursive: true, force: true }));

  await assert.rejects(scanRepository(root), /Configuration root must be an object/);
  for (const value of ["null", "[]", '"text"', "true"]) {
    await writeFile(join(root, "docs-watch.config.json"), value);
    await assert.rejects(scanRepository(root), /Configuration root must be an object/);
  }
});

test("uses a findings status for non-blocking diagnostics", async (context) => {
  const root = await fixture({
    "README.md": "[Missing](missing.md)\n",
    "docs-watch.config.json": JSON.stringify({ rules: { DW003: "warning" } }),
  });
  context.after(() => rm(root, { recursive: true, force: true }));

  const result = await scanRepository(root);

  assert.equal(result.status, "findings");
  assert.equal(result.summary.errors, 0);
  assert.equal(result.summary.warnings, 1);
});

test("rejects a scan whose include patterns match no Markdown", async (context) => {
  const root = await fixture({
    "README.md": "# Project\n",
    "docs-watch.config.json": JSON.stringify({ include: ["handbook/**/*.md"] }),
  });
  context.after(() => rm(root, { recursive: true, force: true }));

  await assert.rejects(scanRepository(root), /matched no Markdown files/);
});

test("discovers uppercase Markdown extensions and allows existing directory links", async (context) => {
  const root = await fixture({
    "README.MD": "[Directory](docs/)\n[Missing](missing.md)\n",
    "docs/guide.md": "# Guide\n",
  });
  context.after(() => rm(root, { recursive: true, force: true }));

  const result = await scanRepository(root);

  assert.equal(result.status, "findings");
  assert.equal(result.diagnostics.length, 1);
  assert.equal(result.diagnostics[0]?.evidence.url, "missing.md");
});

test("reports a precise reason when directory links require an index", async (context) => {
  const root = await fixture({
    "README.md": "[Directory](docs/)\n",
    "docs/guide.md": "# Guide\n",
    "docs-watch.config.json": JSON.stringify({ directoryLinks: "require-index" }),
  });
  context.after(() => rm(root, { recursive: true, force: true }));

  const result = await scanRepository(root);

  assert.equal(result.status, "findings");
  assert.equal(result.diagnostics[0]?.evidence.reason, "directory-no-index");
  assert.match(result.diagnostics[0]?.message ?? "", /directory without a configured index file/);
});

test("rejects unknown configuration fields and rule IDs", async (context) => {
  const root = await fixture({
    "README.md": "# Project\n",
    "docs-watch.config.json": JSON.stringify({ incldue: ["README.md"] }),
  });
  context.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(scanRepository(root), /Unknown configuration field 'incldue'/);

  await writeFile(join(root, "docs-watch.config.json"), JSON.stringify({ rules: { DW044: "off" } }));
  await assert.rejects(scanRepository(root), /Unknown rule 'DW044'/);
});

test("rejects non-TypeScript repositories unless explicitly allowed", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "docs-watch-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "README.md"), "# Plain repository\n");

  await assert.rejects(scanRepository(root), /only supports TypeScript repositories/);
});

test("rejects links traversing a symlink outside the repository", async (context) => {
  const root = await fixture({ "README.md": "[Secret](linked/secret.md)\n" });
  const external = await mkdtemp(join(tmpdir(), "docs-watch-external-"));
  context.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(external, { recursive: true, force: true })]));
  await writeFile(join(external, "secret.md"), "# Secret\n");
  await symlink(external, join(root, "linked"));

  const result = await scanRepository(root);

  assert.equal(result.status, "findings");
  assert.equal(result.diagnostics[0]?.evidence.reason, "outside-symlink");
});

test("does not discover Markdown through an external directory symlink", async (context) => {
  const root = await fixture({ "README.md": "# Project\n" });
  const external = await mkdtemp(join(tmpdir(), "docs-watch-external-"));
  context.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(external, { recursive: true, force: true })]));
  await writeFile(join(external, "private.md"), "[Missing](private-secret.md)\n");
  await symlink(external, join(root, "docs"));

  const result = await scanRepository(root);

  assert.equal(result.status, "passed");
  assert.deepEqual(result.diagnostics, []);
});
