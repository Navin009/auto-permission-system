import { statusFromResult, ToolStatus } from "#core/tool-view/status.ts";

const SHELL_TOOL = "bash";
const COMMAND_LINE_BREAK = /\r?\n/;
const TERMINAL_CONTROL = /\p{Cc}/gu;

export interface NestedCall {
	toolCallId: string;
	name: string;
	detail: string;
	status: ToolStatus;
}

const ARGUMENT_PREVIEW_LENGTH = 40;
const NAME_SEPARATOR = " ";
const EMPTY = "";

let callsByParent = new Map<string, NestedCall[]>();

export function rememberNestedStart(
	parentToolCallId: string,
	toolCallId: string,
	toolName: string,
	args: unknown,
): void {
	const calls = callsByParent.get(parentToolCallId) ?? [];

	if (calls.some((call) => call.toolCallId === toolCallId)) {
		return;
	}

	calls.push({
		toolCallId,
		name: toolName,
		detail: argumentPreview(toolName, args),
		status: ToolStatus.Running,
	});
	callsByParent.set(parentToolCallId, calls);
}

export function rememberNestedEnd(
	parentToolCallId: string,
	toolCallId: string,
	isError: boolean,
	errorText = EMPTY,
): void {
	const call = callsByParent.get(parentToolCallId)?.find((candidate) => candidate.toolCallId === toolCallId);

	if (!call) {
		return;
	}

	call.status = statusFromResult(isError, errorText);
}

export function nestedCallsFor(parentToolCallId: string): readonly NestedCall[] {
	return callsByParent.get(parentToolCallId) ?? [];
}

export function resetNestedCalls(): void {
	callsByParent = new Map<string, NestedCall[]>();
}

function argumentPreview(toolName: string, args: unknown): string {
	if (args === null || typeof args !== "object") return EMPTY;

	const argumentsByName = args as Record<string, unknown>;

	if (toolName === SHELL_TOOL && typeof argumentsByName.command === "string") {
		const lines = argumentsByName.command.trim().split(COMMAND_LINE_BREAK);
		const firstLine = lines[0].replace(TERMINAL_CONTROL, (char) => `\\u{${char.codePointAt(0)?.toString(16)}}`);
		const trailingCount = lines.length - 1;
		const lineLabel = trailingCount === 1 ? "line" : "lines";
		const suffix = trailingCount ? ` (+${trailingCount} ${lineLabel})` : EMPTY;

		return `${firstLine}${suffix}`;
	}

	for (const value of Object.values(argumentsByName)) {
		if (typeof value === "string" && value.trim()) {
			return shorten(value.trim());
		}

		if (typeof value === "number" || typeof value === "boolean") {
			return String(value);
		}
	}

	return EMPTY;
}

function shorten(text: string): string {
	const oneLine = text.replace(/\s+/g, NAME_SEPARATOR).trim();

	return oneLine.length > ARGUMENT_PREVIEW_LENGTH ? `${oneLine.slice(0, ARGUMENT_PREVIEW_LENGTH - 1)}…` : oneLine;
}
