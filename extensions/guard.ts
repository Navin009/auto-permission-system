import { statSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isToolCallEventType, getAgentDir } from "@earendil-works/pi-coding-agent";
import { policyFileError, isProjectFileDeclined, ReadExposure } from "#core/index.ts";
import { classifyFilename } from "#detect/index.ts";
import {
	loadPolicy,
	projectPolicyPath,
	setPiDeclinedTrust,
	untrustedProjectChanges,
	TRUST_STORE,
} from "#l2-guard/policy.ts";
import { canonicalize } from "#l2-guard/matching.ts";
import { audit } from "#shared/audit.ts";
import { clearSessionGrants, type UICtx } from "#l2-guard/prompts.ts";
import { emitDomainGrant } from "#shared/network-grants.ts";
import { clearGateNotes } from "#shared/gate-notes.ts";
import { subagentNetworkBlock } from "#l2-guard/subagent.ts";
import { onYolo, yoloFromFlags } from "#shared/yolo.ts";
import { askDetectionConfirmation, clearDetectionGrants, detectMcpAsk } from "#l2-guard/detection.ts";
import { checkNetworkAccess, checkReadAccess, checkWriteAccess, extractUrlsFromInput } from "#l2-guard/tool-gates.ts";
import {
	clearAllowNotices,
	clearImageGrants,
	filterGrepToolResult,
	gateSensitiveToolOutput,
} from "#l2-guard/output-gates.ts";
import { formatSecurityGuardReport, handleProjectTrustCommand } from "#l2-guard/report.ts";
import { GUARD_NAME, POLICY_NOTICE } from "#shared/messages.ts";

/** Tools that print names and never open the file they name. */
const NAME_ONLY_SEARCH_TOOLS = new Set(["ls", "find"]);
const SYMBOL_READ_TOOLS = new Set(["read_symbol", "read_enclosing"]);
const URL_FETCH_TOOLS = new Set(["fetch_content", "get_search_content", "read_url_content"]);
const URL_SEARCH_TOOLS = new Set(["web_search", "google_search"]);

/**
 * What the search tool can actually see. `ls`/`find` list names; a `grep` over
 * a folder is name-only at the root too (its hits are filtered per file), and
 * only a file operand is a content read (ADR-050).
 */
function searchExposure(toolName: string, searchRoot: string, cwd: string): ReadExposure {
	if (NAME_ONLY_SEARCH_TOOLS.has(toolName)) return ReadExposure.Name;

	try {
		return statSync(canonicalize(searchRoot, cwd)).isDirectory() ? ReadExposure.Name : ReadExposure.Content;
	} catch {
		return ReadExposure.Content;
	}
}

export default function (pi: ExtensionAPI) {
	let isGuardActive = false;
	let isPolicyEnabled = false;
	let isRuntimeYolo = false;
	let currentWorkingDirectory = process.cwd();

	const updateActiveState = () => {
		isGuardActive = isPolicyEnabled && !isRuntimeYolo;
	};

	onYolo(pi.events, (enabled) => {
		if (enabled && !yoloFromFlags(pi) && loadPolicy(currentWorkingDirectory).mode !== "yolo") {
			audit({ layer: 2, event: "yolo-emit-ignored", cwd: currentWorkingDirectory });
			return;
		}

		isRuntimeYolo = enabled;
		updateActiveState();

		if (enabled) {
			clearDetectionGrants();
			clearImageGrants();
		}
	});

	const initializeSession = (context: ExtensionContext): void => {
		for (const policyPath of [`${getAgentDir()}/extensions/sandbox.json`, `${context.cwd}/.pi/sandbox.json`]) {
			const parseError = policyFileError(policyPath);

			if (!parseError) {
				continue;
			}

			audit({
				layer: 2,
				event: "policy-parse-error",
				file: policyPath,
				error: parseError,
				cwd: context.cwd,
			});

			console.error(`${GUARD_NAME}: ${policyPath} does not parse (${parseError}); its rules are NOT applied`);

			const isProject = policyPath === `${context.cwd}/.pi/sandbox.json`;
			const fileLabel = isProject ? ".pi/sandbox.json" : "~/.pi/agent/extensions/sandbox.json";
			const errorMessage = `⚠️  Syntax error in ${fileLabel} (${parseError}) — rules not loaded.`;

			context.ui.notify(errorMessage, "error");
		}

		setPiDeclinedTrust((context as { isProjectTrusted?: () => boolean }).isProjectTrusted?.() === false);

		const changes = untrustedProjectChanges(context.cwd);

		if (changes.length && !isProjectFileDeclined(projectPolicyPath(context.cwd), TRUST_STORE)) {
			audit({
				layer: 2,
				event: "untrusted-project-policy",
				file: projectPolicyPath(context.cwd),
				changes,
				cwd: context.cwd,
			});

			context.ui.notify("🛡️  Project-level configuration detected: run /security trust to approve.", "warning");
		}

		const policy = loadPolicy(context.cwd);

		if (!policy.enabled) {
			isPolicyEnabled = false;
			updateActiveState();
			context.ui.notify("Tool guard is disabled in your sandbox.json settings.", "info");
			return;
		}

		isPolicyEnabled = true;
		updateActiveState();

		clearSessionGrants();
		clearDetectionGrants();
		clearImageGrants();
		clearAllowNotices();
		clearGateNotes();
	};

	pi.on("session_start", (_event, context) => {
		currentWorkingDirectory = context.cwd;
		isRuntimeYolo = yoloFromFlags(pi) || loadPolicy(currentWorkingDirectory).mode === "yolo";

		try {
			initializeSession(context);
		} catch (error) {
			isPolicyEnabled = true;
			updateActiveState();
			audit({ layer: 2, event: "session-start-failed", error: String(error), cwd: context.cwd });
			context.ui.notify(
				`${GUARD_NAME}: session setup failed (${error}); the guard stays on with the default rules`,
				"error",
			);
		}
	});

	pi.on("tool_call", async (event, context) => {
		if (!isGuardActive) {
			return;
		}

		const policy = loadPolicy(context.cwd);
		const toolInput = event.input as Record<string, unknown> | undefined;
		let readTargetPath: string | null = null;

		if (isToolCallEventType("read", event)) {
			readTargetPath = event.input.path;
		} else if (SYMBOL_READ_TOOLS.has(event.toolName) && typeof toolInput?.path === "string") {
			readTargetPath = toolInput.path;
		}

		if (readTargetPath !== null) {
			const result = await checkReadAccess(
				readTargetPath,
				event.toolName,
				context,
				policy,
				ReadExposure.Content,
				event.toolCallId,
			);

			if (result) {
				return result;
			}

			if (policy.mode === "advanced-secure") {
				const canonicalPath = canonicalize(readTargetPath, context.cwd);
				const classification = classifyFilename(canonicalPath);

				if (classification.risk === "strong") {
					const verdict = await askDetectionConfirmation(
						/* SAFETY: pi's ctx carries cwd/UI at runtime. */
						context as unknown as UICtx,
						"read",
						canonicalPath,
						classification.reasons[0] ?? "sensitive filename",
						{ toolCallId: event.toolCallId },
					);

					if (verdict) {
						return verdict;
					}
				}
			}
		}

		const searchRoot =
			isToolCallEventType("grep", event) || isToolCallEventType("find", event) || isToolCallEventType("ls", event)
				? (event.input.path ?? ".")
				: null;

		if (searchRoot !== null) {
			const result = await checkReadAccess(
				searchRoot,
				event.toolName,
				context,
				policy,
				searchExposure(event.toolName, searchRoot, context.cwd),
				event.toolCallId,
			);

			if (result) {
				return result;
			}
		}

		if (isToolCallEventType("write", event) || isToolCallEventType("edit", event)) {
			const result = await checkWriteAccess(event.input.path, event.toolName, context, policy, event.toolCallId);

			if (result) {
				return result;
			}
		}

		if (URL_FETCH_TOOLS.has(event.toolName)) {
			const subagentReason = subagentNetworkBlock(context as { hasUI?: boolean; sessionManager?: unknown }, policy);

			if (subagentReason) {
				return { block: true, reason: subagentReason };
			}

			const targetUrls = extractUrlsFromInput(toolInput);

			if (!targetUrls.length) {
				audit({ layer: 2, tool: event.toolName, decision: "no", note: "url-unparsed", cwd: context.cwd });

				return {
					block: true,
					reason: `${POLICY_NOTICE} ${event.toolName} was blocked because its target URL could not be read, so it cannot be checked against the allowlist. Nothing was fetched.`,
				};
			}

			const networkResult = await checkNetworkAccess(
				targetUrls,
				event.toolName,
				context,
				policy,
				(domain) => emitDomainGrant(pi.events, domain),
				event.toolCallId,
			);

			if (networkResult) {
				return networkResult;
			}
		}

		if (URL_SEARCH_TOOLS.has(event.toolName)) {
			const subagentReason = subagentNetworkBlock(context as { hasUI?: boolean; sessionManager?: unknown }, policy);

			if (subagentReason) {
				return { block: true, reason: subagentReason };
			}

			const targetUrls = extractUrlsFromInput(toolInput);

			if (targetUrls.length) {
				const networkResult = await checkNetworkAccess(
					targetUrls,
					event.toolName,
					context,
					policy,
					(domain) => emitDomainGrant(pi.events, domain),
					event.toolCallId,
				);

				if (networkResult) {
					return networkResult;
				}
			}
		}

		if (policy.mode === "advanced-secure" && event.toolName.startsWith("mcp__")) {
			const verdict = await detectMcpAsk(
				pi,
				event.toolName,
				(event.input ?? {}) as Record<string, unknown>,
				/* SAFETY: pi's ctx carries cwd/UI at runtime. */
				context as unknown as UICtx,
				policy.mcp,
				event.toolCallId,
			);

			if (verdict) {
				return verdict;
			}
		}
	});

	pi.on("tool_result", (event, context) => {
		if (!isGuardActive) {
			return;
		}

		const policy = loadPolicy(context.cwd);
		return filterGrepToolResult(event, context, policy);
	});

	pi.on("tool_result", async (event, context) => {
		if (!isGuardActive) {
			return;
		}

		const policy = loadPolicy(context.cwd);
		return gateSensitiveToolOutput(event, context, policy);
	});

	pi.registerCommand?.("security", {
		description:
			"Show Layer 2 policy and status. /security trust | untrust: trust this project's .pi/sandbox.json as it is now, or stop trusting it",
		handler: async (args, context) => {
			const subcommand = String(args ?? "").trim();

			if (subcommand === "trust" || subcommand === "untrust") {
				await handleProjectTrustCommand(context, subcommand);
				return;
			}

			if (!isGuardActive) {
				const inactiveMessage = isRuntimeYolo
					? `${GUARD_NAME}: inactive — YOLO is on (/permission-mode to turn it off)`
					: `${GUARD_NAME}: inactive (yolo or disabled)`;

				context.ui.notify(inactiveMessage, "info");
				return;
			}

			const policy = loadPolicy(context.cwd);
			context.ui.notify(formatSecurityGuardReport(policy, context), "info");
		},
	});
}
