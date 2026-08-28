import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("standalone bundle reports findings as JSON without installed dependencies", async (context) => {
  const temp = await mkdtemp(join(tmpdir(), "docs-watch-cli-"));
  context.after(() => rm(temp, { recursive: true, force: true }));
  const repository = join(temp, "repository");
  await mkdir(repository);
  await writeFile(join(repository, "tsconfig.json"), "{}");
  await writeFile(join(repository, "README.md"), "[Missing](missing.md)\n");

  const standalone = join(temp, "docs-watch.mjs");
  await copyFile(resolve("skills/docs-watch/scripts/docs-watch.mjs"), standalone);
  const run = spawnSync(process.execPath, [standalone, "check", repository, "--format", "json"], {
    encoding: "utf8",
  });

  assert.equal(run.status, 1, run.stderr);
  const result = JSON.parse(run.stdout) as {
    status: string;
    diagnostics: Array<{ ruleId: string; primary?: { path: string } }>;
  };
  assert.equal(result.status, "findings");
  assert.deepEqual(result.diagnostics.map((item) => item.ruleId), ["DW003"]);
});

test("configuration failures use exit code 2 and an errored JSON result", async (context) => {
  const temp = await mkdtemp(join(tmpdir(), "docs-watch-cli-"));
  context.after(() => rm(temp, { recursive: true, force: true }));
  await writeFile(join(temp, "tsconfig.json"), "{}");
  await writeFile(join(temp, "README.md"), "# Docs\n");
  await writeFile(join(temp, "docs-watch.config.json"), "{not-json");

  const run = spawnSync(
    process.execPath,
    [resolve("skills/docs-watch/scripts/docs-watch.mjs"), "check", temp, "--format", "json"],
    { encoding: "utf8" },
  );

  assert.equal(run.status, 2, run.stderr);
  const result = JSON.parse(run.stdout) as {
    status: string;
    diagnostics: Array<{ ruleId: string; primary?: { path: string } }>;
  };
  assert.equal(result.status, "errored");
  assert.equal(result.diagnostics[0]?.ruleId, "DW000");
  assert.equal(result.diagnostics[0]?.primary?.path, "docs-watch.config.json");
});

test("invocation errors do not cite a fictitious configuration file", () => {
  const missing = join(tmpdir(), `docs-watch-missing-${process.pid}`);
  const run = spawnSync(
    process.execPath,
    [resolve("skills/docs-watch/scripts/docs-watch.mjs"), "check", missing, "--format", "json"],
    { encoding: "utf8" },
  );

  assert.equal(run.status, 2, run.stderr);
  const result = JSON.parse(run.stdout) as { diagnostics: Array<{ primary?: unknown; evidence: { requestedRepository: string } }> };
  assert.equal(result.diagnostics[0]?.primary, undefined);
  assert.equal(result.diagnostics[0]?.evidence.requestedRepository, missing);
});

test("warning findings keep exit code 0 without claiming a clean scan", async (context) => {
  const temp = await mkdtemp(join(tmpdir(), "docs-watch-cli-"));
  context.after(() => rm(temp, { recursive: true, force: true }));
  await writeFile(join(temp, "tsconfig.json"), "{}");
  await writeFile(join(temp, "README.md"), "[Missing](missing.md)\n");
  await writeFile(join(temp, "docs-watch.config.json"), JSON.stringify({ rules: { DW003: "warning" } }));

  const run = spawnSync(
    process.execPath,
    [resolve("skills/docs-watch/scripts/docs-watch.mjs"), "check", temp, "--format", "json"],
    { encoding: "utf8" },
  );

  assert.equal(run.status, 0, run.stderr);
  assert.equal((JSON.parse(run.stdout) as { status: string }).status, "findings");
});

test("standalone bundle reports all four MVP drift rules", async (context) => {
  const temp = await mkdtemp(join(tmpdir(), "docs-watch-cli-"));
  context.after(() => rm(temp, { recursive: true, force: true }));
  await mkdir(join(temp, "docs"));
  await writeFile(join(temp, "tsconfig.json"), "{}");
  await writeFile(join(temp, ".env.example"), "UNDOCUMENTED_TOKEN=\n");
  await writeFile(join(temp, "package.json"), JSON.stringify({ scripts: { build: "tsc" } }));
  await writeFile(
    join(temp, "README.md"),
    ["# Project", "", "[Guide](docs/guide.md#missing)", "[Absent](missing.md)", "", "```bash", "npm run serve", "```"].join("\n"),
  );
  await writeFile(join(temp, "docs/guide.md"), "# Guide\n");

  const run = spawnSync(
    process.execPath,
    [resolve("skills/docs-watch/scripts/docs-watch.mjs"), "check", temp, "--format", "json"],
    { encoding: "utf8" },
  );

  assert.equal(run.status, 1, run.stderr);
  const result = JSON.parse(run.stdout) as { diagnostics: Array<{ ruleId: string }> };
  assert.deepEqual(result.diagnostics.map((item) => item.ruleId).sort(), ["DW001", "DW002", "DW003", "DW004"]);
});
