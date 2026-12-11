// allowGitConfig: the flag lifts the .git/config deny so `git worktree add`/`remove`
// can register worktrees, while .git/hooks stays denied. Story 34.
//
// Three seams must agree: the policy schema, POLICY_KEYS (what sandbox.json may set),
// and the object handed to the sandbox runtime.
import { readFileSync } from "node:fs";
import { POLICY_KEYS, unknownPolicyKeys } from "#core/policy/policy-keys.ts";
import { sandboxFilesystem } from "#core/index.ts";
import { runtimeConfig } from "#l1-sandbox/manager.ts";

let pass = 0;
let fail = 0;
const check = (name, condition, extra = "") => {
	if (condition) pass++;
	else {
		fail++;
		console.log("FAIL:", name, "→", extra);
	}
};

const schema = JSON.parse(readFileSync("sandbox.schema.json", "utf-8"));

// 1. The schema declares allowGitConfig under filesystem.
const schemaFs = schema.properties?.filesystem?.properties ?? {};
check("the schema declares allowGitConfig", "allowGitConfig" in schemaFs);
check(
	"allowGitConfig is a boolean",
	schemaFs.allowGitConfig?.type === "boolean",
	JSON.stringify(schemaFs.allowGitConfig),
);

// 2. POLICY_KEYS accepts it, so sandbox.json can set it without an unknown-key warning.
check("POLICY_KEYS.filesystem includes allowGitConfig", POLICY_KEYS.filesystem.includes("allowGitConfig"));
check(
	"allowGitConfig is not reported as unknown",
	unknownPolicyKeys({ filesystem: { allowGitConfig: true } }).length === 0,
);

// 3. The schema and the readers still agree (the existing agreement test covers this,
//    but assert it here too so this file fails loudly if they drift).
const schemaKeys = Object.keys(schemaFs).filter((k) => k !== "$schema").sort();
const runtimeKeys = [...POLICY_KEYS.filesystem].filter((k) => k !== "$schema").sort();
check(
	"schema and POLICY_KEYS agree on filesystem keys",
	JSON.stringify(schemaKeys) === JSON.stringify(runtimeKeys),
	`schema=${schemaKeys} runtime=${runtimeKeys}`,
);

// 4. sandboxFilesystem passes the flag through to the runtime filesystem object.
const base = { denyRead: [], allowWrite: ["/proj"], denyWrite: [] };
const withFlag = sandboxFilesystem({ ...base, allowGitConfig: true }, { cwd: "/proj", home: "/home/me" });
check("sandboxFilesystem preserves allowGitConfig: true", withFlag.allowGitConfig === true, JSON.stringify(withFlag));
const withoutFlag = sandboxFilesystem(base, { cwd: "/proj", home: "/home/me" });
check(
	"sandboxFilesystem omits allowGitConfig when unset",
	!("allowGitConfig" in withoutFlag) || withoutFlag.allowGitConfig === undefined,
	JSON.stringify(withoutFlag),
);

// 5. runtimeConfig forwards it into the object the sandbox runtime receives.
const cfg = {
	enabled: true,
	filesystem: { ...base, allowGitConfig: true },
};
const runtime = runtimeConfig("/proj", cfg);
check("runtimeConfig forwards allowGitConfig", runtime.filesystem?.allowGitConfig === true, JSON.stringify(runtime.filesystem));

const cfgOff = { enabled: true, filesystem: { ...base } };
const runtimeOff = runtimeConfig("/proj", cfgOff);
check(
	"runtimeConfig leaves allowGitConfig unset when not configured",
	!("allowGitConfig" in (runtimeOff.filesystem ?? {})),
	JSON.stringify(runtimeOff.filesystem),
);

console.log(`PASS=${pass}, FAIL=${fail}`);
process.exit(fail ? 1 : 0);