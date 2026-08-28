---
name: docs-watch
description: Detect verifiable documentation drift in TypeScript repositories by checking example environment variables, documented package scripts, Markdown file references, and internal anchors. Use for evidence-backed consistency audits; not for prose review or documentation rewriting.
---

# DocsWatch

Run the bundled checker at `scripts/docs-watch.mjs`, resolved relative to this file:

```bash
node <skill-directory>/scripts/docs-watch.mjs check <repository-root> --format json
```

Interpret exit code `0` as a completed scan without error-level findings, `1` as a completed scan with error-level findings, and `2` as an incomplete or untrustworthy scan. Always read the JSON result even when the command exits non-zero.

Report one consolidated audit containing:

- the supported checks that ran and each rule status;
- every diagnostic's rule ID, severity, source location, and message;
- a clear incomplete-scan warning when `status` is `errored`.

Call the repository clean for the supported rules only when `status` is `passed` and the diagnostic list is empty. A `findings` result always means drift was detected, including when every finding is non-blocking and the process exits `0`. Preserve diagnostic evidence; model judgment may explain a finding but cannot establish or dismiss it.

For configuration or suppressions, read [references/configuration.md](references/configuration.md). When the user asks to fix findings, read [references/findings.md](references/findings.md), make only evidence-supported changes, and rerun the checker until it passes or a remaining finding is explicitly reported.
