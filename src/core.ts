/**
 * pi-context-inspect — pure core.
 *
 * No imports from pi packages. Every function takes `unknown` / defensive
 * inputs and never throws on hostile input (wrong types, missing fields,
 * non-numeric values, delimiters, empty values).
 *
 * Token figures here are estimates: ceil(chars / 4), always labelled
 * "estimate" by the caller. Usage-backed numbers (ctx.getContextUsage(),
 * cache-hit from real usage) are computed only from real usage fields.
 */

// ---------------------------------------------------------------------------
// Defensive helpers
// ---------------------------------------------------------------------------

export function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Finite, non-negative number or undefined (rejects negatives, NaN, Infinity, wrong types). */
function nonNegativeNumber(v: unknown): number | undefined {
	return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
}

/** Escape CR/LF so a value cannot inject a fake line into a single-line report field. */
function sanitizeLine(v: string): string {
	return v.replaceAll("\r", "\\r").replaceAll("\n", "\\n");
}

function sanitizeList(v: string[]): string {
	return v.map(sanitizeLine).join(", ");
}

function str(v: unknown): string | undefined {
	return typeof v === "string" ? v : undefined;
}

function strArray(v: unknown): string[] {
	if (!Array.isArray(v)) return [];
	const out: string[] = [];
	for (const item of v) if (typeof item === "string") out.push(item);
	return out;
}

function recordKeys(v: unknown): string[] {
	return isRecord(v) ? Object.keys(v) : [];
}

/** A usage field: missing (undefined) counts as 0; a present value must be a finite, non-negative number. */
function usageField(record: Record<string, unknown>, key: string): number | null {
	const v = record[key];
	if (v === undefined) return 0;
	if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
	return null;
}

function round1(n: number): number {
	return Math.round(n * 10) / 10;
}

// ---------------------------------------------------------------------------
// Estimates and cache-hit
// ---------------------------------------------------------------------------

/** Estimated tokens for a string: ceil(chars / 4). Non-strings and empty strings give 0. */
export function estimateTokens(text: unknown): number {
	if (typeof text !== "string" || text.length === 0) return 0;
	return Math.ceil(text.length / 4);
}

/**
 * Cache-hit percentage from a single usage-like object:
 * cacheRead / (input + cacheRead + cacheWrite) * 100.
 *
 * Missing fields count as 0 only when the value is an object. A present
 * field that is not a finite, non-negative number makes the result null,
 * as does a non-object input or a zero denominator. Rounded to 1 decimal.
 */
export function cacheHitPercent(usage: unknown): number | null {
	if (!isRecord(usage)) return null;
	const input = usageField(usage, "input");
	const cacheRead = usageField(usage, "cacheRead");
	const cacheWrite = usageField(usage, "cacheWrite");
	if (input === null || cacheRead === null || cacheWrite === null) return null;
	const denominator = input + cacheRead + cacheWrite;
	if (denominator === 0) return null;
	return round1((cacheRead / denominator) * 100);
}

/**
 * Cache-hit percentage aggregated over many usage-like objects (e.g. all
 * assistant-message usages on the current branch). Entries that are not
 * objects or carry an invalid present field are skipped. Returns null when
 * no valid entry contributes or the aggregated denominator is 0.
 */
export function aggregateCacheHitPercent(usages: unknown): number | null {
	if (!Array.isArray(usages)) return null;
	let input = 0;
	let cacheRead = 0;
	let cacheWrite = 0;
	let valid = 0;
	for (const entry of usages) {
		if (!isRecord(entry)) continue;
		const i = usageField(entry, "input");
		const cr = usageField(entry, "cacheRead");
		const cw = usageField(entry, "cacheWrite");
		if (i === null || cr === null || cw === null) continue;
		input += i;
		cacheRead += cr;
		cacheWrite += cw;
		valid++;
	}
	if (valid === 0) return null;
	const denominator = input + cacheRead + cacheWrite;
	if (denominator === 0) return null;
	return round1((cacheRead / denominator) * 100);
}

/**
 * Usage objects contributing to the branch cache-hit aggregate: assistant
 * message usages, plus top-level `usage` on compaction and branch_summary
 * entries (matching pi-token-footer's accounting). Non-array input, junk
 * entries, and missing usages are skipped. Defensive; never throws.
 */
export function branchUsages(entries: unknown): unknown[] {
	if (!Array.isArray(entries)) return [];
	const usages: unknown[] = [];
	for (const entry of entries) {
		if (!isRecord(entry)) continue;
		if (entry.type === "message" && isRecord(entry.message)) {
			if (entry.message.role === "assistant" && entry.message.usage !== undefined) {
				usages.push(entry.message.usage);
			}
		} else if ((entry.type === "compaction" || entry.type === "branch_summary") && entry.usage !== undefined) {
			usages.push(entry.usage);
		}
	}
	return usages;
}

// ---------------------------------------------------------------------------
// Summaries of the base prompt inputs
// ---------------------------------------------------------------------------

export interface SourceInfoSummary {
	path?: string;
	source?: string;
	scope?: string;
	origin?: string;
}

function normalizeSourceInfo(v: unknown): SourceInfoSummary | undefined {
	if (!isRecord(v)) return undefined;
	const out: SourceInfoSummary = {};
	const path = str(v.path);
	if (path !== undefined) out.path = path;
	const source = str(v.source);
	if (source !== undefined) out.source = source;
	const scope = str(v.scope);
	if (scope !== undefined) out.scope = scope;
	const origin = str(v.origin);
	if (origin !== undefined) out.origin = origin;
	return Object.keys(out).length > 0 ? out : undefined;
}

export interface ContextFileSummary {
	path: string;
	chars: number;
	estimate: number;
}

/** Context files: keeps entries with a string path; non-string content counts as 0 chars. */
export function summarizeContextFiles(files: unknown): ContextFileSummary[] {
	if (!Array.isArray(files)) return [];
	const out: ContextFileSummary[] = [];
	for (const file of files) {
		if (!isRecord(file)) continue;
		const path = str(file.path);
		if (path === undefined || path.length === 0) continue;
		const content = str(file.content) ?? "";
		out.push({ path, chars: content.length, estimate: estimateTokens(content) });
	}
	return out;
}

export interface SkillSummary {
	name: string;
	description: string;
	filePath: string;
	sourceInfo?: SourceInfoSummary;
}

/** Skills: skips entries without a non-empty string name; missing text fields become "". */
export function summarizeSkills(skills: unknown): SkillSummary[] {
	if (!Array.isArray(skills)) return [];
	const out: SkillSummary[] = [];
	for (const skill of skills) {
		if (!isRecord(skill)) continue;
		const name = str(skill.name);
		if (name === undefined || name.length === 0) continue;
		out.push({
			name,
			description: str(skill.description) ?? "",
			filePath: str(skill.filePath) ?? "",
			sourceInfo: normalizeSourceInfo(skill.sourceInfo),
		});
	}
	return out;
}

export interface PromptOptionsSummary {
	customPrompt: boolean;
	customPromptChars: number;
	forceSystemPrompt: boolean;
	forceSystemPromptChars: number;
	selectedTools?: string[];
	hiddenTools: string[];
	toolSnippetNames: string[];
	toolGuidelineNames: string[];
	promptGuidelines: string[];
	sections: string[];
	appendSystemPromptChars: number;
}

/**
 * Presence summary of a BuildSystemPromptOptions-like value.
 * `selectedTools` is undefined when it was not an array at all (not reported);
 * an empty array stays an empty array.
 */
export function summarizePromptOptions(options: unknown): PromptOptionsSummary {
	const rec = isRecord(options) ? options : {};
	const customPrompt = str(rec.customPrompt);
	const forceSystemPrompt = str(rec.forceSystemPrompt);
	const appendSystemPrompt = str(rec.appendSystemPrompt);
	return {
		customPrompt: customPrompt !== undefined,
		customPromptChars: customPrompt?.length ?? 0,
		forceSystemPrompt: forceSystemPrompt !== undefined,
		forceSystemPromptChars: forceSystemPrompt?.length ?? 0,
		selectedTools: Array.isArray(rec.selectedTools) ? strArray(rec.selectedTools) : undefined,
		hiddenTools: strArray(rec.hiddenTools),
		toolSnippetNames: recordKeys(rec.toolSnippets),
		toolGuidelineNames: recordKeys(rec.toolGuidelines),
		promptGuidelines: strArray(rec.promptGuidelines),
		sections: recordKeys(rec.sections),
		appendSystemPromptChars: appendSystemPrompt?.length ?? 0,
	};
}

export interface ToolSummary {
	name: string;
	description: string;
	exposure?: string;
	sourceInfo?: SourceInfoSummary;
	active: boolean;
	hidden: boolean;
}

export interface ToolPartition {
	tools: ToolSummary[];
	selectedToolsReported: boolean;
	selectedTools: string[];
	hiddenTools: string[];
}

/**
 * Partition tools into active/inactive. Presence is `Array.isArray(selectedTools)`:
 * when it is an array (including an explicit empty array), a tool is active
 * iff its name is listed. Otherwise (undefined or wrong-typed) all tools are
 * treated as active and `selectedToolsReported` is false. `hidden` is
 * reported separately and does
 * not change `active`.
 */
export function summarizeTools(
	tools: unknown,
	options: { selectedTools?: unknown; hiddenTools?: unknown } = {},
): ToolPartition {
	const selectedTools = strArray(options.selectedTools);
	const reported = Array.isArray(options.selectedTools);
	const selectedSet = new Set(selectedTools);
	const hiddenTools = strArray(options.hiddenTools);
	const hiddenSet = new Set(hiddenTools);
	const out: ToolSummary[] = [];
	if (Array.isArray(tools)) {
		for (const tool of tools) {
			if (!isRecord(tool)) continue;
			const name = str(tool.name);
			if (name === undefined || name.length === 0) continue;
			out.push({
				name,
				description: str(tool.description) ?? "",
				exposure: str(tool.exposure),
				sourceInfo: normalizeSourceInfo(tool.sourceInfo),
				active: reported ? selectedSet.has(name) : true,
				hidden: hiddenSet.has(name),
			});
		}
	}
	return { tools: out, selectedToolsReported: reported, selectedTools, hiddenTools };
}

export interface CommandSummary {
	name: string;
	description?: string;
	source?: string;
	sourceInfo?: SourceInfoSummary;
}

/** Slash commands: skips entries without a non-empty string name. */
export function summarizeCommands(commands: unknown): CommandSummary[] {
	if (!Array.isArray(commands)) return [];
	const out: CommandSummary[] = [];
	for (const command of commands) {
		if (!isRecord(command)) continue;
		const name = str(command.name);
		if (name === undefined || name.length === 0) continue;
		out.push({
			name,
			description: str(command.description),
			source: str(command.source),
			sourceInfo: normalizeSourceInfo(command.sourceInfo),
		});
	}
	return out;
}

// ---------------------------------------------------------------------------
// Conflicts (heuristic only — flagged, never resolved)
// ---------------------------------------------------------------------------

/** Heuristic: AGENTS.md / CLAUDE.md / GEMINI.md basenames, any case. */
export function isAgentsStyleFile(path: unknown): boolean {
	if (typeof path !== "string" || path.length === 0) return false;
	const base = path.split(/[\\/]/).pop() ?? "";
	const lower = base.toLowerCase();
	return lower === "agents.md" || lower === "claude.md" || lower === "gemini.md";
}

function duplicateFlags(kind: string, items: unknown, key: string): string[] {
	if (!Array.isArray(items)) return [];
	const counts = new Map<string, number>();
	const order: string[] = [];
	for (const item of items) {
		if (!isRecord(item)) continue;
		const name = str(item[key]);
		if (name === undefined || name.length === 0) continue;
		if (!counts.has(name)) order.push(name);
		counts.set(name, (counts.get(name) ?? 0) + 1);
	}
	const flags: string[] = [];
	for (const name of order) {
		const count = counts.get(name) ?? 0;
		if (count > 1) flags.push(`duplicate ${kind} name: "${name}" (${count} occurrences)`);
	}
	return flags;
}

/**
 * Heuristic conflict flags from a snapshot-like object with optional
 * `contextFiles`, `skills`, `tools`, and `commands` arrays: duplicate skill
 * names, multiple AGENTS-style context files, duplicate tool names, and
 * duplicate command names. Returns flag strings; never throws.
 */
export function findConflicts(input: unknown): string[] {
	if (!isRecord(input)) return [];
	const flags: string[] = [];
	if (Array.isArray(input.contextFiles)) {
		const agentsStyle: string[] = [];
		for (const file of input.contextFiles) {
			if (!isRecord(file)) continue;
			const path = str(file.path);
			if (path !== undefined && isAgentsStyleFile(path)) agentsStyle.push(path);
		}
		if (agentsStyle.length > 1) {
			flags.push(`multiple AGENTS-style context files: ${agentsStyle.join(", ")}`);
		}
	}
	flags.push(...duplicateFlags("skill", input.skills, "name"));
	flags.push(...duplicateFlags("tool", input.tools, "name"));
	flags.push(...duplicateFlags("command", input.commands, "name"));
	return flags;
}

// ---------------------------------------------------------------------------
// Branch entries (compaction / branch_summary)
// ---------------------------------------------------------------------------

export interface BranchEntrySummary {
	type: "compaction" | "branch_summary";
	summaryChars: number;
	estimate: number;
	tokensBefore?: number;
	fromHook?: boolean;
}

/**
 * Summarize compaction and branch_summary entries only; all other entries
 * (and junk) are ignored. Non-string summaries count as 0 chars; a
 * `tokensBefore` that is not a finite number and a `fromHook` that is not a
 * boolean are reported as undefined.
 */
export function summarizeBranchEntries(entries: unknown): BranchEntrySummary[] {
	if (!Array.isArray(entries)) return [];
	const out: BranchEntrySummary[] = [];
	for (const entry of entries) {
		if (!isRecord(entry)) continue;
		if (entry.type !== "compaction" && entry.type !== "branch_summary") continue;
		const summary = str(entry.summary) ?? "";
		out.push({
			type: entry.type,
			summaryChars: summary.length,
			estimate: estimateTokens(summary),
			tokensBefore: nonNegativeNumber(entry.tokensBefore),
			fromHook: typeof entry.fromHook === "boolean" ? entry.fromHook : undefined,
		});
	}
	return out;
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

export interface ContextSnapshot {
	model?: unknown;
	cwd?: unknown;
	contextUsage?: unknown;
	cacheHitPercent?: unknown;
	promptOptions?: unknown;
	contextFiles?: unknown;
	skills?: unknown;
	tools?: unknown;
	commands?: unknown;
	branchEntries?: unknown;
	conflicts?: unknown;
	errors?: unknown;
}

const DISCLAIMER =
	"base prompt inputs — excludes per-turn before_agent_start, context/context_with_system, and before_provider_request changes";

function charsEstimate(chars: number): number {
	return chars === 0 ? 0 : Math.ceil(chars / 4);
}

export function modelDisplay(model: unknown): string {
	if (typeof model === "string" && model.length > 0) return sanitizeLine(model);
	if (isRecord(model)) {
		const id = str(model.id);
		const provider = str(model.provider);
		const name = str(model.name);
		if (id !== undefined) {
			const base = provider !== undefined ? `${sanitizeLine(provider)}/${sanitizeLine(id)}` : sanitizeLine(id);
			return name !== undefined && name !== id ? `${base} (${sanitizeLine(name)})` : base;
		}
		if (name !== undefined) return sanitizeLine(name);
	}
	return "n/a";
}

function sourceInfoLine(sourceInfo: SourceInfoSummary | undefined): string {
	if (sourceInfo === undefined) return "";
	const parts: string[] = [];
	if (sourceInfo.source !== undefined) parts.push(sanitizeLine(sourceInfo.source));
	if (sourceInfo.scope !== undefined) parts.push(sanitizeLine(sourceInfo.scope));
	if (sourceInfo.origin !== undefined) parts.push(sanitizeLine(sourceInfo.origin));
	let line = "";
	if (parts.length > 0) line += ` [${parts.join(" / ")}]`;
	if (sourceInfo.path !== undefined) line += ` path=${sanitizeLine(sourceInfo.path)}`;
	return line;
}

/**
 * Build the plain-text /context report from a snapshot assembled by the
 * adapter. Never throws: hostile snapshots yield a disclaimer-led report
 * with empty sections.
 */
export function buildReport(snapshot: unknown): string {
	try {
		const snap = isRecord(snapshot) ? snapshot : {};
		const lines: string[] = [];
		lines.push("/context — base prompt inputs");
		lines.push(DISCLAIMER);
		lines.push("Token figures are estimates (chars/4) unless labelled usage-backed.");
		lines.push("");

		lines.push("Model / cwd");
		lines.push(`  model: ${modelDisplay(snap.model)}`);
		lines.push(`  cwd: ${typeof snap.cwd === "string" && snap.cwd.length > 0 ? sanitizeLine(snap.cwd) : "n/a"}`);
		if (isRecord(snap.contextUsage)) {
			const tokensVal = nonNegativeNumber(snap.contextUsage.tokens);
			const tokens = tokensVal === undefined ? "n/a" : String(tokensVal);
			const windowVal = nonNegativeNumber(snap.contextUsage.contextWindow);
			const window = windowVal === undefined ? "n/a" : String(windowVal);
			const percentVal = nonNegativeNumber(snap.contextUsage.percent);
			const percent = percentVal === undefined ? "n/a" : `${percentVal}%`;
			lines.push(`  context usage (usage-backed, from ctx.getContextUsage()): ${tokens} tokens / ${window} window (${percent})`);
		} else {
			lines.push("  context usage (usage-backed, from ctx.getContextUsage()): n/a");
		}
		const cacheHitVal = nonNegativeNumber(snap.cacheHitPercent);
		lines.push(
			cacheHitVal === undefined
				? "  cache-hit % (branch aggregate, usage-backed): n/a"
				: `  cache-hit % (branch aggregate, usage-backed): ${cacheHitVal.toFixed(1)}%`,
		);
		lines.push("");

		lines.push("Prompt inputs (base)");
		const po = summarizePromptOptions(snap.promptOptions);
		lines.push(
			po.customPrompt
				? `  customPrompt: present (${po.customPromptChars} chars, ~${charsEstimate(po.customPromptChars)} token estimate)`
				: "  customPrompt: absent",
		);
		lines.push(
			po.forceSystemPrompt
				? `  forceSystemPrompt: present (${po.forceSystemPromptChars} chars, ~${charsEstimate(po.forceSystemPromptChars)} token estimate)`
				: "  forceSystemPrompt: absent",
		);
		lines.push(
			`  appendSystemPrompt: ${po.appendSystemPromptChars} chars, ~${charsEstimate(po.appendSystemPromptChars)} token estimate`,
		);
		lines.push(
			`  selectedTools: ${
				po.selectedTools === undefined ? "(not reported)" : po.selectedTools.length > 0 ? sanitizeList(po.selectedTools) : "(empty)"
			}`,
		);
		lines.push(`  hiddenTools: ${po.hiddenTools.length > 0 ? sanitizeList(po.hiddenTools) : "(none)"}`);
		lines.push(`  toolSnippets: ${po.toolSnippetNames.length > 0 ? sanitizeList(po.toolSnippetNames) : "(none)"}`);
		lines.push(`  toolGuidelines: ${po.toolGuidelineNames.length > 0 ? sanitizeList(po.toolGuidelineNames) : "(none)"}`);
		lines.push(`  promptGuidelines: ${po.promptGuidelines.length} (${po.promptGuidelines.length > 0 ? po.promptGuidelines.map(sanitizeLine).join("; ") : "(none)"})`);
		lines.push(`  sections: ${po.sections.length > 0 ? sanitizeList(po.sections) : "(none)"}`);
		lines.push("");

		lines.push("Context files");
		const contextFiles = summarizeContextFiles(snap.contextFiles);
		if (contextFiles.length === 0) lines.push("  (none)");
		for (const file of contextFiles) {
			lines.push(`  - ${sanitizeLine(file.path)} (${file.chars} chars, ~${file.estimate} token estimate)`);
		}
		lines.push("");

		lines.push("Skills");
		const skills = summarizeSkills(snap.skills);
		if (skills.length === 0) lines.push("  (none)");
		for (const skill of skills) {
			lines.push(`  - ${sanitizeLine(skill.name)} — ${sanitizeLine(skill.description)} — ${sanitizeLine(skill.filePath)}${sourceInfoLine(skill.sourceInfo)}`);
		}
		lines.push("");

		lines.push("Tools");
		const poRecord = isRecord(snap.promptOptions) ? snap.promptOptions : {};
		const partition = summarizeTools(snap.tools, {
			selectedTools: poRecord.selectedTools,
			hiddenTools: poRecord.hiddenTools,
		});
		if (!partition.selectedToolsReported) {
			lines.push("  selectedTools not reported — treating all tools as active");
		}
		const active = partition.tools.filter((t) => t.active);
		const inactive = partition.tools.filter((t) => !t.active);
		lines.push("  active:");
		if (active.length === 0) lines.push("    (none)");
		for (const tool of active) {
			lines.push(
				`    - ${sanitizeLine(tool.name)} (${tool.exposure === undefined ? "?" : sanitizeLine(tool.exposure)})${tool.hidden ? " [hidden]" : ""}${tool.description ? ` — ${sanitizeLine(tool.description)}` : ""}${sourceInfoLine(tool.sourceInfo)}`,
			);
		}
		lines.push("  inactive:");
		if (inactive.length === 0) lines.push("    (none)");
		for (const tool of inactive) {
			lines.push(
				`    - ${sanitizeLine(tool.name)} (${tool.exposure === undefined ? "?" : sanitizeLine(tool.exposure)})${tool.hidden ? " [hidden]" : ""}${tool.description ? ` — ${sanitizeLine(tool.description)}` : ""}${sourceInfoLine(tool.sourceInfo)}`,
			);
		}
		lines.push("");

		lines.push("Commands");
		const commands = summarizeCommands(snap.commands);
		if (commands.length === 0) lines.push("  (none)");
		for (const command of commands) {
			lines.push(
				`  - ${sanitizeLine(command.name)} (${command.source === undefined ? "?" : sanitizeLine(command.source)})${command.description ? ` — ${sanitizeLine(command.description)}` : ""}${sourceInfoLine(command.sourceInfo)}`,
			);
		}
		lines.push("");

		lines.push("Branch entries (compaction / branch_summary)");
		const branchEntries = summarizeBranchEntries(snap.branchEntries);
		if (branchEntries.length === 0) lines.push("  (none)");
		for (const entry of branchEntries) {
			lines.push(
				`  - ${entry.type}: summary ${entry.summaryChars} chars (~${entry.estimate} token estimate), tokensBefore ${
					entry.tokensBefore ?? "n/a"
				}, fromHook ${entry.fromHook === undefined ? "n/a" : String(entry.fromHook)}`,
			);
		}
		lines.push("");

		const providedConflicts = Array.isArray(snap.conflicts) ? strArray(snap.conflicts) : [];
		const conflicts =
			providedConflicts.length > 0
				? providedConflicts
				: findConflicts({
						contextFiles: snap.contextFiles,
						skills: snap.skills,
						tools: snap.tools,
						commands: snap.commands,
					});
		lines.push("Conflicts (heuristic only — flagged, never resolved):");
		if (conflicts.length === 0) lines.push("  none detected");
		for (const flag of conflicts) lines.push(`  - ${sanitizeLine(flag)}`);
		lines.push("");

		const errors = Array.isArray(snap.errors) ? strArray(snap.errors) : [];
		if (errors.length > 0) {
			lines.push("Collection errors:");
			for (const error of errors) lines.push(`  - ${sanitizeLine(error)}`);
			lines.push("");
		}

		lines.push("Read-only report — no session changes made.");
		return lines.join("\n");
	} catch {
		return `/context — base prompt inputs\n${DISCLAIMER}\n(report unavailable: unexpected error building report)`;
	}
}
