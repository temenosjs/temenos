# Example: build a feature with a coding agent

You will have a coding agent add fines to the [library API](/guides/example-library), and check its work the way you would check a colleague's. The point is the loop: you state the rules, the agent follows the project's skills and runs `tmn`, and `tmn doctor`, `tmn routes` and the tests tell both of you whether it is right.

| | |
|---|---|
| You build | A `fines` module: a fine per late loan, members see their own, librarians waive them |
| You use | The AI kit (`AGENTS.md`, skills, `llms.txt`), `tmn mcp`, `tmn doctor`, `tmn routes` |
| You need | An app made with `tmn new`, and a coding agent that reads `AGENTS.md` (Claude Code, Codex, Cursor and others) |
| Time | About 15 minutes of your time |

## 1. Check the kit is there

`tmn new` installs the AI kit unless you passed `--no-ai`:

```
AGENTS.md                            how this app is built: the four-file module, commands, rules
CLAUDE.md                            one line, @AGENTS.md, for Claude Code
.agents/skills/temenos-feature/      add or change a feature, step by step
.agents/skills/temenos-debug/        find why a request fails
.agents/skills/temenos-new-app/      .agents/skills/temenos-plugin/   .agents/skills/temenos-upgrade/
```

For an app made without it, run `bunx tmn ai install`. After upgrading Temenos JS, `bunx tmn ai update` brings the kit up to date with the API you installed. See [Build with an AI agent](/guides/build-with-ai) for what each file holds.

## 2. Let the agent run `tmn` as tools

`tmn mcp` serves the CLI over the Model Context Protocol, so the agent calls `gen_module`, `doctor` or `routes` as tools and reads JSON back. In Claude Code:

```bash
claude mcp add temenos -- bunx tmn mcp
```

Other agents take the same command in their MCP settings:

```json
{ "mcpServers": { "temenos": { "command": "bunx", "args": ["tmn", "mcp"] } } }
```

An agent without MCP runs the same commands in a terminal. Nothing below depends on it.

## 3. Ask for the feature: rules, not files

> Add fines. Every morning at 06:00 India time, each loan that is past its due date and not returned gets one fine of ₹50, never two. A member sees only their own fines. A librarian (the admin role) can waive a fine; waiving a fine that is already paid is a 409. Add tests for each rule.

The prompt names the rules a member can run into, who may do what, and the numbers. It does not name files, folders or libraries: the `temenos-feature` skill tells the agent where each part goes.

## 4. What a good run looks like

The skill sets the order. Expect the agent to:

1. Read `AGENTS.md`, then run `tmn routes` and `tmn doctor` to see the app as it is.
2. Generate the module, which also adds it to `src/app.ts` and the schema index:

   ```
   created  src/modules/fines/fines.schema.ts
   created  src/modules/fines/fines.service.ts
   created  src/modules/fines/fines.routes.ts
   created  src/modules/fines/fines.test.ts
   changed  src/app.ts
   changed  src/database/schema.ts
   ```

3. Add the rule as a typed error rather than a bare `throw`:

   ```
   $ tmn gen error ALREADY_PAID --module fines --status 409
   changed  src/modules/fines/fines.schema.ts
   ```

4. Write the table with a unique `loanId`, then `tmn db generate` and `tmn db migrate`.
5. Put the rules in the service: the daily `cron` with its time zone, the owner check, the waive rule.
6. Write the routes with `role: 'admin'` on the waive route, and the module's `errors`.
7. Write tests for each rule, each error code, and a `401` and a `403`.
8. Run `bun test` and `tmn doctor`, and fix what they report.

The code it should arrive at looks like the fines module in [Example: add plugins](/guides/example-plugins), with a waive route added.

## 5. Review it

Read the routes table first. It answers "who can do what" without reading any code:

```
$ bunx tmn routes --tag fines
METHOD  PATH              ACCESS      TAG    INPUT   ERRORS
GET     /fines            login       Fines  -       401 409 500
POST    /fines/:id/waive  role admin  Fines  params  400 401 403 404 409 500
```

Then the checks that catch what a quick read misses:

| Check | Catches |
|---|---|
| `bunx tmn doctor` | a missing file, a routes file that queries the database, a module importing another module's routes, an unapplied migration, an app that does not start |
| `bun test` | a rule that is not enforced; ask for one test per rule and per error code, and read their names |
| The migration SQL | a dropped column or table; ask the agent to flag anything destructive before it runs |
| The service | the rules from your prompt, in plain code, with no HTTP in it |

If something is wrong, say what, as a rule: "a member can see another member's fine by its id; that must be a 404". The agent can turn that sentence into a failing test, then the fix.

## 6. Prompts that work

| Ask | Why it works |
|---|---|
| "Write the failing test first, then make it pass" | The rule is pinned down before the code, and you can read the test |
| "Run `tmn doctor` and fix what it reports" | Doctor knows the project's rules better than any prompt |
| "This request answered 500 with requestId `k3j9x0a1`; find why" | The `temenos-debug` skill finds the log lines for that request |
| "Upgrade Temenos JS to the latest 1.x" | The `temenos-upgrade` skill runs `tmn upgrade`, the codemods and `tmn ai update` |
| "Add a cache to the popular list; it may be up to 10 minutes old" | States how stale is acceptable, which the agent cannot guess |

Ask the agent to report what it changed in two or three lines, and what you must do: a new variable for `.env`, a migration to run on the server, a webhook to set up.

## Related

- [Build with an AI agent](/guides/build-with-ai)
- [The CLI](/guides/cli) and [MCP tools](/reference/mcp-tools)
- [Project structure](/guides/project-structure)
- [Test your routes](/guides/testing)
