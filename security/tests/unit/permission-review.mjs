import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scratch = mkdtempSync(join(tmpdir(), "aps-permission-review-"));
process.env.PI_CODING_AGENT_DIR = scratch;

const { ARGO_SYNC_TOOL, scanToolOutput } = await import("#detect/index.ts");
const { detectMcpAsk } = await import("#l2-guard/detection.ts");
const { clearImageGrants, gateSensitiveToolOutput } = await import("#l2-guard/output-gates.ts");
const { checkReadAccess } = await import("#l2-guard/tool-gates.ts");
const { askQueued } = await import("#ui/ask-flow.ts");

const POLICY = { mode: "advanced-secure" };
const PATH = join(scratch, "Screenshot one.png");
writeFileSync(PATH, "synthetic screenshot fixture");
const IMAGE = { type: "image", mimeType: "image/png", data: "aW1hZ2U=".repeat(40_000) };
const SECRET_VALUE = ["as9p", "ezP4", "T2m6", "rV70"].join("");
const CREDENTIAL = { client_secret: SECRET_VALUE };
const SECRET_TEXT = { type: "text", text: JSON.stringify(CREDENTIAL) };
const KEEP_PRIVATE = 0;
const ALLOW_ONCE = 1;
const ALLOW_FOR_CONVERSATION = 2;

const imageResult = {
	toolName: "read",
	toolCallId: "image-read",
	input: { path: PATH },
	content: [IMAGE],
	structuredContent: { content: [IMAGE] },
};

let passes = 0;
let selectedOption = KEEP_PRIVATE;
const prompts = [];
const context = {
	cwd: "/work/project",
	hasUI: true,
	ui: {
		select: async (title, options) => {
			prompts.push({ title, options });
			return options[selectedOption];
		},
		notify: () => {},
	},
};

function check(label, condition) {
	assert.ok(condition, label);
	passes++;
}

function review(event, uiContext = context) {
	return gateSensitiveToolOutput(event, uiContext, POLICY);
}

try {
	check("a namespaced identifier in a weak JSON key is clean", scanToolOutput({ output: { key: "subagent.network" } }).decision === "allow");
	check("the same text in a strong secret field still asks", scanToolOutput({ output: { client_secret: "subagent.network" } }).decision === "ask");
	check("a concrete token in a weak JSON key still asks", scanToolOutput({ output: { key: SECRET_VALUE } }).decision === "ask");

	const textResult = { toolName: "bash", toolCallId: "text", input: {}, content: [SECRET_TEXT] };
	const withheldText = await review(textResult);
	check("the user sees the original finding", prompts.at(-1).title.includes(SECRET_VALUE));
	check("secret text can only be approved once", prompts.at(-1).options.length === 2);
	check("No keeps the whole result private", !JSON.stringify(withheldText).includes(SECRET_VALUE));

	selectedOption = ALLOW_ONCE;
	check("Yes forwards the original unchanged", await review(textResult) === undefined);

	selectedOption = KEEP_PRIVATE;
	const withheldDetails = await review({ ...textResult, content: [], details: CREDENTIAL });
	check("private details are cleared on denial", withheldDetails?.details === null);
	const withheldStructured = await review({ ...textResult, content: [], structuredContent: CREDENTIAL });
	check("private structured content is dropped by the replacement", withheldStructured?.content.length === 1 && !Object.hasOwn(withheldStructured, "structuredContent"));

	selectedOption = ALLOW_FOR_CONVERSATION;
	check("a local screenshot can be approved for the conversation", await review(imageResult) === undefined);
	check("the screenshot prompt identifies its source and offers an exact-image grant", prompts.at(-1).title.includes(PATH) && prompts.at(-1).options.length === 3);
	const promptCount = prompts.length;
	check("an exact repeat does not ask again", await review(imageResult) === undefined && prompts.length === promptCount);

	selectedOption = KEEP_PRIVATE;
	check("a changed screenshot at the same path needs a new decision", await review({ ...imageResult, content: [{ ...IMAGE, data: "bmV3" }], structuredContent: undefined }) !== undefined);
	check("the exact image grant is not a folder grant", await review({ ...imageResult, input: { path: `${PATH}.other.png` } }) !== undefined);
	const sensitiveImage = await review({ ...imageResult, content: [IMAGE, SECRET_TEXT] });
	check("an image grant cannot approve newly detected text", sensitiveImage !== undefined && prompts.at(-1).options.length === 2);
	check("headless screenshot access never consumes an interactive grant", await review(imageResult, { ...context, hasUI: false }) !== undefined);

	clearImageGrants();
	check("a new conversation must approve the image again", await review(imageResult) !== undefined);

	selectedOption = ALLOW_ONCE;
	await review({ ...imageResult, parentToolCallId: "parent" });
	const nestedPromptCount = prompts.length;
	const forwarded = { toolName: "codemode", toolCallId: "parent", input: {}, content: [IMAGE] };
	check("the same approved image forwarded by codemode does not ask twice", await review(forwarded) === undefined && prompts.length === nestedPromptCount);
	selectedOption = KEEP_PRIVATE;
	check("a different codemode call cannot reuse a one-time approval", await review({ ...forwarded, toolCallId: "other" }) !== undefined);

	const namedMessage = { type: "message", message: { role: "user", content: `Please inspect ${PATH}` } };
	const namedContext = { ...context, sessionManager: { getBranch: () => [namedMessage] } };
	const readPolicy = { ...POLICY, filesystem: { allowWrite: ["."], denyRead: [], outsideProject: { read: "allow" } } };
	check("the latest exact path skips the generic outside-file prompt", await checkReadAccess(PATH, "read", namedContext, readPolicy) === undefined);
	const denyPolicy = { ...readPolicy, filesystem: { ...readPolicy.filesystem, denyRead: [PATH] } };
	check("the explicit path cannot override a hard deny", (await checkReadAccess(PATH, "read", namedContext, denyPolicy))?.block);
	const laterMessage = { type: "message", message: { role: "user", content: "Do something else" } };
	const laterContext = { ...context, sessionManager: { getBranch: () => [namedMessage, laterMessage] } };
	check("an earlier user mention does not authorize the current request", (await checkReadAccess(PATH, "read", laterContext, readPolicy))?.block);

	const argo = { getAllTools: () => [{ name: ARGO_SYNC_TOOL, description: "Sync an application" }] };
	const dryRun = { applicationName: "web-staging", dryRun: true };
	const argoPromptCount = prompts.length;
	check("an ordinary Argo dry run does not ask", await detectMcpAsk(argo, ARGO_SYNC_TOOL, dryRun, context) === null && prompts.length === argoPromptCount);
	check("prune doesn't qualify for dry-run auto-approval", (await detectMcpAsk(argo, ARGO_SYNC_TOOL, { ...dryRun, prune: true }, context))?.block);
	check("unknown sync options don't qualify for dry-run auto-approval", (await detectMcpAsk(argo, ARGO_SYNC_TOOL, { ...dryRun, syncOptions: ["Force=true"] }, context))?.block);
	const liveSync = { applicationName: "web-staging" };
	selectedOption = ALLOW_ONCE;
	check("live sync has only a one-time approval", await detectMcpAsk(argo, ARGO_SYNC_TOOL, liveSync, context) === null && prompts.at(-1).options.length === 2);
	selectedOption = KEEP_PRIVATE;
	check("one live approval does not authorize the next sync", (await detectMcpAsk(argo, ARGO_SYNC_TOOL, liveSync, context))?.block);

	let releaseFirst;
	let reportStarted;
	const firstFinished = new Promise((resolve) => { releaseFirst = resolve; });
	const firstStarted = new Promise((resolve) => { reportStarted = resolve; });
	const order = [];
	const queueContext = {
		ui: {
			select: async (title) => {
				order.push(title);

				if (title === "first") {
					reportStarted();
					await firstFinished;
				}
			},
		},
	};

	const first = askQueued(queueContext, "first", ["No"]);
	await firstStarted;
	const second = askQueued(queueContext, "second", ["No"]);
	await new Promise((resolve) => setImmediate(resolve));
	const firstWasAlone = order.length === 1;
	releaseFirst();
	await Promise.all([first, second]);
	check("a prompt arriving mid-dialog waits its turn", firstWasAlone && order.join(",") === "first,second");
} finally {
	rmSync(scratch, { recursive: true, force: true });
}

console.log(`PASS=${passes}, FAIL=0`);
