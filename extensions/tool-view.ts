import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { carriesStreamingThought, carriesVisibleText } from "#core/tool-view/message-text.ts";
import { rowKindOf } from "#core/tool-view/row-kind.ts";
import { readToolViewSettings, TOOL_VIEW_SETTINGS_FILE_NAME } from "#core/tool-view/settings.ts";
import { runToolViewCommand, TOOL_VIEW_COMMAND_NAME } from "#tool-view/commands.ts";
import { setGateNoteRepaint } from "#shared/gate-notes.ts";
import { nativeGateNoteRenderers, toolViewRenderers } from "#tool-view/renderers.ts";
import { closeRowGroup, repaintCurrentGroup, repaintCurrentRow, resetRowGroups } from "#tool-view/row-groups.ts";
import { getActiveViewMode, setActiveViewMode, setThoughtsVisibleLookup } from "#tool-view/session.ts";
import { applyThinkingVisibility, resetThinkingVisibility } from "#tool-view/thinking-visibility.ts";
import { rememberAssistantMessage, resetThoughts } from "#tool-view/thought-store.ts";
import { rememberNestedEnd, rememberNestedStart, resetNestedCalls } from "#tool-view/nested-calls.ts";
import { resetNativeThoughts } from "#tool-view/native-thought.ts";
import { beginThinking, endThinking, resetThinking, setThinkingRepaint } from "#tool-view/thinking-clock.ts";

const SETTINGS_FILE_PATH = `${getAgentDir()}/${TOOL_VIEW_SETTINGS_FILE_NAME}`;
const USER_ROLE = "user";
const MESSAGE_ENTRY_TYPE = "message";

function reloadViewMode(): void {
	setActiveViewMode(readToolViewSettings(SETTINGS_FILE_PATH).viewMode);
}

function startSession(): void {
	resetRowGroups();
	resetThinking();
	resetThinkingVisibility();
	resetThoughts();
	resetNativeThoughts();
	resetNestedCalls();
	reloadViewMode();
}

interface SessionContext {
	sessionManager?: { getBranch: () => readonly unknown[] };
}

function rememberSessionThoughts(context: SessionContext): void {
	if (!context.sessionManager) {
		return;
	}

	for (const entry of context.sessionManager.getBranch()) {
		const sessionEntry = entry as { type?: string; message?: unknown };

		if (sessionEntry.type === MESSAGE_ENTRY_TYPE && sessionEntry.message) {
			rememberAssistantMessage(sessionEntry.message);
		}
	}
}

export default function (pi: ExtensionAPI) {
	setThoughtsVisibleLookup(() => pi.getSettings?.().hideThinkingBlock === false);
	setThinkingRepaint(repaintCurrentRow);
	setGateNoteRepaint(repaintCurrentGroup);
	startSession();

	pi.on("session_start", (_event, context) => {
		startSession();
		applyThinkingVisibility(getActiveViewMode(), context.ui);
		rememberSessionThoughts(context);
	});

	pi.on("turn_end", (event) => {
		endThinking();
		rememberAssistantMessage(event.message);

		if (carriesVisibleText(event.message)) {
			closeRowGroup();
		}
	});

	pi.on("message_start", (event) => {
		endThinking();
		rememberAssistantMessage(event.message);

		if (event.message.role === USER_ROLE) {
			closeRowGroup();
		}
	});

	pi.on("message_update", (event) => {
		rememberAssistantMessage(event.message);

		if (carriesStreamingThought(event.message)) {
			beginThinking();
			return;
		}

		endThinking();

		if (carriesVisibleText(event.message)) {
			closeRowGroup();
		}
	});

	pi.on("session_shutdown", () => {
		resetRowGroups();
		resetThinking();
		resetThinkingVisibility();
		resetThoughts();
		resetNativeThoughts();
		resetNestedCalls();
	});

	pi.on("tool_execution_start", (event) => {
		if (!event.parentToolCallId) {
			return;
		}

		rememberNestedStart(event.parentToolCallId, event.toolCallId, event.toolName, event.args);
		repaintCurrentGroup();
	});

	pi.on("tool_execution_end", (event) => {
		if (!event.parentToolCallId) {
			return;
		}

		const content: readonly { type: string; text?: string }[] = event.result.content;
		const errorText = event.isError
			? content.flatMap((block) => (block.type === "text" ? [block.text ?? ""] : [])).join("\n")
			: "";

		rememberNestedEnd(event.parentToolCallId, event.toolCallId, event.isError, errorText);
		repaintCurrentGroup();
	});

	pi.registerToolRenderer?.((toolName, next) => {
		if (rowKindOf(toolName)) {
			return toolViewRenderers(toolName, next());
		}

		closeRowGroup();

		const fallback = next();

		return fallback && typeof fallback === "object" ? nativeGateNoteRenderers(fallback) : fallback;
	});

	pi.registerCommand?.(TOOL_VIEW_COMMAND_NAME, {
		description: "Choose how tool calls are drawn: Compact rows or Pi's own Full output. Display only.",
		handler: async (args, context) => {
			await runToolViewCommand(String(args ?? ""), SETTINGS_FILE_PATH, context);
		},
	});
}
