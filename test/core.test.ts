import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	aggregateCacheHitPercent,
	branchUsages,
	buildReport,
	cacheHitPercent,
	estimateTokens,
	findConflicts,
	isAgentsStyleFile,
	summarizeBranchEntries,
	summarizeCommands,
	summarizeContextFiles,
	summarizePromptOptions,
	summarizeSkills,
	summarizeTools,
} from "../src/core.ts";

// Expected values below are hand-computed (different arithmetic from the
// implementation): e.g. a string of length L needs ceil(L / 4) groups of up
// to 4 chars; cache-hit is cacheRead as a share of all prompt tokens.

describe("estimateTokens", () => {
	it("returns 0 for empty string", () => {
		assert.equal(estimateTokens(""), 0);
	});

	it("returns 0 for wrong types (number, null, undefined, object, array, boolean)", () => {
		assert.equal(estimateTokens(42), 0);
		assert.equal(estimateTokens(null), 0);
		assert.equal(estimateTokens(undefined), 0);
		assert.equal(estimateTokens({}), 0);
		assert.equal(estimateTokens([]), 0);
		assert.equal(estimateTokens(true), 0);
	});

	it("counts 4 chars as 1 token and 3 chars as 1 token", () => {
		assert.equal(estimateTokens("abcd"), 1); // exactly one group of 4
		assert.equal(estimateTokens("abc"), 1); // one partial group rounds up
	});

	it("counts 11 chars as 3 tokens (2 full groups + 1 remainder)", () => {
		assert.equal(estimateTokens("hello world"), 3); // 11 = 2*4 + 3
	});

	it("counts 100 chars as 25 and 101 chars as 26", () => {
		assert.equal(estimateTokens("x".repeat(100)), 25); // 100 / 4 = 25 exactly
		assert.equal(estimateTokens("x".repeat(101)), 26); // 25 full groups + 1 char
	});

	it("treats delimiter characters as ordinary chars", () => {
		assert.equal(estimateTokens("a|b|c|d"), 2); // 7 chars -> 2 groups
		assert.equal(estimateTokens("----"), 1); // 4 chars -> 1 group
		assert.equal(estimateTokens("|"), 1); // 1 char -> 1 group
	});
});

describe("cacheHitPercent", () => {
	it("returns null for empty object (zero denominator)", () => {
		assert.equal(cacheHitPercent({}), null);
		assert.equal(cacheHitPercent({ input: 0, cacheRead: 0, cacheWrite: 0 }), null);
	});

	it("returns null for wrong types", () => {
		assert.equal(cacheHitPercent(null), null);
		assert.equal(cacheHitPercent(undefined), null);
		assert.equal(cacheHitPercent(42), null);
		assert.equal(cacheHitPercent("usage"), null);
		assert.equal(cacheHitPercent([]), null);
	});

	it("returns null when a present field is non-numeric", () => {
		assert.equal(cacheHitPercent({ cacheRead: "300", input: "700", cacheWrite: 0 }), null);
		assert.equal(cacheHitPercent({ cacheRead: 300, input: "700" }), null);
		assert.equal(cacheHitPercent({ cacheRead: Number.NaN, input: 100 }), null);
		assert.equal(cacheHitPercent({ cacheRead: -1, input: 100 }), null);
	});

	it("computes 300 / (700 + 300 + 0) = 30%", () => {
		// 300 is three-tenths of 1000.
		assert.equal(cacheHitPercent({ cacheRead: 300, input: 700, cacheWrite: 0 }), 30);
	});

	it("treats missing fields as 0 when the object is present", () => {
		assert.equal(cacheHitPercent({ cacheRead: 25, input: 75 }), 25); // no cacheWrite: 25/100
		assert.equal(cacheHitPercent({ cacheRead: 1, input: 3 }), 25); // 1/4
	});

	it("returns 0 (not null) when cacheRead is 0 but the denominator is positive", () => {
		assert.equal(cacheHitPercent({ cacheRead: 0, input: 100 }), 0);
	});
});

describe("aggregateCacheHitPercent", () => {
	it("returns null for empty / junk input", () => {
		assert.equal(aggregateCacheHitPercent([]), null);
		assert.equal(aggregateCacheHitPercent("junk"), null);
		assert.equal(aggregateCacheHitPercent(null), null);
		assert.equal(aggregateCacheHitPercent([null, 42]), null);
		assert.equal(aggregateCacheHitPercent([{ input: 0, cacheRead: 0, cacheWrite: 0 }]), null);
	});

	it("aggregates across usages: 400 / (800 + 400) = 33.3%", () => {
		// Totals: cacheRead 300+100=400, input 700+100=800 -> 400/1200 = 1/3.
		assert.equal(
			aggregateCacheHitPercent([
				{ cacheRead: 300, input: 700, cacheWrite: 0 },
				{ cacheRead: 100, input: 100, cacheWrite: 0 },
			]),
			33.3,
		);
	});

	it("skips junk entries and uses the valid ones", () => {
		assert.equal(aggregateCacheHitPercent([{ cacheRead: "x" }, { cacheRead: 50, input: 50 }]), 50);
	});
});

describe("branchUsages", () => {
	it("collects assistant-message usage plus compaction/branch_summary entry usage", () => {
		const assistant = { input: 700, cacheRead: 300, cacheWrite: 0 };
		const compaction = { input: 100, cacheRead: 100, cacheWrite: 0 };
		const branchSummary = { input: 50, cacheRead: 50, cacheWrite: 0 };
		const out = branchUsages([
			{ type: "message", message: { role: "assistant", usage: assistant } },
			{ type: "message", message: { role: "toolResult", usage: { input: 999 } } },
			{ type: "message", message: { role: "assistant" } },
			{ type: "compaction", usage: compaction },
			{ type: "branch_summary", usage: branchSummary },
			{ type: "compaction" },
			{ type: "message", message: { role: "user", usage: { input: 999 } } },
			"junk",
			null,
		]);
		assert.deepEqual(out, [assistant, compaction, branchSummary]);
		// Aggregate: cacheRead 450 / (850 + 450) = 34.6%
		assert.equal(aggregateCacheHitPercent(out), 34.6);
	});

	it("returns [] for non-arrays", () => {
		assert.deepEqual(branchUsages(null), []);
		assert.deepEqual(branchUsages("nope"), []);
		assert.deepEqual(branchUsages([]), []);
	});
});

describe("summarizeContextFiles", () => {
	it("returns [] for non-arrays and empty arrays", () => {
		assert.deepEqual(summarizeContextFiles([]), []);
		assert.deepEqual(summarizeContextFiles("nope"), []);
		assert.deepEqual(summarizeContextFiles(null), []);
	});

	it("reports path, chars and estimate, skipping entries without a string path", () => {
		const out = summarizeContextFiles([
			{ path: "AGENTS.md", content: "abcd" },
			{ path: "CLAUDE.md", content: "abcde" },
			{ path: 42, content: "x" },
			"junk",
			{ content: "no path" },
		]);
		assert.equal(out.length, 2);
		assert.deepEqual(out[0], { path: "AGENTS.md", chars: 4, estimate: 1 });
		assert.deepEqual(out[1], { path: "CLAUDE.md", chars: 5, estimate: 2 }); // 5 chars -> 2 groups
	});

	it("skips entries with an empty-string path", () => {
		const out = summarizeContextFiles([
			{ path: "", content: "abcd" },
			{ path: "X.md", content: "abcd" },
		]);
		assert.deepEqual(out, [{ path: "X.md", chars: 4, estimate: 1 }]);
	});

	it("keeps entries with missing or non-string content as zero chars", () => {
		assert.deepEqual(summarizeContextFiles([{ path: "X.md" }]), [{ path: "X.md", chars: 0, estimate: 0 }]);
		assert.deepEqual(summarizeContextFiles([{ path: "X.md", content: 123 }]), [
			{ path: "X.md", chars: 0, estimate: 0 },
		]);
	});
});

describe("summarizeSkills", () => {
	it("returns [] for junk input", () => {
		assert.deepEqual(summarizeSkills(null), []);
		assert.deepEqual(summarizeSkills("nope"), []);
	});

	it("preserves name, description, filePath and sourceInfo fields", () => {
		const out = summarizeSkills([
			{
				name: "pdf",
				description: "PDF work",
				filePath: "/skills/pdf/SKILL.md",
				sourceInfo: { path: "/skills/pdf/SKILL.md", source: "user", scope: "user", origin: "top-level" },
			},
		]);
		assert.equal(out.length, 1);
		assert.equal(out[0].name, "pdf");
		assert.equal(out[0].description, "PDF work");
		assert.equal(out[0].filePath, "/skills/pdf/SKILL.md");
		assert.equal(out[0].sourceInfo?.path, "/skills/pdf/SKILL.md");
		assert.equal(out[0].sourceInfo?.source, "user");
	});

	it("defaults missing fields and skips nameless entries", () => {
		const out = summarizeSkills([{ name: "s1" }, { description: "no name" }, null]);
		assert.equal(out.length, 1);
		assert.equal(out[0].description, "");
		assert.equal(out[0].filePath, "");
		assert.equal(out[0].sourceInfo, undefined);
	});
});

describe("isAgentsStyleFile", () => {
	it("matches AGENTS/CLAUDE/GEMINI basenames case-insensitively", () => {
		assert.equal(isAgentsStyleFile("AGENTS.md"), true);
		assert.equal(isAgentsStyleFile("/proj/CLAUDE.md"), true);
		assert.equal(isAgentsStyleFile("agents.md"), true);
		assert.equal(isAgentsStyleFile("GEMINI.md"), true);
	});

	it("rejects other files and wrong types", () => {
		assert.equal(isAgentsStyleFile("README.md"), false);
		assert.equal(isAgentsStyleFile("AGENTS.txt"), false);
		assert.equal(isAgentsStyleFile("AGENT.md"), false);
		assert.equal(isAgentsStyleFile("/x/agent.md"), false);
		assert.equal(isAgentsStyleFile(""), false);
		assert.equal(isAgentsStyleFile(42), false);
		assert.equal(isAgentsStyleFile(null), false);
	});
});

describe("findConflicts", () => {
	it("returns [] when there are no conflicts", () => {
		assert.deepEqual(
			findConflicts({
				contextFiles: [{ path: "AGENTS.md", content: "x" }],
				skills: [{ name: "a" }, { name: "b" }],
				tools: [{ name: "read" }, { name: "bash" }],
				commands: [{ name: "help" }, { name: "status" }],
			}),
			[],
		);
	});

	it("flags duplicate skill names", () => {
		const flags = findConflicts({ skills: [{ name: "dup" }, { name: "unique" }, { name: "dup" }] });
		assert.equal(flags.length, 1);
		assert.match(flags[0], /dup/);
		assert.match(flags[0], /skill/i);
	});

	it("flags multiple AGENTS-style files in one flag naming the paths", () => {
		const flags = findConflicts({
			contextFiles: [{ path: "AGENTS.md" }, { path: "notes/README.md" }, { path: "CLAUDE.md" }],
		});
		assert.equal(flags.length, 1);
		assert.match(flags[0], /AGENTS\.md/);
		assert.match(flags[0], /CLAUDE\.md/);
	});

	it("flags duplicate tool and command names", () => {
		const toolFlags = findConflicts({ tools: [{ name: "read" }, { name: "bash" }, { name: "read" }] });
		assert.equal(toolFlags.length, 1);
		assert.match(toolFlags[0], /read/);
		const cmdFlags = findConflicts({ commands: [{ name: "help" }, { name: "help" }] });
		assert.equal(cmdFlags.length, 1);
		assert.match(cmdFlags[0], /help/);
	});

	it("flags several kinds at once", () => {
		const flags = findConflicts({
			skills: [{ name: "dup" }, { name: "dup" }],
			tools: [{ name: "read" }, { name: "read" }],
		});
		assert.equal(flags.length, 2);
	});

	it("never throws on hostile input", () => {
		assert.deepEqual(findConflicts(null), []);
		assert.deepEqual(findConflicts(42), []);
		assert.deepEqual(findConflicts("x"), []);
		assert.deepEqual(findConflicts({ skills: "nope", tools: null, contextFiles: 42 }), []);
	});
});

describe("summarizeBranchEntries", () => {
	it("summarizes a compaction entry with tokensBefore and fromHook", () => {
		const out = summarizeBranchEntries([
			{ type: "compaction", summary: "12345678", tokensBefore: 1234, fromHook: true },
		]);
		assert.equal(out.length, 1);
		assert.equal(out[0].type, "compaction");
		assert.equal(out[0].summaryChars, 8);
		assert.equal(out[0].estimate, 2); // 8 chars -> 2 groups
		assert.equal(out[0].tokensBefore, 1234);
		assert.equal(out[0].fromHook, true);
	});

	it("summarizes a branch_summary without tokensBefore", () => {
		const out = summarizeBranchEntries([{ type: "branch_summary", summary: "abcd", fromHook: false }]);
		assert.equal(out.length, 1);
		assert.equal(out[0].type, "branch_summary");
		assert.equal(out[0].summaryChars, 4);
		assert.equal(out[0].tokensBefore, undefined);
		assert.equal(out[0].fromHook, false);
	});

	it("ignores junk entries and coerces hostile fields", () => {
		const out = summarizeBranchEntries([
			{ type: "message", message: {} },
			null,
			42,
			{ type: "compaction", summary: 123, tokensBefore: "lots", fromHook: "yes" },
		]);
		assert.equal(out.length, 1);
		assert.equal(out[0].summaryChars, 0);
		assert.equal(out[0].estimate, 0);
		assert.equal(out[0].tokensBefore, undefined);
		assert.equal(out[0].fromHook, undefined);
	});

	it("returns [] for non-arrays", () => {
		assert.deepEqual(summarizeBranchEntries(null), []);
		assert.deepEqual(summarizeBranchEntries("nope"), []);
	});

	it("reports a negative tokensBefore as undefined", () => {
		const out = summarizeBranchEntries([{ type: "compaction", summary: "abcd", tokensBefore: -5, fromHook: true }]);
		assert.equal(out.length, 1);
		assert.equal(out[0].tokensBefore, undefined);
		assert.equal(out[0].fromHook, true);
	});
});

describe("summarizePromptOptions", () => {
	it("defaults when options are missing", () => {
		const out = summarizePromptOptions(undefined);
		assert.equal(out.customPrompt, false);
		assert.equal(out.forceSystemPrompt, false);
		assert.equal(out.selectedTools, undefined);
		assert.deepEqual(out.toolSnippetNames, []);
		assert.deepEqual(out.sections, []);
	});

	it("summarizes presence, selections, snippets, guidelines and sections", () => {
		const out = summarizePromptOptions({
			customPrompt: "abcd",
			selectedTools: ["read", "bash"],
			hiddenTools: ["grep"],
			toolSnippets: { read: "r" },
			toolGuidelines: { read: ["g"] },
			promptGuidelines: ["pg"],
			sections: { model: "m" },
			appendSystemPrompt: "xy",
		});
		assert.equal(out.customPrompt, true);
		assert.equal(out.forceSystemPrompt, false);
		assert.deepEqual(out.selectedTools, ["read", "bash"]);
		assert.deepEqual(out.hiddenTools, ["grep"]);
		assert.deepEqual(out.toolSnippetNames, ["read"]);
		assert.deepEqual(out.toolGuidelineNames, ["read"]);
		assert.deepEqual(out.promptGuidelines, ["pg"]);
		assert.deepEqual(out.sections, ["model"]);
		assert.equal(out.appendSystemPromptChars, 2);
	});

	it("treats wrong-typed fields defensively", () => {
		const out = summarizePromptOptions({ selectedTools: "read", toolSnippets: [], sections: null });
		assert.equal(out.selectedTools, undefined);
		assert.deepEqual(out.toolSnippetNames, []);
		assert.deepEqual(out.sections, []);
	});
});

describe("summarizeTools", () => {
	const tools = [
		{ name: "read", description: "Read files", exposure: "direct", sourceInfo: { path: "builtin:read", source: "builtin" } },
		{ name: "bash", description: "Run commands", exposure: "direct", sourceInfo: { path: "builtin:bash", source: "builtin" } },
		{ name: "grep", description: "Search", exposure: "direct", sourceInfo: { path: "builtin:grep", source: "builtin" } },
	];

	it("marks active tools from a non-empty selectedTools and lists hidden separately", () => {
		const out = summarizeTools(tools, { selectedTools: ["read", "bash"], hiddenTools: ["grep"] });
		assert.equal(out.selectedToolsReported, true);
		assert.deepEqual(
			out.tools.map((t) => [t.name, t.active, t.hidden]),
			[
				["read", true, false],
				["bash", true, false],
				["grep", false, true],
			],
		);
		assert.equal(out.tools[0].sourceInfo?.path, "builtin:read");
	});

	it("treats all tools as active when selectedTools is undefined or wrong-typed", () => {
		for (const selectedTools of [undefined, "read"]) {
			const out = summarizeTools(tools, { selectedTools });
			assert.equal(out.selectedToolsReported, false);
			assert.ok(out.tools.every((t) => t.active));
		}
	});

	it("treats an explicit empty selectedTools array as reported with no active tools", () => {
		const out = summarizeTools(tools, { selectedTools: [] });
		assert.equal(out.selectedToolsReported, true);
		assert.deepEqual(out.selectedTools, []);
		assert.equal(out.tools.length, 3);
		assert.ok(out.tools.every((t) => !t.active));
	});

	it("skips nameless entries", () => {
		assert.equal(summarizeTools([{ description: "no name" }, null, tools[0]], {}).tools.length, 1);
	});
});

describe("summarizeCommands", () => {
	it("preserves name, source and sourceInfo path, skipping nameless entries", () => {
		const out = summarizeCommands([
			{ name: "context", source: "extension", sourceInfo: { path: "/ext/context.ts" } },
			{ description: "no name" },
			"junk",
		]);
		assert.equal(out.length, 1);
		assert.equal(out[0].name, "context");
		assert.equal(out[0].source, "extension");
		assert.equal(out[0].sourceInfo?.path, "/ext/context.ts");
	});
});

describe("buildReport", () => {
	const snapshot = {
		model: "testprov/test-model",
		cwd: "/tmp/work",
		contextUsage: { tokens: 123, contextWindow: 1000, percent: 12.3 },
		cacheHitPercent: 30,
		promptOptions: {
			selectedTools: ["read", "bash"],
			hiddenTools: [],
			toolSnippets: { read: "Read files" },
			toolGuidelines: {},
			promptGuidelines: [],
			sections: { model: "m" },
			appendSystemPrompt: "",
			customPrompt: undefined,
		},
		contextFiles: [{ path: "AGENTS.md", content: "abcd" }],
		skills: [
			{
				name: "pdf",
				description: "PDF work",
				filePath: "/skills/pdf/SKILL.md",
				sourceInfo: { path: "/skills/pdf/SKILL.md", source: "user", scope: "user", origin: "top-level" },
			},
		],
		tools: [{ name: "read", description: "Read files", exposure: "direct", sourceInfo: { path: "builtin:read", source: "builtin" } }],
		commands: [{ name: "context", source: "extension", sourceInfo: { path: "/ext/context.ts" } }],
		branchEntries: [{ type: "compaction", summary: "12345678", tokensBefore: 1234, fromHook: true }],
		errors: [],
	};

	it("contains the base-inputs disclaimer verbatim", () => {
		const report = buildReport(snapshot);
		assert.match(
			report,
			/base prompt inputs — excludes per-turn before_agent_start, context\/context_with_system, and before_provider_request changes/,
		);
	});

	it("shows context files, skills, tools, commands and branch entries", () => {
		const report = buildReport(snapshot);
		assert.match(report, /AGENTS\.md/);
		assert.match(report, /pdf/);
		assert.match(report, /\/skills\/pdf\/SKILL\.md/);
		assert.match(report, /read/);
		assert.match(report, /context/);
		assert.match(report, /compaction/);
		assert.match(report, /1234/); // tokensBefore, usage-backed
	});

	it("labels estimates and usage-backed numbers distinctly", () => {
		const report = buildReport(snapshot);
		assert.match(report, /estimate/);
		assert.match(report, /usage-backed/);
		assert.match(report, /cache-hit/i);
		assert.match(report, /30/);
		assert.match(report, /\/tmp\/work/);
		assert.match(report, /testprov\/test-model/);
	});

	it("reports no conflicts for a clean snapshot", () => {
		assert.match(buildReport(snapshot), /none detected/);
	});

	it("surfaces conflicts when present", () => {
		const dup = { ...snapshot, skills: [{ name: "dup" }, { name: "dup" }] };
		assert.match(buildReport(dup), /dup/);
	});

	it("never throws on hostile snapshots and still returns a disclaimer", () => {
		for (const bad of [null, 42, "junk", {}, { contextFiles: "nope", skills: 42, tools: null }]) {
			const report = buildReport(bad);
			assert.equal(typeof report, "string");
			assert.match(report, /base prompt inputs/);
		}
	});

	it("shows n/a for cache-hit when unavailable", () => {
		assert.match(buildReport({ ...snapshot, cacheHitPercent: null }), /n\/a/);
	});

	it("shows every tool inactive and none active for an explicit empty selectedTools", () => {
		const emptySel = {
			...snapshot,
			promptOptions: { ...snapshot.promptOptions, selectedTools: [] },
			tools: [
				{ name: "read", description: "Read files", exposure: "direct" },
				{ name: "bash", description: "Run commands", exposure: "direct" },
			],
		};
		const report = buildReport(emptySel);
		assert.match(report, /selectedTools: \(empty\)/);
		assert.doesNotMatch(report, /selectedTools not reported/);
		const activeSection = report.slice(report.indexOf("  active:"), report.indexOf("  inactive:"));
		assert.match(activeSection, /\(none\)/);
		assert.doesNotMatch(activeSection, /- (read|bash)/);
		const inactiveSection = report.slice(report.indexOf("  inactive:"), report.indexOf("\n\nCommands"));
		assert.match(inactiveSection, /- read/);
		assert.match(inactiveSection, /- bash/);
	});

	it("renders negative contextUsage tokens/window/percent as n/a", () => {
		const report = buildReport({ ...snapshot, contextUsage: { tokens: -1, contextWindow: -100, percent: -5 } });
		assert.match(report, /context usage \(usage-backed, from ctx\.getContextUsage\(\)\): n\/a tokens \/ n\/a window \(n\/a\)/);
	});

	it("renders a negative snapshot cacheHitPercent as n/a", () => {
		const report = buildReport({ ...snapshot, cacheHitPercent: -1 });
		assert.match(report, /cache-hit % \(branch aggregate, usage-backed\): n\/a/);
	});

	it("renders a negative tokensBefore as n/a", () => {
		const report = buildReport({ ...snapshot, branchEntries: [{ type: "compaction", summary: "abcd", tokensBefore: -9 }] });
		assert.match(report, /tokensBefore n\/a/);
	});

	it("escapes embedded CR/LF in single-line report fields", () => {
		const hostile = {
			...snapshot,
			contextFiles: [{ path: "x\ninjected.md", content: "abcd" }],
			skills: [{ name: "s\n1", description: "desc\rinjected", filePath: "/p/SKILL.md" }],
			tools: [{ name: "read\nFAKE-LINE: injected", description: "d\ninjected", exposure: "direct" }],
			commands: [{ name: "cmd\n1", source: "ext" }],
			errors: ["boom\ninjected"],
		};
		const report = buildReport(hostile);
		assert.ok(!report.includes("\ninjected"), "raw LF must not start a new report line");
		assert.ok(!report.includes("\rinjected"), "raw CR must not start a new report line");
		assert.ok(!report.includes("\nFAKE-LINE"), "tool name must not inject a report line");
		assert.match(report, /x\\ninjected\.md/);
		assert.match(report, /desc\\rinjected/);
		assert.match(report, /read\\nFAKE-LINE/);
	});
});
