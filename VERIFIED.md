# VERIFIED — pi-context-inspect

Run 2026-12-23. Commands were run from `/Users/david.guevara/Developer/pi/pi-context-inspect`
unless noted. No GitHub repo was created, no git init/push, and nothing was
installed into settings.

## 1. RED first — tests written before `src/core.ts` existed

`node --experimental-strip-types test/core.test.ts` failed to load:

```
Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/Users/david.guevara/Developer/pi/pi-context-inspect/src/core.ts' imported from /Users/david.guevara/Developer/pi/pi-context-inspect/test/core.test.ts
    at finalizeResolution (node:internal/modules/esm/resolve:272:11)
  code: 'ERR_MODULE_NOT_FOUND',
  url: 'file:///Users/david.guevara/Developer/pi/pi-context-inspect/src/core.ts'
```

`src/core.ts` was then implemented; the suite went green (see §3).

## 2. Install

```
$ timeout 120 npm install --ignore-scripts
added 122 packages, and audited 123 packages in 6s
2 moderate severity vulnerabilities
exit=0
```

## 3. Unit tests

```
$ npm test
ℹ tests 47
ℹ suites 12
ℹ pass 47
ℹ fail 0
```

Covers `estimateTokens` (empty, wrong types, delimiter strings, exact /
remainder lengths), `cacheHitPercent` (empty, wrong type, non-numeric
strings, zero denominator, hand-computed 300/(700+300+0) = 30, missing
fields), `aggregateCacheHitPercent`, `summarizeContextFiles`,
`summarizeSkills`, `isAgentsStyleFile`, `findConflicts` (duplicate skills,
multiple AGENTS-style files, duplicate tools/commands, no-conflict,
hostile input), `summarizeBranchEntries` (compaction with
`tokensBefore`/`fromHook`, branch_summary without `tokensBefore`, junk),
`summarizePromptOptions`, `summarizeTools`, `summarizeCommands`, and
`buildReport` (verbatim disclaimer, estimate vs usage-backed labelling,
hostile snapshots).

## 4. Typecheck

```
$ ./node_modules/.bin/tsc --noEmit
(no output)
tsc_exit=0
```

## 5. `pi-bolt -e` load

```
$ cd /tmp && timeout 45 pi-bolt -e /Users/david.guevara/Developer/pi/pi-context-inspect/src/index.ts -p "list files" --no-session --offline
`/private/tmp` contains:

**Files:**
- `FBDeviceControl_MobileDevice.txt` (0 bytes)
- `neon-agents.txt`
...
exit=0
```

The extension loaded (no extension error) and the prompt was answered by
the model. A follow-up `pi-bolt -e … -p "/context" --no-session --offline`
exited 0 with no output, as expected in print mode: the handler runs, but
with no UI it is a no-op. The interactive TUI scroll view (j/k, q/Esc/Enter)
was not exercised in a live terminal in this run.

## 6. Mutation check

Deliberately changed `estimateTokens` from `Math.ceil(text.length / 4)` to
`Math.ceil(text.length / 2)`:

```
✖ counts 4 chars as 1 token and 3 chars as 1 token
✖ counts 11 chars as 3 tokens (2 full groups + 1 remainder)
✖ counts 100 chars as 25 and 101 chars as 26
✖ treats delimiter characters as ordinary chars
✖ reports path, chars and estimate, skipping entries without a string path
✖ summarizes a compaction entry with tokensBefore and fromHook
ℹ tests 47
ℹ pass 41
ℹ fail 6
```

Restored `/ 4`; re-ran: `ℹ pass 47 / ℹ fail 0`. Read-only invariant check:
`grep -nE "setFooter|appendEntry|pi\.on\(|registerTool|registerShortcut|registerFlag" src/index.ts src/core.ts`
matched only a comment in `src/index.ts` documenting their absence.

## Not yet verified

- Live TUI `/context` scroll view and a smoke run showing a real
  `AGENTS.md` and a compaction entry (needs an interactive session).
- Install via `pi install <local path>` (parent handles repo + install).

## 7. Independent-review fix pass (2026-12-23)

Fixes for the 9 review findings (HIGH 1 empty `selectedTools`, MEDIUM 2
late custom-UI error, MEDIUM 3 pi-tui/pi-ai peers, MEDIUM 4 negative
range checks, MEDIUM 5 compaction/branch_summary usage in the cache-hit
aggregate, LOW 6 CR/LF sanitization, LOW 7 empty context-file paths,
LOW 8 single `modelDisplay`/`isRecord` in core, LOW 9 `AGENT.md` removed
from the AGENTS-style heuristic) plus the parent-directed `typescript`
devDependency bump `^5.5.0` → exact `7.1.2` (`@types/node` unchanged).
Tests were written first and failed RED against the old code (55 tests,
9 failing: the 8 new tests plus the extended `AGENT.md` rejection);
after the fixes all pass. New pure helper `branchUsages` (core.ts) was
added for MEDIUM 5 and unit-tested, including the aggregate
`450 / (850 + 450) = 34.6%`.

### TypeScript 7.1.2 bin finding

`npm install` (typescript 7.1.2) still ships a `tsc` bin:
`node_modules/typescript/package.json` `"bin": { "tsc": "./bin/tsc" }`
and `node_modules/.bin/tsc -> ../typescript/bin/tsc` (a Node script
importing `../lib/tsc.js`); there is no `tsgo` bin. The `typecheck`
script therefore stays `tsc --noEmit`.

### Unit tests

```
$ npm test
ℹ tests 57
ℹ suites 13
ℹ pass 57
ℹ fail 0
```

(Up from 47: +10 tests — empty `selectedTools` unit + buildReport,
empty context-file path, negative `tokensBefore` unit + buildReport,
negative contextUsage, negative snapshot cache-hit, CR/LF sanitization,
`branchUsages` x2.)

### Typecheck under TS 7.1.2

```
$ ./node_modules/.bin/tsc --noEmit
(no output)
tsc_exit=0
$ npm run typecheck
> tsc --noEmit
typecheck_exit=0
```

### `pi-bolt -e` load

```
$ timeout 45 pi-bolt -e ./src/index.ts -p "list files" --no-session --offline
In `/Users/david.guevara/Developer/pi/pi-context-inspect`:
- `.gitignore`
- `LICENSE`
- `package.json`
- `README.md`
- `src/`
- `test/`
...
exit=0
```

### Mutation spot-check (HIGH 1)

Temporarily restored `Array.isArray(options.selectedTools) &&
selectedTools.length > 0` in `summarizeTools`:

```
✖ treats an explicit empty selectedTools array as reported with no active tools
✖ shows every tool inactive and none active for an explicit empty selectedTools
ℹ tests 57
ℹ pass 55
ℹ fail 2
```

Restored `Array.isArray(options.selectedTools)`; re-ran: `ℹ pass 57 /
ℹ fail 0`. A second mutation (disabling the compaction/branch_summary
branch of `branchUsages`) failed only its new test (`ℹ pass 56 / ℹ fail
1`); restored, `ℹ pass 57 / ℹ fail 0`.
