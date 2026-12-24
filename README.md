# pi-context-inspect

A read-only `/context` inspector for the [pi coding agent](https://pi.dev).

It answers one question: *what base inputs would pi feed the model right now?*
It shows context files, skills, selected/hidden tools, tool snippets and
guidelines, prompt sections, custom/forced prompt presence, the model and
cwd, tools and commands with their `sourceInfo`, branch compaction /
branch-summary entries, `ctx.getContextUsage()`, and a branch-aggregate
cache-hit percentage.

## What it is (and isn't)

- **Base prompt inputs only.** The report's header says so:

  > base prompt inputs — excludes per-turn `before_agent_start`,
  > `context`/`context_with_system`, and `before_provider_request` changes

  That is the limit of `ctx.getSystemPromptOptions()`, which exists only on
  command contexts. Do not present this report as the effective prompt.
- **Token figures are estimates, except where labelled usage-backed.**
  Character-derived figures use `ceil(chars / 4)` and are labelled
  `estimate`. `ctx.getContextUsage()` and the cache-hit percentage
  (`cacheRead / (input + cacheRead + cacheWrite)`, aggregated over
  assistant-message usage plus compaction / branch_summary entry usage on
  the current branch) come from real usage and
  are labelled `usage-backed`.
- **Conflict flags are heuristic only** — duplicate skill/tool/command
  names and multiple AGENTS-style files (AGENTS.md / CLAUDE.md / GEMINI.md).
  They are flagged, never resolved.
- **Read-only.** One command, no hooks, no footer replacement, no
  `appendEntry`, no session changes.

## Install

From a local checkout:

```bash
pi install /path/to/pi-context-inspect
```

Remove with `pi remove /path/to/pi-context-inspect`.

## Usage

In a TUI session:

```
/context
```

The report opens in a scrollable view: `j`/`k` or arrow keys scroll,
`q`, `Esc`, or `Enter` closes. In other UI modes the report is shown as a
notification; with no UI it is a no-op.

## Development

```bash
npm install
npm test          # node --experimental-strip-types test/core.test.ts
npm run typecheck # tsc --noEmit
```

Try it without installing:

```bash
pi-bolt -e ./src/index.ts -p "list files" --no-session
```

`src/core.ts` is pure (no pi imports, defensive `unknown` inputs) and is
unit-tested in `test/core.test.ts`; `src/index.ts` is a thin adapter that
collects data and displays the report.

## License

MIT — see [LICENSE](./LICENSE).
