# Build with an AI coding agent

A Temenos JS project ships with files that tell a coding agent how the app is built, so the first answer it writes follows the same structure a person would use. This page shows what is installed and how to work with it.

## What `tmn new` installs

| File | Purpose |
|---|---|
| `AGENTS.md` | The project's instructions: structure, the four-file module rule, commands, conventions. Filled in with your stack. Agents that follow the `AGENTS.md` convention read it |
| `CLAUDE.md` | One line, `@AGENTS.md`, so Claude Code reads the same file |
| `.agents/skills/<name>/SKILL.md` | Step-by-step skills: `temenos-new-app`, `temenos-feature`, `temenos-plugin`, `temenos-upgrade`, `temenos-debug` |

The agent also reads `node_modules/temenos/llms.txt` (an index of the docs) and `llms-full.txt` (every guide in one file); both ship in the package. Skip the kit with `tmn new --no-ai`; add it later to an existing project with `tmn ai install`, and bring it up to date after upgrading with `tmn ai update`.

Write your own rules above or below the block marked `temenos:begin` ... `temenos:end` in `AGENTS.md`. An update only changes the part between the markers.

## Ask for a feature

Name the feature and the rules, not the files. The skills tell the agent which files to create and which commands to run.

> Add a loans module. A member borrows a book that is available; borrowing a book that is on loan is a 409. A librarian can see every loan, a member only their own. Add tests.

A good agent run follows this order: `tmn gen module loans` (or `resource` for plain CRUD), the schema, the service rule, the routes with `role` and a typed error, the tests, then `tmn doctor` and `bun test`. Ask for the commands' output if you want to check it.

## Let the agent run commands: `tmn mcp`

`tmn mcp` is a Model Context Protocol server for your project. An agent that supports MCP calls `gen_module` or `doctor` as tools instead of typing command lines. Adding or removing a plugin is only a preview until the agent sets `apply` to `true`.

```json
{ "mcpServers": { "temenos": { "command": "bunx", "args": ["temenos", "mcp"] } } }
```

Every tool and its inputs are listed in [MCP tools](/reference/mcp-tools).

## What works well

- **State the rule in the prompt, the shape in the code.** "A book can be borrowed once" is a rule; the agent puts it in the service and a typed error.
- **Ask for the test first** when a rule is subtle. `temenos/testing` runs the app in-process, so the agent can run it itself.
- **Let `tmn doctor` judge.** It checks the four-file rule, imports between modules, shared state and whether the app starts and answers `/ready`; the agent can fix what it reports.
- **Review who can call what.** `tmn routes` lists every route as `public`, `login` or `role ...`; read it before you ship.

## Related

- [Example: build a feature with a coding agent](/guides/example-coding-agent)
- [Example: an AI feature with Claude](/guides/example-ai), to call a model from your app
- [The `tmn ai` and `tmn mcp` commands](/guides/cli)
- [Project structure](/guides/project-structure)
- [Test your routes](/guides/testing)
