import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { ExtensionContext, ToolResultEvent, ToolResultEventResult } from "@earendil-works/pi-coding-agent";
import { filterGrepOutput } from "#core/index.ts";
import { redactText } from "#detect/index.ts";
import { collectExposure, collectMetadataExposure, inspectStructuredResult, NON_TEXT_TYPE } from "./exposure.ts";
import { askExposure, ExposureChoice, formatTimeoutNote, withheldNotice, type AskCtx } from "#ui/ask-flow.ts";
import { audit } from "#shared/audit.ts";
import { rememberGateNote } from "#shared/gate-notes.ts";
import { canonicalize, isAskRead, isDeniedRead } from "./matching.ts";
import type { Policy } from "./policy.ts";
import { GUARD_NAME } from "#shared/messages.ts";

const shownAllowNotices = new Set<string>();
const imageGrants = new Set<string>();
const approvedChildImages = new Map<string, Set<string>>();

export function clearAllowNotices(): void {
	shownAllowNotices.clear();
}

export function clearImageGrants(): void {
	imageGrants.clear();
	approvedChildImages.clear();
}

export function filterGrepToolResult(
	event: ToolResultEvent,
	context: ExtensionContext,
	policy: Policy,
): ToolResultEventResult | undefined {
	if (event.toolName !== "grep" || event.isError) {
		return undefined;
	}

	const input = event.input as { path?: string } | undefined;
	const searchRoot = canonicalize(input?.path ?? ".", context.cwd);

	let rootIsDirectory = false;

	try {
		rootIsDirectory = statSync(searchRoot).isDirectory();
	} catch {
		return undefined;
	}

	if (!rootIsDirectory) {
		return undefined;
	}

	let removedLineCount = 0;
	const removedFileNames = new Set<string>();

	const contentBlocks = event.content.map((contentBlock) => {
		if (contentBlock.type !== "text" || !contentBlock.text) {
			return contentBlock;
		}

		const filterResult = filterGrepOutput(contentBlock.text, (printed) => {
			const targetPath = isAbsolute(printed) ? printed : join(searchRoot, printed);

			return (
				isDeniedRead(targetPath, context.cwd, policy) !== null || isAskRead(targetPath, context.cwd, policy) !== null
			);
		});

		removedLineCount += filterResult.removedLines;

		for (const fileName of filterResult.removedFiles) {
			removedFileNames.add(fileName);
		}

		return { ...contentBlock, text: filterResult.text };
	});

	if (removedLineCount === 0) {
		return undefined;
	}

	audit({
		layer: 2,
		tool: "grep",
		subject: searchRoot,
		decision: "redacted",
		removedLines: removedLineCount,
		removedFiles: [...removedFileNames],
		cwd: context.cwd,
	});

	const redactionNotice = `${GUARD_NAME}: removed ${removedLineCount} line(s) from ${removedFileNames.size} file(s) that match the read-deny policy`;
	const noteCallId = event.parentToolCallId ?? event.toolCallId;

	rememberGateNote(noteCallId, redactionNotice);

	if (!noteCallId) {
		(context.ui as { notify?: (message: string, level?: string) => void } | undefined)?.notify?.(
			redactionNotice,
			"warning",
		);
	}

	contentBlocks.push({
		type: "text" as const,
		text: `\n[${redactionNotice}]`,
	});

	return { content: contentBlocks as ToolResultEventResult["content"] };
}

function resolveOutputSubject(rawInput: Record<string, unknown>, toolName: string): string {
	const rawPath = rawInput.path ?? rawInput.file_path ?? rawInput.filePath;

	if (typeof rawPath === "string" && rawPath) {
		return rawPath;
	}

	if (toolName === "bash") {
		const commandInput = (rawInput as { command?: string }).command;

		if (!commandInput) return "bash";

		/* The audit log outlives the command, so an inline credential is redacted here. */
		return `bash (${redactText(commandInput).text})`;
	}

	if (toolName === "mcp__chrome_devtools__take_screenshot" && typeof rawInput.pageId === "number") {
		return `Browser screenshot (page ${rawInput.pageId})`;
	}

	return toolName;
}

function fingerprintImages(event: ToolResultEvent): string[] {
	const fingerprints: string[] = [];

	for (const block of event.content) {
		if (block.type === "text") continue;
		if (block.type !== "image" || !block.data) return [];

		const hash = createHash("sha256").update(JSON.stringify(block.mimeType)).update(block.data);

		fingerprints.push(hash.digest("hex"));
	}

	return fingerprints;
}

function rememberApprovedChildImages(parentCallId: string, fingerprints: string[]): void {
	const approved = approvedChildImages.get(parentCallId) ?? new Set<string>();

	for (const fingerprint of fingerprints) approved.add(fingerprint);

	approvedChildImages.set(parentCallId, approved);
}

export async function gateSensitiveToolOutput(
	event: ToolResultEvent,
	context: ExtensionContext,
	policy: Policy,
): Promise<ToolResultEventResult | undefined> {
	if (policy.mode !== "advanced-secure") return undefined;

	const subject = resolveOutputSubject(event.input ?? {}, event.toolName);
	const content = collectExposure(event.content, subject, { flagNonText: true });
	const structuredContent = inspectStructuredResult(event.structuredContent, event.content);
	const structured = collectMetadataExposure(structuredContent, `${subject} (structured result)`);
	const details = collectMetadataExposure(event.details, `${subject} (result details)`);
	const findings = [...new Set([...content.types, ...structured.types, ...details.types])];

	const alreadyApproved = approvedChildImages.get(event.toolCallId);
	approvedChildImages.delete(event.toolCallId);

	if (!findings.length) return undefined;

	const imageOnly = findings.every((type) => type === NON_TEXT_TYPE);
	const fingerprints = imageOnly ? fingerprintImages(event) : [];
	const grantKey = fingerprints.length ? JSON.stringify([event.toolName, subject, fingerprints]) : undefined;
	const hasImageGrant = context.hasUI && grantKey !== undefined && imageGrants.has(grantKey);
	const isApprovedForward =
		context.hasUI && fingerprints.length > 0 && fingerprints.every((fingerprint) => alreadyApproved?.has(fingerprint));
	const noteCallId = event.parentToolCallId ?? event.toolCallId;
	const hits = [...content.hits, ...structured.hits, ...details.hits];
	let userChoice: ExposureChoice = ExposureChoice.Block;

	if (hasImageGrant) {
		userChoice = ExposureChoice.ImageSession;
	} else if (isApprovedForward) {
		userChoice = ExposureChoice.Allow;
	} else if (context.hasUI !== false) {
		// SAFETY: Pi supplies the selector methods used by the narrower prompt context.
		const askContext = context as unknown as AskCtx;
		userChoice = await askExposure(askContext, hits, grantKey !== undefined);
	}

	if (userChoice === ExposureChoice.Allow || (userChoice === ExposureChoice.ImageSession && grantKey)) {
		const isImageSession = userChoice === ExposureChoice.ImageSession;

		if (isImageSession && grantKey) imageGrants.add(grantKey);

		if (event.parentToolCallId && fingerprints.length) {
			rememberApprovedChildImages(event.parentToolCallId, fingerprints);
		}

		if (isApprovedForward) return undefined;

		let decision = isImageSession ? "session" : "yes";

		if (hasImageGrant) decision = "session-grant";

		audit({
			layer: 2,
			tool: event.toolName,
			decision,
			note: "advanced-secure-output",
			findings,
			cwd: context.cwd,
		});

		const allowNotice = isImageSession
			? "Output permitted: this exact image output is allowed for this conversation."
			: `Output permitted: allowed ${event.toolName} output for this call.`;

		rememberGateNote(noteCallId, allowNotice);

		if (!noteCallId && !shownAllowNotices.has(allowNotice)) {
			shownAllowNotices.add(allowNotice);
			context.ui.notify(allowNotice, "info");
		}

		return undefined;
	}

	const isTimedOut = userChoice === ExposureChoice.TimedOut;

	audit({
		layer: 2,
		tool: event.toolName,
		decision: "no",
		note: isTimedOut ? "advanced-secure-output-timeout" : "advanced-secure-output",
		findings,
		cwd: context.cwd,
	});

	let reason = imageOnly ? "image sharing not approved" : "potential secrets detected";

	if (isTimedOut) reason = formatTimeoutNote().toLowerCase();
	const protectedNotice = `Sensitive data protected: ${event.toolName} output was hidden from the AI (${reason}).`;

	rememberGateNote(noteCallId, protectedNotice);

	if (isTimedOut && !noteCallId) {
		context.ui.notify(protectedNotice, "warning");
	}

	return {
		content: [{ type: "text", text: withheldNotice(event.toolName, imageOnly) }],
		details: null,
	};
}
