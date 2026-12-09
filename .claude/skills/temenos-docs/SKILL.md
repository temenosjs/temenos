---
name: temenos-docs
description: Write and maintain the Temenos framework documentation - the docs site, package READMEs, API reference from TSDoc, the NestJS migration guide, llms.txt for AI agents, and tested code examples. Use whenever a Temenos feature is added or changed, when setting up the docs site, or when asked to improve, review or restructure the Temenos docs.
---

# Temenos documentation

The bar: a developer who knows TypeScript (and maybe NestJS) builds a working, secure API in
30 minutes, and an AI agent reading `llms.txt` writes correct Temenos code on the first try.

Works with any coding agent; the repo's `AGENTS.md` points here.

## Sources of truth

1. The code and its TSDoc (`packages/*/src`) — what actually ships.
2. `design/DESIGN.md` — intent and terminology.
If the docs, design and code disagree, the code wins for reference pages; raise the mismatch
with the user (it's either a bug or an undocumented decision needing an ADR).

## Every docs task

1. Identify the page(s) affected using the site map (`references/structure.md`). A feature
   usually touches: its guide page, the reference, possibly a concept page, the CLI page, and
   `llms.txt` (regenerated).
2. Write or update using the right template (`references/page-templates.md`) and the style
   guide (`references/style-guide.md`).
3. **Every code sample is real and tested** (`references/snippets.md`): it lives in
   `docs/snippets/`, is typechecked and, where it runs, executed in CI. No untested code in docs.
4. Show results, not just code: the HTTP response JSON, the error body, the CLI output.
5. Add a "Coming from NestJS" note when the feature has a Nest equivalent.
6. Run the docs checks: build, link check, snippet typecheck/tests, `llms.txt` regeneration.
7. Report which pages changed.

## First-time setup

Follow `references/tooling.md`: choose the site generator (verify current options), apply the
visual design in `references/site-design.md` (tokens, type, layout, components), set up
`docs/` as a workspace, API reference generation from TSDoc, snippet testing, search,
`llms.txt` generation, versioned docs, and deployment.

## Coverage rule

Before each release, every public export (DESIGN §3), every route option, every CLI command,
every error code the framework emits, every env variable a plugin declares and every
official plugin has documentation. `references/structure.md` has the checklist; check it
with the user before a release.

## References

- `references/structure.md`: site map, page purposes, release checklist
- `references/page-templates.md`: templates for guide, concept, reference, plugin, recipe pages
- `references/style-guide.md`: voice, wording, formatting rules
- `references/snippets.md`: tested code samples
- `references/tooling.md`: site generator, API reference, search, llms.txt, deployment
- `references/site-design.md`: the docs website's visual design (tokens, type, layout, components)
