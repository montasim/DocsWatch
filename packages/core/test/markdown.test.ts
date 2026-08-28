import assert from "node:assert/strict";
import test from "node:test";
import { parseMarkdown } from "../src/markdown.js";

test("extracts GitHub-compatible heading anchors and local links with locations", () => {
  const document = parseMarkdown(
    "README.md",
    [
      "# Setup",
      "",
      "## Setup",
      "",
      "[Guide](docs/guide.md#install)",
      "![Logo][logo]",
      "",
      "[logo]: assets/logo.svg",
      "",
      '<a id="manual-anchor"></a>',
    ].join("\n"),
  );

  assert.deepEqual([...document.headings.keys()], ["setup", "setup-1", "manual-anchor"]);
  assert.deepEqual(
    document.links.map((link) => ({ url: link.url, line: link.location.line })),
    [
      { url: "docs/guide.md#install", line: 5 },
      { url: "assets/logo.svg", line: 6 },
    ],
  );
});

test("extracts exact raw HTML links, images, id anchors, and named anchors", () => {
  const document = parseMarkdown(
    "README.md",
    [
      '<div data-id="ghost" ID="real-id"></div>',
      '<a name="legacy-anchor"></a>',
      '<a HREF="docs/missing.md">Docs</a>',
      '<img src=assets/missing.svg alt="Logo">',
      '<video src="assets/demo.mp4" poster="assets/poster.png"></video>',
      '<source srcset="assets/dark.png 1x, assets/dark@2x.png 2x">',
    ].join("\n"),
  );

  assert.deepEqual([...document.headings.keys()], ["real-id", "legacy-anchor"]);
  assert.deepEqual(
    document.links.map((link) => ({ url: link.url, line: link.location.line })),
    [
      { url: "docs/missing.md", line: 3 },
      { url: "assets/missing.svg", line: 4 },
      { url: "assets/demo.mp4", line: 5 },
      { url: "assets/poster.png", line: 5 },
      { url: "assets/dark.png", line: 6 },
      { url: "assets/dark@2x.png", line: 6 },
    ],
  );
});

test("extracts documented environment variables and package script commands", () => {
  const document = parseMarkdown(
    "README.md",
    [
      "Use `DATABASE_URL` to connect.",
      "Run `npm run dev` locally.",
      "Template: `npm run <script>`.",
      "",
      "| Variable | Meaning |",
      "| --- | --- |",
      "| API_TOKEN | API access |",
      "",
      "```bash",
      "export CACHE_URL=redis://localhost",
      "echo $API_TOKEN",
      "npm run build && pnpm start",
      "yarn run serve",
      "yarn test",
      "npm install",
      "```",
    ].join("\n"),
  );

  assert.deepEqual(
    document.envReferences.map((item) => item.name),
    ["DATABASE_URL", "API_TOKEN", "CACHE_URL", "API_TOKEN"],
  );
  assert.deepEqual(
    document.scriptReferences.map((item) => ({ manager: item.manager, script: item.script })),
    [
      { manager: "npm", script: "dev" },
      { manager: "npm", script: "build" },
      { manager: "pnpm", script: "start" },
      { manager: "yarn", script: "serve" },
      { manager: "yarn", script: "test" },
    ],
  );
});
