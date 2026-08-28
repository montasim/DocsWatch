# ADR 0001: Deterministic evidence is the source of truth

## Status

Accepted

## Decision

DocsWatch determines documentation drift with parsers and explicit comparison rules. Every finding carries a stable rule ID, source location, compared values, and fingerprint. Language models may summarize findings or propose edits after a finding exists, but their judgment does not create, dismiss, or validate a finding.

The core checker, CLI, Codex skill, and future GitHub Action share one versioned JSON result contract.

## Consequences

- Results are reproducible without network access or model calls.
- Parse and configuration failures must produce an errored scan rather than a clean result.
- New capabilities require an extractor and deterministic rule before they can block a pull request.
- Subjective prose-quality review remains outside DocsWatch.
