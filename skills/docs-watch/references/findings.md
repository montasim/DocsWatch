# Findings

## DW001 — undocumented example environment variable

Evidence contains the variable name and configured env example file. Document the variable in a high-confidence Markdown form such as inline code, a variable table cell, or an `env`/shell code block. DocsWatch compares names only and never reports example values.

## DW002 — documented package script does not exist

Evidence contains the package manager, referenced script, and configured package files. Update the documented command or declare the intended script. Only high-confidence `npm`, `pnpm`, `yarn`, and `bun` commands in inline code or shell-like fenced code blocks are checked.

## DW003 — broken local file reference

Evidence contains the original URL, resolved repository path, and one reason:

- `missing`: the exact target or configured directory index is absent;
- `directory-no-index`: the directory exists but `directoryLinks` requires a configured index file;
- `case-mismatch`: the target differs from the filesystem's exact casing;
- `escape`: the resolved target leaves the repository root;
- `outside-symlink`: a symlink resolves outside the repository.

Fix the link destination or add the intended tracked file. Treat case mismatches as real failures because they break on case-sensitive environments.

## DW004 — broken Markdown anchor

Evidence contains the original URL, target Markdown file, requested fragment, and a bounded list of available anchors. Fix either the fragment or the target heading. Available anchors are explanatory candidates, not automatic proof of the intended destination.

After any fix, rerun DocsWatch and use the new result as the source of truth. A changed or missing diagnostic alone is insufficient if the scan status is `errored`.
