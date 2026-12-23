---
name: {{name}}
description: How to use the {{title}} plugin (temenos-plugin-{{name}}) in a Temenos JS app - installing it, its options and environment variables, and what it adds. Use when an app uses or should use {{name}}.
---

# {{title}} plugin

Installed with `tmn add` it is wired into `src/app.ts` with `.use({{camel}}({ ... }))`. This file is copied into the
app's `.agents/skills`, so write it for an AI agent that has never seen the plugin: what it is for, the options that
matter, the environment variables it needs, how to test code that uses it, and what not to do.

## What it adds

- `GET <prefix>/status` and the command `tmn {{name}} status`.

## Use

1. Add it to the app: `app.use({{camel}}({ prefix: '/{{name}}' }))`, before the modules that depend on it.
2. Read its options and environment variables in `node_modules/temenos-plugin-{{name}}` (its types), not from memory.

## Rules

- Replace this section with the mistakes an agent is likely to make with this plugin.
