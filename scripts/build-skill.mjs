import { build } from "esbuild";
import { chmod } from "node:fs/promises";
import { resolve } from "node:path";

const outfile = resolve("skills/docs-watch/scripts/docs-watch.mjs");

await build({
  entryPoints: [resolve("packages/cli/src/cli.ts")],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  banner: {
    js: '#!/usr/bin/env node\nimport { createRequire as __docsWatchCreateRequire } from "node:module"; const require = __docsWatchCreateRequire(import.meta.url);',
  },
});

await chmod(outfile, 0o755);
