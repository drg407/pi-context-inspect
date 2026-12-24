/**
 * pi-context-inspect — read-only `/context` command.
 *
 * Shows the base system-prompt inputs (via ctx.getSystemPromptOptions()),
 * tools and commands with sourceInfo, skills, context files, branch
 * compaction/branch_summary entries, ctx.getContextUsage(), and a
 * branch-aggregate cache-hit percentage. This is a base-inputs view only:
 * it excludes per-turn before_agent_start, context/context_with_system,
 * and before_provider_request changes.
 *
 * Read-only: registers one command and only reads. No hooks, no
 * setFooter, no appendEntry, no session changes. All pure logic lives
 * in ./core.ts; this file only collects data defensively and displays it.
 */

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { aggregateCacheHitPercent, branchUsages, buildReport, isRecord, modelDisplay } from "./core.ts";

function errMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function collectBranch(ctx: ExtensionCommandContext, errors: string[]): unknown[] {
	const sm = ctx.sessionManager as unknown as Record<string, unknown> | undefined;
	if (!isRecord(sm)) {
		errors.push("sessionManager unavailable");
		return [];
	}
	const tryEntries = (): unknown[] | undefined => {
		try {
			if (typeof sm.getEntries === "function") {
				const entries = (sm.getEntries as () => unknown)();
				if (Array.isArray(entries)) return entries;
				errors.push("getEntries() did not return an array");
			} else {
				errors.push("getEntries unavailable");
			}
		} catch (err) {
			errors.push(`getEntries() failed: ${errMessage(err)}`);
		}
		return undefined;
	};
	if (typeof sm.getBranch === "function") {
		try {
			const branch = (sm.getBranch as () => unknown)();
			if (Array.isArray(branch)) return branch;
			errors.push("getBranch() did not return an array; fell back to getEntries()");
		} catch (err) {
			errors.push(`getBranch() failed: ${errMessage(err)}; fell back to getEntries()`);
		}
	} else {
		errors.push("getBranch unavailable; fell back to getEntries()");
	}
	return tryEntries() ?? [];
}


export default function (pi: ExtensionAPI): void {
	pi.registerCommand("context", {
		description: "Show base system-prompt inputs, tools, commands, skills and branch entries (read-only)",
		handler: async (_args: string, ctx: ExtensionCommandContext) => {
			// getSystemPromptOptions exists only on command contexts, and the
			// runtime binding is optional — guard before using it.
			if (typeof ctx.getSystemPromptOptions !== "function") {
				try {
					ctx.ui?.notify?.("/context unavailable: getSystemPromptOptions() is not bound in this context", "error");
				} catch {
					/* display is best-effort */
				}
				return;
			}

			const errors: string[] = [];

			let promptOptions: unknown;
			try {
				promptOptions = ctx.getSystemPromptOptions();
			} catch (err) {
				errors.push(`getSystemPromptOptions() failed: ${errMessage(err)}`);
			}

			let tools: unknown;
			try {
				tools = pi.getAllTools();
			} catch (err) {
				errors.push(`pi.getAllTools() failed: ${errMessage(err)}`);
			}

			let commands: unknown;
			try {
				commands = pi.getCommands();
			} catch (err) {
				errors.push(`pi.getCommands() failed: ${errMessage(err)}`);
			}

			let contextUsage: unknown;
			try {
				contextUsage = ctx.getContextUsage();
			} catch (err) {
				errors.push(`ctx.getContextUsage() failed: ${errMessage(err)}`);
			}

			let cwd: unknown = ctx.cwd;
			if (typeof cwd !== "string" || cwd.length === 0) {
				try {
					const sm = ctx.sessionManager as unknown as Record<string, unknown> | undefined;
					if (isRecord(sm) && typeof sm.getCwd === "function") cwd = (sm.getCwd as () => unknown)();
				} catch {
					/* cwd stays as-is */
				}
			}

			const branch = collectBranch(ctx, errors);
			const cacheHitPercent = aggregateCacheHitPercent(branchUsages(branch));

			const promptRecord = isRecord(promptOptions) ? promptOptions : undefined;
			// Build via a closure so the fallback notify can rebuild after a
			// late error (e.g. custom UI failure) is recorded.
			const makeReport = (): string =>
				buildReport({
					model: modelDisplay(ctx.model),
					cwd,
					contextUsage,
					cacheHitPercent,
					promptOptions,
					contextFiles: promptRecord?.contextFiles,
					skills: promptRecord?.skills,
					tools,
					commands,
					branchEntries: branch,
					errors,
				});
			let report = makeReport();

			if (ctx.mode === "tui" && ctx.hasUI) {
				try {
					const lines = report.split("\n");
					const pageSize = 24;
					await ctx.ui.custom<boolean>((tui, _theme, _keybindings, done) => {
						let offset = 0;
						const clamp = (): void => {
							offset = Math.max(0, Math.min(offset, Math.max(0, lines.length - pageSize)));
						};
						const requestRender = (): void => {
							(tui as unknown as { requestRender?: () => void }).requestRender?.();
						};
						return {
							render(width: number): string[] {
								clamp();
								const out: string[] = [truncateToWidth("j/k or arrows scroll · q / Esc / Enter close", width)];
								for (const line of lines.slice(offset, offset + pageSize)) {
									out.push(truncateToWidth(line, width));
								}
								return out;
							},
							handleInput(data: string): void {
								if (data === "j" || data === "\x1b[B") {
									offset++;
									clamp();
									requestRender();
								} else if (data === "k" || data === "\x1b[A") {
									offset--;
									clamp();
									requestRender();
								} else if (data === "\x1b[6~") {
									offset += pageSize;
									clamp();
									requestRender();
								} else if (data === "\x1b[5~") {
									offset -= pageSize;
									clamp();
									requestRender();
								} else if (data === "q" || data === "\r" || data === "\n" || data === "\x1b") {
									done(true);
								}
							},
							invalidate(): void {},
						};
					});
					return;
				} catch (err) {
					errors.push(`custom UI failed: ${errMessage(err)}`);
					report = makeReport();
				}
			}
			if (ctx.hasUI) {
				try {
					ctx.ui?.notify?.(report, "info");
				} catch {
					/* display is best-effort */
				}
			}
			// No UI: no-op (read-only inspection, nothing to print from a handler).
		},
	});
}
