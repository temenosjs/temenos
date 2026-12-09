# Page templates

## Guide (how-to)

```markdown
# <Task, as the reader would say it>          e.g. "Send emails"

<One or two sentences: what you'll be able to do, and when you'd use it.>

## Quick start
<The shortest complete working example (from docs/snippets), then what it does in one line.>

## <Step or variation>
<Explanation → code → result (response JSON / output).>
...

## Defaults
<Table: behavior · default · how to change.>

## Common errors
<Table: error code / message · cause · fix.>

> **Coming from NestJS:** <equivalent and the key difference, 1–3 lines.>

## Related
<3–5 links: concept, reference, recipes.>
```

## Concept (explanation)

```markdown
# <Concept>

<The problem this solves, in plain words.>
<How Temenos approaches it, with a diagram if it has flow or layers.>
<Why this approach (trade-offs, what we chose not to do).>
<What it means for your code (short example).>
## Related
```

## Reference entry (generated from TSDoc + hand-written where needed)

```markdown
### `errors(definitions)`

Defines typed errors for a module.

**Signature**
`errors<T extends Record<string, ErrorDef>>(definitions: T): ErrorSet<T>`

**Parameters**
| Name | Type | Description |

**Returns** <type and what it's used for>

**Example** <tested snippet>

**Behavior** <bullets: status mapping, codes, OpenAPI, Eden typing>

**See also** <links>
```

## Plugin page

```markdown
# @temenos/<name>

<What it provides: contract it implements and/or features it adds.>

## Install
tmn add <name>      (and the manual equivalent)

## What it adds
<Table: routes · tables · env · events · health check · CLI commands.>

## Options
<Table: option · type · default · description.>

## Environment variables
<Table: name · required · secret · description.>

## Usage
<Tested example.>

## Testing
<How the plugin behaves in tests (fake? contract suite?).>

## Failure behavior
<What happens when the external service is down.>
```

## Recipe

```markdown
# <Outcome>                                  e.g. "Accept Razorpay payments"

**You'll need:** <plugins, env>
<Complete code across the 4 module files (tabs or sections), each tested.>
<How to try it: curl / test.>
<Variations.>
```

## CLI command page

```markdown
### tmn <command>
<What it does.>
**Usage** `tmn <command> [args] [flags]`
**Flags** table (incl. --json, --yes)
**Example** with real output
**--json output** schema
**Exit codes**
```
