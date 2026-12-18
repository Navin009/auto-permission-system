# Security — current state

> **Auto-generated** by `security/render.mjs` from `security/manifest.json`. Do not edit by hand. Run `./security/check.sh` after changing the manifest or any source file.

Generated: 2026-12-18T08:43:42.895Z

## At a glance

| Layer | Status | Source files | Tests |
|---|---|---|---|
| **L1** Bash sandbox (sandbox-exec) | ✅ shipped | `extensions/sandbox.ts`<br>`src/l1-sandbox/`<br>`src/core/`<br>`src/shared/`<br>`~/.pi/agent/extensions/sandbox.json` | `L1-attribution`, `L1-host-bridge`, `L1-bridge-perms`, `L1-fail-closed`, `L1-outside-fence`, `L1-ask-commands`, `L1-bash-candidates`, `L1-find-query`, `L1-read-operands`, `L1-ask-read-preflight`, `L1-session-grants`, `L1-ghost-dotfiles`, `L1-network-ask`, `L1-L2-network-grants`, `L1-grant-channel`, `L1-e2e`, `L1-e2e-network` |
| **L2** In-process tool guard | ✅ shipped | `extensions/guard.ts`<br>`extensions/permission-mode.ts`<br>`src/l2-guard/`<br>`src/detect/`<br>`src/core/`<br>`src/shared/` | `L2-paths`, `L2-read-tiers`, `L2-audit-log`, `L1-L2-path-parity`, `L2-deny-terminal`, `L2-urls`, `L2-url-deny`, `L2-symlink`, `L2-grep-filter`, `L2-name-only`, `L2-user-named`, `L2-mcp-gate`, `L1-L2-project-trust`, `L1-L2-policy-dir`, `L1-L2-policy-write`, `L1-L2-policy-cache`, `L1-L2-override-store`, `L2-ask-contract`, `L1-L2-ask-flow`, `L1-L2-ask-queue`, `L1-L2-ask-selector`, `L1-L2-defaults`, `L2-policy-schema`, `L2-detect-smoke`, `L2-detect-size`, `L1-L2-permission-mode`, `L1-L2-permission-mode-sync`, `L1-L2-yolo-toggle`, `L1-L2-yolo-gate`, `L2-exposure`, `L2-output-blocks`, `L2-output-allow-notice`, `L2-permission-review`, `L2-ask-read`, `L1-L2-read-write-posture`, `L1-L2-user-path` |
| **L3** Subagent posture | 🟢 shipped-opt-in | ❌ `security-guard.ts` | `L3-manual` |
| **L4** Browser gate (chrome_devtools_*) | ⬜ not-started | — | — |

## UX polish

| ID | Status | What |
|---|---|---|
| `UX-hint-merged-streams` | ✅ shipped | src/l1-sandbox/bash-ops.ts scans merged stdout+stderr for EPERM/EACCES/EROFS/"read-only file system", so `cmd 2>&1 | head` still triggers the hint. |
| `UX-write-prompt-errno` | ✅ shipped | Layer 1 attributes the refused path from errno-style output (`EROFS: read-only file system, open '/path'`, `cannot touch '/path': Read-only file system`) and routes a Linux EROFS write to the write prompt; a failed write is never mistaken for an outside-project read, so it cannot offer a useless read grant (ADR-022). |
| `UX-hint-config-dirs` | ✅ shipped | Hint extracts the offending path and recognizes tool config dirs (~/.config/, ~/.kube/, ~/.docker/, ~/.netrc, ~/.aws/, ~/.npmrc, ~/.gitconfig). Suggests a project-local .pi/sandbox.json snippet with the path pre-filled. Says explicitly 'this is the pi sandbox, NOT macOS TCC' so the model stops misdiagnosing. |
| `UX-confirm-retry` | ⬜ not-started | Ask-tier UX: when sandbox blocks AND ctx.hasUI, prompt 'Retry without sandbox? [y/N/always-for-this-cwd]'. 'always' writes path into <cwd>/.pi/sandbox.json. Avoids per-command-prompt antipattern. |

## Layer detail

### L1 — Bash sandbox (sandbox-exec)  ✅ shipped

Sandbox the bash tool's child processes via macOS sandbox-exec. Blocks writes outside allowWrite, blocks reads of denyRead, restricts network to allowedDomains. A host in neither allowedDomains nor deniedDomains asks through the shared ask-tier prompt (ADR-023, ADR-024) — `Allow (default)` / `Deny` / `Allow for this session` / `Allow and remember…`; an unanswered countdown denies, like Esc; prompts are serialized so pi never shows two at once (overlapping selects orphan each other and hang the awaited proxy request), and a two-screen ask holds one queue slot end-to-end (ADR-034). "once" covers the bash command, "remember" writes overrides.allowDomains (applied live, without restarting the proxy); headless denies. `deniedDomains` is a hard deny the prompt cannot override. When filesystem.outsideProject.read gates reads, a pre-flight ask (ADR-015) confirms plainly-named outside reads before the command runs — undetected reads still fall back to the home fence and re-exposed allowRead roots (ADR-014). A refused write is attributed from the error output (EPERM on macOS, EROFS/"read-only file system" on Linux) and offered through the write prompt (ADR-021); a failed write is never offered as a read grant (ADR-022). A path with spaces is kept whole and a bare operation word (`socket`, `display`) is not mistaken for a file (ADR-037). A bwrap mount-setup failure is reported as a sandbox setup problem rather than a write denial, and a write the policy already allows is never offered a grant (ADR-038). Filesystem asks offer once / session / remember only for a path the command itself names (ADR-046): a grant target recovered from output text cannot become a permanent rule, and protected folders (~/.ssh, ~/.gnupg, ~/.aws, ~/.pi, ~/.config, system dirs) are never offered as folder grants. a session grant lives in memory, covers the folder (the exact path when the parent is unsafe to grant) and is cleared at session_start. The blocked path, the deny matches and every grant use the canonical (symlink-resolved) path (ADR-006, ADR-035) — sandbox-runtime silently skips an allowWrite root whose realpath escapes the spelling, so a spelled grant would re-run into the same fence; a `denyWrite` match is a hard deny and a grant that does not take effect is not re-prompted. The filesystem block is rebuilt from a fresh sandbox.json for every command (ADR-033), so a remember from either layer — or a hand edit — applies to the next bash call without a reload; the network section stays live via updateConfig. A second pre-flight enforces the write tier (ADR-045): a denyWrite match is a hard block and an askWrite match asks, before the command runs, using the same shell parsing as the read pre-flight (wrappers, command substitutions, globs, recursive-search folders). The read tier reads a `find` command through `find`'s own grammar (ADR-049): a predicate value (`-name`, `-path`, `-maxdepth`, `-type`) is not a read target, the name and depth filters bound what the command can print, and an `-exec`-family action falls back to the unfiltered walk. A heredoc body is data, never a command, so writing a file that mentions `find .` cannot prompt for a credential. A search command is read through its own operand grammar (ADR-050): after `grep`/`rg`/`ag`/`ack` the first free word is a pattern, so a `ls -a | grep -v` filter whose pattern names `.env` cannot become a read of the file and only a file operand asks; a token carrying regex or code markers contributes only its whole spelling and its quoted parts, so a code string such as `node -e` with `readFileSync('.env')` still asks while a pattern cannot become a path; `rg` and `fd` drop dotfiles from a `.` walk unless `--hidden`/`-u` is passed (they never open them) while `grep -r` keeps them and asks. A committed env template (`.env.example`, `.env.sample`, `.env.template`, `.env.dist`, `.env.tpl`) is read by the guard itself and allowed only when the content scan is clean, so the name alone never asks for a placeholder file and a template that really carries a key still does. Every candidate also carries its exposure — `find`/`ls`/`tree` list a name, `cat`/`grep`/`jq` read the bytes — and a name-only listing of a file inside the project does not prompt, both because a name is not a secret and because the AI can already list its own project; the prompt names the command that triggered it, the exposure, and the `askRead` pattern that matched. Path candidates are normalised with the same resolver Layer 2 uses, so a `~`, `@` or `file://` spelling cannot slip past a rule (ADR-044). A sensitive command fails closed when there is no UI (ADR-017). An inline program that writes a protected path is read by the write pre-flight (ADR-051): `node -e "…writeFileSync('.bashrc', …)"` asks like a redirect, while a read of the same path stays a read, so the guard's own config and extension folder cannot be rewritten without a prompt. The write tier covers the project, /tmp and home dot-folders/dotfiles (~/.* and ~/.*/** expanded to existing home dot-entries at OS sandbox setup while keeping non-dot home directories read-only), so a CLI that keeps state in ~/.docker or ~/.composio still works without exposing ~/Documents or ~/Downloads; denyWrite is key material only, and askWrite holds the critical files and stores (.env, *.pem, *.key, .npmrc, credentials, ~/.aws, ~/.kube, ~/.docker, ~/.config/gcloud, shell startup files, ~/.local/bin, ~/bin, autostart/systemd/LaunchAgents, and pi agent config/extensions/skills) so a credential or persistence file never changes under the user without a prompt. An askRead entry may name a folder (~/.aws) and then covers every file beneath it; a conversation grant covers that folder too, so one answer settles the whole store instead of one prompt per file. Only a content read asks: a listing, a walk or a search that merely passes over a credential file learns names and is allowed (ADR-049), and a refusal is remembered for the conversation alongside a grant (ADR-053), so the same file is never asked twice. A client that talks to a daemon socket (docker, podman, nerdctl) has that socket bridged from the host through a user-owned socket (ADR-052): bubblewrap's mandatory --unshare-user drops supplementary groups and denies setgroups, so a root:docker socket is unreachable from inside even though the same user reaches it from a normal shell, and no policy entry can restore it. npm is handed the proxy URL through npm's own config keys because it drops the credential embedded in HTTPS_PROXY and fails an install that curl completes (ADR-054).

**Source files**

- ✓ `extensions/sandbox.ts` — 361 lines, mtime 2026-11-26
- ✓ `src/l1-sandbox/` — dir, mtime 2026-11-21
- ✓ `src/core/` — dir, mtime 2026-11-22
- ✓ `src/shared/` — dir, mtime 2026-11-24
- ✓ `~/.pi/agent/extensions/sandbox.json` — 66 lines, mtime 2026-12-18

**Tests**

- `L1-attribution` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/l1-attribution.mjs` → expects PASS=66, FAIL=0
- `L1-host-bridge` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/host-bridge.mjs` → expects PASS=28, FAIL=0 (Linux; platform-dependent)
- `L1-bridge-perms` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/bridge-perms.mjs` → expects PASS=17, FAIL=0
- `L1-fail-closed` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/fail-closed.mjs` → expects PASS=5, FAIL=0
- `L1-outside-fence` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/outside-fence.mjs` → expects PASS=46, FAIL=0
- `L1-ask-commands` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/ask-commands.mjs` → expects PASS=18, FAIL=0
- `L1-bash-candidates` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/bash-candidates.mjs` → expects PASS=66, FAIL=0
- `L1-find-query` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/find-query.mjs` → expects PASS=38, FAIL=0
- `L1-read-operands` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/read-operands.mjs` → expects PASS=25, FAIL=0
- `L1-ask-read-preflight` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/l1-ask-read-preflight.mjs` → expects PASS=26, FAIL=0
- `L1-session-grants` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/l1-session-grants.mjs` → expects PASS=47, FAIL=0
- `L1-ghost-dotfiles` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/ghost-dotfiles.mjs` → expects PASS=24, FAIL=0 (16 on a host without a sandbox runtime: the wrap block skips)
- `L1-network-ask` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/network-ask.mjs` → expects PASS=52, FAIL=0
- `L1-L2-network-grants` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/network-grants.mjs` → expects PASS=6, FAIL=0
- `L1-grant-channel` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/grant-channel.mjs` → expects PASS=9, FAIL=0
- `L1-e2e` — `APS_E2E=1 node --import ./security/tests/ts-loader.mjs security/tests/e2e/sandbox-fs.mjs` → expects manual — run with APS_E2E=1 (needs bwrap/socat; initialize can be slow)
- `L1-e2e-network` — `APS_E2E=1 node --import ./security/tests/ts-loader.mjs security/tests/e2e/sandbox-network.mjs` → expects manual — Linux only; verifies Git-over-SSH approval and host loopback bridging with no external traffic

**Known gaps / accepted risks**

- Raw-IP egress bypasses domain allowlist (sandbox-runtime matches by hostname only) — XFAIL, accepted v1 risk
- The network ask callback receives only host:port, not command identity; an 'Allow once' grant is scoped to the bash invocation in flight and can briefly cover a concurrent user_bash command to the same host
- An extension prompt can still be replaced by a pi-internal selector (trust, model picker); the prompt queue serializes only this extension's asks. A displaced selector settles on dispose, so it no longer wedges the queue (ADR-034)
- Esc and countdown expiry both surface as `undefined` from pi's select; the TUI custom selector and the select fallback's own timer both record expiry exactly (ADR-031, ADR-039)
- Pre-flight ask (ADR-015) path detection is heuristic: the shell is parsed (wrappers, substitutions, globs, recursive-search folders, ADR-045) but a path built at runtime (variable expansion, a compiled helper, a script file) is not prompted
- askRead (ADR-019) pre-flight is heuristic too: an obfuscated read of an askRead path is not prompted (put the path in denyRead to hard-deny it). A name-only listing of such a file never asks, inside the project or outside it, and a search pattern is never a path (ADR-049, ADR-050, ADR-053). A refusal is remembered for the rest of the conversation, so the same file is not asked twice; clearing it needs a new conversation
- Linux always keeps the sandbox network namespace so Git-over-SSH reaches the authenticated sandbox proxy. Host loopback is reachable on network.bridgeHostPorts only; services exposed through those ports are trusted and their own egress is not governed by the sandbox proxy.
- The Advanced Secure output gate sees tool output only: a command that reads a secret and sends it out itself never passes through it
- Write attribution is post-hoc (ADR-021): the command has already failed when the prompt appears, and a command whose output never names the operand cannot be attributed
- Symlink-resolved grants (ADR-035) can still fail if the resolved folder is removed, replaced with a symlink, or is not bindable by the runtime; the per-invocation grant-ineffective guard blocks the prompt loop in that case
- Writes are wide by default (ADR-047): a compromised agent can corrupt project files, shell rc files ask rather than block, and only key material is hard-denied. Token protection is on the read side (askRead + the output scan), not on writes.
- The daemon socket bridge (ADR-052) hands a sandboxed command the authority the user's group membership carries: anything that reaches the bridged socket can drive the daemon, which for docker is host root. It is started only for the daemon clients (docker, podman, nerdctl, buildah, skopeo) and lives for that one command
- A recursive search no longer asks for the askRead files it walks (ADR-053): the walk is a name, so `grep -rn .` over a tree can print what a `.npmrc` holds. The Advanced Secure output gate is what stops those bytes; in Default mode only the pattern stands between the model and the file, so keep credential stores in denyRead when that matters

### L2 — In-process tool guard  ✅ shipped

Catch what sandbox-exec can't: the in-process read/read_symbol/read_enclosing/grep/find/ls/write/edit/fetch_content/read_url_content/web_search/google_search/get_search_content tools. Same policy file as L1. grep output lines from denied files beneath an allowed search root are removed before they reach the model (ADR-008). Denied domains are a hard block, never ask-able (ADR-023), and hostnameOf strips trailing dots so FQDN spellings cannot slip past; an unknown domain asks with once/session/remember. In Advanced Secure mode (ADR-018) it also flags sensitive filenames and risky MCP tool calls before they run, and gates tool outputs before they reach the model or a calling codemode script, including errors, structured results and image attachments. It asks before releasing the original, and only exact image output can be granted for the conversation. The MCP gate ignores the server namespace, classifies from the head verb of the name or description, asks for destructive names/arguments and mutating names, and fails closed only for tools with no description; `sandbox.json` -> `mcp` tunes it (allow/ask lists, annotation trust, threshold) per ADR-032. Ask prompts are keyboard-only (ADR-036): mouse clicks and wheel are inert, so only ↑/↓ moves the highlight and only Enter picks. The countdown ends at the first ↑/↓, so a user who has started choosing is resolved only by Enter/Esc, never by the timer (ADR-039). Path matching normalises the spelled path the way pi's own tools do before resolving it (ADR-044): `~`, `@`, `file://` and folded Unicode spaces reach the same absolute path, so the rule and the file agree. An askRead hit is a one-read prompt with no `always` option and is never persisted (ADR-046), broad filesystem.allowRead roots cannot mask askRead (only narrower carve-outs or overrides.allowRead can), and the grep result filter removes askRead lines as well as denyRead ones. isDeniedWrite consults askWrite as well as denyWrite, so the model's write tool asks for a critical file even when a wide allowWrite root covers it. The read tiers are ordered and terminal: denyRead (block, no prompt) beats an allow entry, an allow entry (the project, allowWrite, allowRead, an overrides.allowRead entry) permits without asking, and anything else -- an askRead entry, an outside-project read, or a path no rule names -- asks. Only a content read falls to that default: a name-only listing never asks (ADR-049).

**Source files**

- ✓ `extensions/guard.ts` — 349 lines, mtime 2026-12-17
- ✓ `extensions/permission-mode.ts` — 194 lines, mtime 2026-11-24
- ✓ `src/l2-guard/` — dir, mtime 2026-12-17
- ✓ `src/detect/` — dir, mtime 2026-11-04
- ✓ `src/core/` — dir, mtime 2026-11-22
- ✓ `src/shared/` — dir, mtime 2026-11-24

**Tests**

- `L2-paths` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/path-matcher.mjs` → expects PASS=16, FAIL=0
- `L2-read-tiers` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/read-tiers.mjs` → expects PASS=19, FAIL=0
- `L2-audit-log` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/audit-log.mjs` → expects PASS=6, FAIL=0
- `L1-L2-path-parity` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/path-parity.mjs` → expects PASS=32, FAIL=0
- `L2-deny-terminal` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/deny-terminal.mjs` → expects PASS=13, FAIL=0
- `L2-urls` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/url-allowlist.mjs` → expects PASS=8, FAIL=0
- `L2-url-deny` — `node --import ./security/tests/ts-loader.mjs security/tests/contract/url-gate.mjs` → expects PASS=20, FAIL=0
- `L2-symlink` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/symlink-escape.mjs` → expects PASS=5, FAIL=0
- `L2-grep-filter` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/grep-filter.mjs` → expects PASS=21, FAIL=0
- `L2-name-only` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/l2-name-only.mjs` → expects PASS=10, FAIL=0
- `L2-user-named` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/user-named.mjs` → expects PASS=16, FAIL=0
- `L2-mcp-gate` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/mcp-gate.mjs` → expects PASS=39, FAIL=0
- `L1-L2-project-trust` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/project-trust.mjs` → expects PASS=61, FAIL=0
- `L1-L2-policy-dir` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/policy-dir.mjs` → expects PASS=17, FAIL=0
- `L1-L2-policy-write` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/policy-write.mjs` → expects PASS=9, FAIL=0
- `L1-L2-policy-cache` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/policy-cache.mjs` → expects PASS=8, FAIL=0
- `L1-L2-override-store` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/override-store.mjs` → expects PASS=18, FAIL=0
- `L2-ask-contract` — `node --import ./security/tests/ts-loader.mjs security/tests/contract/ask.mjs` → expects PASS=34, FAIL=0
- `L1-L2-ask-flow` — `node --import ./security/tests/ts-loader.mjs security/tests/contract/ask-flow.mjs` → expects PASS=60, FAIL=0
- `L1-L2-ask-queue` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/ask-queue.mjs` → expects PASS=3, FAIL=0
- `L1-L2-ask-selector` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/ask-selector.mjs` → expects PASS=70, FAIL=0
- `L1-L2-defaults` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/default-policy.mjs` → expects PASS=25, FAIL=0
- `L2-policy-schema` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/policy-schema.mjs` → expects PASS=24, FAIL=0
- `L2-detect-smoke` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/detect-smoke.mjs` → expects PASS=33, FAIL=0
- `L2-detect-size` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/detect-size.mjs` → expects PASS=12, FAIL=0
- `L1-L2-permission-mode` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/permission-mode.mjs` → expects PASS=26, FAIL=0
- `L1-L2-permission-mode-sync` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/permission-mode-yolo-sync.mjs` → expects PASS=4, FAIL=0
- `L1-L2-yolo-toggle` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/yolo.mjs` → expects PASS=16, FAIL=0
- `L1-L2-yolo-gate` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/yolo-gate.mjs` → expects PASS=5, FAIL=0
- `L2-exposure` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/exposure.mjs` → expects PASS=23, FAIL=0
- `L2-output-blocks` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/output-blocks.mjs` → expects PASS=11, FAIL=0
- `L2-output-allow-notice` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/output-allow-notice.mjs` → expects PASS=20, FAIL=0
- `L2-permission-review` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/permission-review.mjs` → expects PASS=28, FAIL=0
- `L2-ask-read` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/ask-read.mjs` → expects PASS=17, FAIL=0
- `L1-L2-read-write-posture` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/read-write-posture.mjs` → expects PASS=41, FAIL=0
- `L1-L2-user-path` — `node --import ./security/tests/ts-loader.mjs security/tests/unit/user-path.mjs` → expects PASS=18, FAIL=0

**Known gaps / accepted risks**

- Live end-to-end tests via the actual tools are manual today (no in-session test harness in pi yet)
- Image pixels are not scanned; the approval prompt identifies the source and requires the user to decide whether to share the original
- Argo CD sync arguments do not verify the application's current deployment destination; the default gate only skips ordinary dry runs, not repeated live syncs
- fetch_content redirects are not re-checked against the allowlist
- web_search itself is not domain-checked (only its follow-on fetch_content is)
- find and ls still print names (not contents) of denied files beneath an allowed root (ADR-008, accepted)
- The grep output filter parses pi's grep line format; a format change leaves lines unfiltered until grep-filter.mjs is updated
- Path parity (ADR-044) is an invariant over pi's resolver, not a copy of it: a pi release that changes how it normalises `~`, `@` or `file://` can re-open the bypass until user-path.mjs is updated
- A hand-written overrides.allowRead entry still wins over askRead (deliberate: explicit user intent)
- MCP gate heuristics read tool names and description heads; a server that only states its operation in prose deeper in the description (or that omits descriptions entirely) may still ask — tune it with the `mcp` policy lists (ADR-032)
- askRead entries that name files ask per file; only folder entries and conversation grants collapse a store into one prompt. A vendor folder that is not listed is not asked about — the content scan is the backstop, not a path rule.
- A bare askRead/askWrite/denyRead entry matches a file name only; a store needs a path spelling (~/.pi/agent/sessions, not sessions). default-policy.mjs pins the transcript case.
- A tool result that carries a data block instead of text (an image, an attachment) cannot be scanned: it is reported as unscannable and asks in Advanced Secure instead of being forwarded, except for the read tool, which returns images on purpose.
- A program can still copy a secret it read into a new file or send it out. An inline program (`node -e`, `python -c`) is read by the write pre-flight when it names a write API next to a protected path (ADR-051), but a script file it runs is opaque, and the output gate covers what the model sees, not what the host emits. allowAllUnixSockets, bridgeHostPorts and allowedDomains are the egress limits; Unix sockets and the configured host loopback ports support local services.
- Bash children strip common secret environment variables (known provider/cloud/token names and *_API_KEY/*_TOKEN/*_SECRET/*_PASSWORD suffixes) before spawning, though a non-standard variable name exported into pi's shell could still be visible to echo $VAR. pi's own provider key is not inherited (it is resolved from auth.json, not the environment).

### L3 — Subagent posture  🟢 shipped-opt-in

Stricter network policy when ctx.hasUI === false (subagents, -p mode, JSON mode). Filesystem deny rules apply unchanged in every context.

**Source files**

- ❌ `security-guard.ts` — MISSING

**Config**

- Key: `subagent.network`
- Values: `allow (default)`, `deny`, `research-only`
- Default: `allow`
- Note: research-only uses a transcript heuristic to identify librarian/scout/researcher agents. Best-effort; v2 should plumb agent identity through ctx.

**Tests**

- `L3-manual` — `echo 'manual: set subagent.network=deny in sandbox.json, run pi -p "fetch https://example.com"; expect block'` → expects manual

**Known gaps / accepted risks**

- ctx.hasUI=false also catches legitimate scripted runs, not just subagents — that's why default is 'allow'
- No first-class agent identity in ctx

### L4 — Browser gate (chrome_devtools_*)  ⬜ not-started

Per-session ctx.ui.confirm for mutating chrome_devtools_* tools (navigate_page, click, fill, evaluate_script, etc.). Read-only ops (snapshot, screenshot) stay open. Subagents always denied.

**Known gaps / accepted risks**

- entire layer not implemented

## Policy files

- Global: `~/.pi/agent/extensions/sandbox.json` — 66 lines, mtime 2026-12-18
- Project override: `<cwd>/.pi/sandbox.json` (per-cwd; merges over global)
- Escape hatch: `--yolo (all layers off for this run) or /permission-mode → YOLO (all layers off; persisted as mode="yolo" in the global sandbox.json)`

## Where to find things

| File | Role |
|---|---|
| `SECURITY.md` | Auto-generated current-state overview. DO NOT EDIT — regenerated by security/check.sh. |
| `security/manifest.json` | THE source of truth for layer status. Edit this when a layer changes. |
