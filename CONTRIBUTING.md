# Contributing to DocsWatch

Thank you for helping improve DocsWatch. Keep changes focused on verifiable documentation consistency and preserve the boundary between deterministic findings and agent explanation.

## Local workflow

Requires Node.js 20 or newer.

```sh
npm ci
npm test
npm run typecheck
npm run check
```

`npm test` rebuilds `skills/docs-watch/scripts/docs-watch.mjs` before running the suite. Commit the generated bundle whenever source changes affect it.

## Pull requests

1. Create a focused branch from `main`.
2. Add or update fixtures for observable rule behavior.
3. Run every required command above.
4. Explain the inconsistency being detected, the evidence supporting it, and any result-schema impact.

Avoid unrelated formatting, generated dependency directories, credentials, private repository fixtures, and checks that rely on model judgment for pass or fail outcomes.

By participating, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

