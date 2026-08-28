# Configuration

DocsWatch reads `docs-watch.config.json` from the repository root. Scanning never executes repository configuration or package scripts.

All fields are optional:

```json
{
  "include": ["**/*.{md,markdown,mdown}"],
  "exclude": ["**/node_modules/**", "**/dist/**", "**/.git/**"],
  "envExampleFiles": [".env.example"],
  "packageFiles": ["package.json"],
  "directoryIndexFiles": ["README.md", "index.md"],
  "directoryLinks": "allow",
  "requireTypeScript": true,
  "rules": {
    "DW001": "error",
    "DW002": "error",
    "DW003": "error",
    "DW004": "error"
  }
}
```

Rule values are `error`, `warning`, `info`, or `off`. Use `off` only when the user explicitly chooses to disable a rule. Prefer the narrowest include or exclude glob that expresses repository structure; broad exclusions can hide drift.

`directoryLinks` is `allow` or `require-index`. The default `allow` accepts links to existing repository directories. `require-index` requires one of `directoryIndexFiles` to exist.

Configuration uses a closed schema: unknown fields and rule IDs make the scan incomplete. Include patterns matching no Markdown files also make the scan incomplete rather than clean.

`requireTypeScript: false` permits use outside TypeScript repositories. This changes eligibility only and does not add language-specific analysis.

`envExampleFiles` and `packageFiles` are repository-relative data files. Configured paths escaping the repository or resolving through unsafe symlinks make the scan incomplete.
