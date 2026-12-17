/** Advanced Secure output gate (ADR-018, ADR-042). Pure: no pi, no fs. */

import { scanToolOutput } from "#detect/index.ts";
import type { ToolResultEvent } from "@earendil-works/pi-coding-agent";

export interface Exposure {
	/** Finding types, e.g. ["SECRET_ASSIGNMENT"]. Empty means clean. */
	types: string[];
	/** One block: `Tool` header then `Finding  <lineNo>: <line>` per detected line. */
	hits: string[];
}

const ROW_LABEL = {
	tool: "Tool     ",
	finding: "Finding  ",
};

export const NON_TEXT_TYPE = "NON_TEXT_OUTPUT";

export interface ExposureOptions {
	flagNonText?: boolean;
}

function nonTextRow(block: { type: string; mimeType?: string; data?: string }): string {
	const label = block.mimeType ?? block.type;
	const byteCount = Buffer.byteLength(block.data ?? "", "base64");

	return `${ROW_LABEL.finding}${label} payload, ${byteCount} bytes, not scannable`;
}

export function collectExposure(
	content: ReadonlyArray<{ type: string; text?: string; data?: string; mimeType?: string }>,
	subject: string,
	options?: ExposureOptions,
): Exposure {
	const types = new Set<string>();
	const evidenceRows: string[] = [];
	const findingRows = new Set<string>();

	for (const block of content) {
		if (block.type !== "text" || typeof block.text !== "string") {
			if (options?.flagNonText && typeof block.data === "string" && block.data.length > 0) {
				types.add(NON_TEXT_TYPE);
				findingRows.add(nonTextRow(block));
			}

			continue;
		}

		const scan = scanToolOutput({ output: block.text });

		if (scan.decision !== "ask") continue;

		for (const finding of scan.findings) types.add(finding.type);

		const rawLines = block.text.split("\n");
		const redactedLines = String(scan.redactedOutput ?? "").split("\n");
		const canDiffByIndex = rawLines.length === redactedLines.length;
		let locatedCount = 0;

		if (canDiffByIndex) {
			for (let index = 0; index < rawLines.length; index++) {
				const rawLine = rawLines[index].trim();
				const redactedLine = redactedLines[index].trim();

				if (!rawLine || rawLine === redactedLine) continue;

				locatedCount++;
				evidenceRows.push(`${ROW_LABEL.finding}${index + 1}: ${rawLine}`);
			}
		}

		if (locatedCount > 0) continue;

		for (const finding of scan.findings) {
			const preview = finding.preview ? `: ${finding.preview}` : "";
			findingRows.add(`${ROW_LABEL.finding}${finding.label}${preview}`);
		}
	}

	const visibleRows = [...evidenceRows, ...findingRows];

	if (types.size === 0 || visibleRows.length === 0) return { types: [...types], hits: [] };

	const lines = [`${ROW_LABEL.tool}${subject}`, ...visibleRows];

	return { types: [...types], hits: [lines.join("\n")] };
}

export function inspectStructuredResult(
	value: ToolResultEvent["structuredContent"],
	content: ToolResultEvent["content"],
): ToolResultEvent["structuredContent"] {
	if (!value || typeof value !== "object" || !("content" in value) || !Array.isArray(value.content)) return value;

	const images = content.filter((block) => block.type === "image");

	if (!images.length) return value;

	const originalBlocks: readonly Exclude<ToolResultEvent["structuredContent"], undefined>[] = value.content;
	const blocks = originalBlocks.map((block) => {
		if (!block || typeof block !== "object" || !("type" in block) || block.type !== "image") return block;

		const isAttachedImage = images.some((image) => image.mimeType === block.mimeType && image.data === block.data);

		if (!isAttachedImage) return block;

		const { data: attachedImageData, ...metadata } = block;
		void attachedImageData;

		return metadata;
	});

	return { ...value, content: blocks };
}

export function collectMetadataExposure(value: unknown, subject: string): Exposure {
	if (value === undefined || value === null) return { types: [], hits: [] };

	const scan = scanToolOutput({ output: value, redact: false });

	if (scan.decision !== "ask") return { types: [], hits: [] };

	const rows = scan.findings.map((finding) => {
		const location = finding.path ? ` (${finding.path})` : "";

		return `${ROW_LABEL.finding}${finding.label}${location}`;
	});

	if (!scan.skipped && !scan.truncated) {
		try {
			rows.push(`${ROW_LABEL.finding}${JSON.stringify(value)}`);
		} catch {
			rows.push(`${ROW_LABEL.finding}Result could not be previewed.`);
		}
	}

	return {
		types: [...new Set(scan.findings.map((finding) => finding.type))],
		hits: [[`${ROW_LABEL.tool}${subject}`, ...rows].join("\n")],
	};
}
