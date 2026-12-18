import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";

const COMMAND_TIMEOUT_SECONDS = 10;
const UNKNOWN_HOST = "unknown.example.test";
const DENIED_HOST = "denied.example.test";
const LOCAL_RESPONSE = "host-bridge-ok";
const ALLOW_ONCE = "Yes, just this once";

if (process.env.APS_E2E !== "1" || process.platform !== "linux") {
	console.log("SKIP: set APS_E2E=1 on Linux to run the sandbox network test");
	console.log("PASS=0, FAIL=0");
	process.exit(0);
}

const workDirectory = mkdtempSync(join(tmpdir(), "aps-network-"));
const agentDirectory = join(workDirectory, "agent");
const projectDirectory = join(workDirectory, "project");
const extensionsDirectory = join(agentDirectory, "extensions");
mkdirSync(extensionsDirectory, { recursive: true });
mkdirSync(projectDirectory);
process.env.PI_CODING_AGENT_DIR = agentDirectory;

const { createSandboxedBashOps } = await import("#l1-sandbox/bash-ops.ts");
const { loadConfig } = await import("#l1-sandbox/config.ts");
const { initSandbox, resetSandbox } = await import("#l1-sandbox/manager.ts");

let pass = 0;
let fail = 0;

function check(name, condition, output = "") {
	if (condition) {
		pass++;
	} else {
		fail++;
		console.log("FAIL:", name, output);
	}
}

async function run(command) {
	let output = "";
	const operations = createSandboxedBashOps();
	const result = await operations.exec(command, projectDirectory, {
		onData: (chunk) => { output += chunk.toString(); },
		timeout: COMMAND_TIMEOUT_SECONDS,
	});

	return { ...result, output };
}

const connects = [];
const prompts = [];
let choice;
const upstream = createServer((_request, response) => response.end(LOCAL_RESPONSE));
upstream.on("connect", (request, socket) => {
	connects.push(request.url);
	socket.end("HTTP/1.1 502 Test upstream reached\r\n\r\n");
});

try {
	await new Promise((resolve, reject) => {
		upstream.once("error", reject);
		upstream.listen(0, "127.0.0.1", resolve);
	});

	const port = upstream.address().port;
	const localUrl = `http://127.0.0.1:${port}`;
	const policyFile = join(extensionsDirectory, "sandbox.json");
	const policy = {
		network: {
			allowedDomains: [],
			deniedDomains: [DENIED_HOST],
			bridgeHostPorts: [port],
		},
	};
	writeFileSync(policyFile, JSON.stringify(policy));

	const sandboxConfig = loadConfig(projectDirectory);
	sandboxConfig.network.parentProxy = { http: localUrl, https: localUrl, noProxy: "" };

	await initSandbox(projectDirectory, sandboxConfig, {
		cwd: projectDirectory,
		getCtx: () => ({
			hasUI: true,
			ui: {
				select: async (title) => {
					prompts.push(title);
					return choice;
				},
			},
		}),
		persist: async () => { throw new Error("This test must not persist a grant"); },
		applyLive: () => {},
		audit: () => {},
	});

	const unknownCommand = `git ls-remote git@${UNKNOWN_HOST}:example/repo.git`;
	const refused = await run(unknownCommand);
	check("unknown SSH host reaches the prompt", prompts.length === 1, refused.output);
	check("a refused prompt makes no upstream connection", refused.exitCode !== 0 && connects.length === 0);

	choice = ALLOW_ONCE;
	const approved = await run(unknownCommand);
	check("approved SSH CONNECT reaches the upstream proxy", connects[0] === `${UNKNOWN_HOST}:22`, approved.output);
	check("approval required another prompt", prompts.length === 2);

	const denied = await run(`git ls-remote git@${DENIED_HOST}:example/repo.git`);
	check("a denied SSH host never prompts or connects", denied.exitCode !== 0 && prompts.length === 2 && connects.length === 1);

	const config = SandboxManager.getConfig();
	SandboxManager.updateConfig({ ...config, network: { ...config.network, strictAllowlist: true } });
	const strict = await run(unknownCommand);
	check("strict mode denies unknown SSH hosts without a prompt", strict.exitCode !== 0 && prompts.length === 2 && connects.length === 1);

	const bridged = await run(`curl --fail --silent --show-error ${localUrl}`);
	check("an explicitly bridged localhost port still works", bridged.exitCode === 0 && bridged.output === LOCAL_RESPONSE, bridged.output);

	policy.network.bridgeHostPorts = [];
	writeFileSync(policyFile, JSON.stringify(policy));
	const isolated = await run(`curl --fail --silent --show-error ${localUrl}`);
	check("an unbridged localhost port is isolated", isolated.exitCode !== 0 && !isolated.output.includes(LOCAL_RESPONSE), isolated.output);
} catch (error) {
	fail++;
	console.log("FAIL:", error);
} finally {
	await resetSandbox();
	upstream.close();
	rmSync(workDirectory, { recursive: true, force: true });
}

console.log(`PASS=${pass}, FAIL=${fail}`);
process.exitCode = fail ? 1 : 0;
