---
layout: home
title: Temenos
hero:
  name: temenos
  text: A backend framework for Bun and Elysia
  tagline: A fixed module structure, typed errors, validation, a database layer, background jobs and an AI kit, with less code.
  actions:
    - theme: brand
      text: Get started
      link: /guides/installation
    - theme: alt
      text: Reference
      link: /reference/cli
features:
  - title: Four files per module
    details: routes, service, schema and test. The structure is the same in every app, so people and AI agents find things where they expect them.
  - title: Typed errors
    details: Every error has a stable code, a status and a typed response. Clients branch on the code, and the OpenAPI document lists them.
  - title: Safe by default
    details: Security headers, CSRF checks, rate limits, request limits, signed webhooks and idempotency keys are on until you turn them off.
  - title: Background work that survives
    details: Events leave through an outbox after the transaction commits. Jobs retry. Cron runs once across instances.
  - title: Providers, not lock-in
    details: Mail, SMS, storage, cache, queue, search, payments and tracing are contracts with official plugins for the common services.
  - title: Built for AI agents
    details: An AGENTS.md, skills, llms.txt and an MCP server ship with every app, matched to the installed version.
---
