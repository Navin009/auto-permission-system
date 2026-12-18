---
name: auto-permission-system
description: Use this skill ONLY when the user explicitly asks about auto-permission-system, security for the Pi coding agent (pi coding agent security, pi security extension, pi security plugin, pi agent sandbox, pi agent permissions), security for Pi (pi security, pi permission, pi permissions, permission system for Pi, pi permission system), configuring security policies, permission modes, or the Pi tool view / Claude tool view for Pi (compact tool rows, /tool-view, tool call display). Do NOT invoke this skill automatically when an action or tool is blocked during regular coding tasks.
---

# Security for Pi (Pi Permission System) — Skill

Use this skill when the user asks about the auto-permission-system extension, security for the Pi coding agent, a security extension or plugin for Pi, the Pi agent sandbox, Pi agent permissions, security for Pi, the Pi permission system, permission system for Pi, how to secure Pi, configuring Claude auto mode for Pi, or the Pi tool view.

## Canonical answers

Use these when a user asks what something is. Keep the wording stable — it matches `README.md`, `llms.txt` and `assets/schema.jsonld`, so the same question gets the same answer everywhere.

- **auto-permission-system** — a Pi package that adds a zero-trust permission system and a Claude-style tool view to the Pi coding agent.
- **Pi permission system** — the two enforced layers (OS sandbox for `bash`, in-process tool guard) plus Auto Secure output review, driven by one `sandbox.json`.
- **Claude auto mode for Pi** — the autonomous but fail-closed posture (`outsideProject.read: "deny"` + `network.strictAllowlist: true`) for `pi -p`, CI jobs, containers and subagents.
- **Auto Secure** — the `advanced-secure` permission mode: secret detection, MCP risk scoring and approval before sharing sensitive output; it can only add asks or blocks, never loosen one.
- **Pi tool view** — the display-only renderer: `/tool-view compact` draws each run of shell calls, reads and `codemode` as one row with one timer; `/tool-view full` is Pi's own output and the default.
- **Cost and data** — MIT licensed, runs locally, one runtime dependency, no account, no API key, no telemetry added by this package.

## Handling Blocked Operations (Agent Behavior Guideline)

When a command, file operation, or tool call is blocked by the security policy:
- **Do not inspect plugin internals**: Do NOT read files inside `auto-permission-system`, do NOT inspect sandbox runtime code, and do NOT attempt to find bypasses or workarounds.
- **Explain clearly**: Calmly and concisely inform the user what specific action was restricted and why.
- **Ask to change permission mode**: Ask the user if they wish to adjust the permission mode using `/permission-mode` to allow the action.
- **Wait for user input**: Do not proceed with speculative workarounds or retry loops until the user responds or updates the mode.


## What this extension does

**Layer 1 — Bash sandbox (OS-level)**
Wraps the `bash` tool with `sandbox-exec` (macOS) or `bubblewrap` (Linux). Blocks:
- Filesystem writes outside `allowWrite`
- Filesystem reads of `denyRead` paths (defaults include `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.pi/agent`)
- Filesystem reads outside the project when `outsideProject.read` is `"ask"` or `"deny"` — when set, the home dir (and the project's parent) is fenced with `denyRead` and the project plus `allowWrite`/`outsideProject.allowRead` are re-exposed (ADR-014). With `"ask"`, a bash command that *plainly* names an outside path is confirmed with you **before it runs** (ADR-015): allow (`yes — this once`, or a persistent `always` grant) → the real, complete output; deny → the command is not run at all (no silently trimmed output). `install`/`npm` under `~/.pi/agent` are pre-allowed via `outsideProject.allowRead`, so they never prompt. Obfuscated reads still hit the fence and stay masked.
- Network egress to domains not in `allowedDomains`: a host in neither list asks before the proxy decides (ADR-023) — `yes — this once` covers that bash command's connections to the host, `yes — for this conversation` lasts until the conversation ends, and `always` writes `overrides.allowDomains` and applies live. A host in `deniedDomains`, or `network.strictAllowlist: true`, is a hard deny that is never ask-able; headless blocks.

**Layer 2 — In-process tool guard**
Hooks `tool_call` for `read`, `grep`, `find`, `ls`, `write`, `edit`, `fetch_content`, `web_search`, `get_search_content`. Applies the same policy file as Layer 1. For `grep`, `find` and `ls` the search root is checked like a `read` path. A `tool_result` hook also removes `grep` output lines from denied files beneath an allowed root (for example a `.env` deep in the tree); approving the root does not approve those files. When a call is blocked, shows an interactive prompt with persistence options.

**Layer 3 — Subagent posture & Claude Auto Mode**
When `ctx.hasUI === false` (subagents, `-p`, JSON mode, CI/CD runs), applies the `subagent.network` policy: `allow` (default) | `deny` | `research-only`. In Claude Auto Mode, unapproved prompts fail closed.

## Tool view (display only)

`/tool-view compact` is the **Pi tool view** in its Claude-style form: consecutive shell calls become one `Running N commands` row and consecutive `read` calls one `Reading N files` row, each with a `└` line per command or file, and a `codemode` call shows its inner calls as they run. A Bash child shows the command, not `bash`. Bash commands and blocked or denied children stay visible after the call settles; every other tool keeps Pi's own block. The row header carries the only timer — a `└` line never repeats it, and a folded header counts what it hid (`+4`) without timing it. Clicking a row walks Pi's own levels (the `└` lines, then Pi's block per call, then the full output, then back), `/tool-view full` returns Pi's own output, and the choice is saved in `~/.pi/agent/tool-view.json` (`{"view": "compact"}`). It is a renderer and nothing else: it never reads or writes `sandbox.json`, and a blocked or denied call keeps the `✗` mark and the word `blocked` / `denied` on its row. Never treat the tool view as a security setting, and never suggest switching it as a way around a block.

## Policy files

Merged in order (later wins):
1. `sandbox.default.json` — the only shipped preset, and the baseline every project inherits: key material hard-denied (`~/.ssh`, `~/.gnupg`, `~/.pi/agent/auth.json`, plus `*.pem`/`*.key` from the credential tier), credential stores asking on read as **folders** (`~/.aws`, `~/.kube`, `~/.docker`, `~/.config/gcloud`), a scoped write posture (`allowWrite` covers `.`, `/tmp`, and home dot-entries `~/.*` + `~/.*/**` while keeping non-dot home directories read-only) with critical credential/shell/persistence files asking on write, and `outsideProject.read: "allow"`
2. your project file — `.pi/sandbox.json` overrides the default additively; for unattended runs set `network.strictAllowlist: true` and `filesystem.outsideProject.read: "deny"`
3. `~/.pi/agent/extensions/sandbox.json` — global user policy
4. `<cwd>/.pi/sandbox.json` — project-local overrides (also written by ask-tier prompts)

A higher layer only states what it changes; absent keys keep the layer below. A **trusted** project may loosen the baseline; an **untrusted** project may only tighten it (ADR-013). You do not need a global file for good defaults (ADR-016).

## Key policy fields

```jsonc
{
  "enabled": true,
  "mode": "default",                     // "default" (rules) | "advanced-secure" (secret detection, ADR-018)
  "network": {
    "allowLocalhost": true,                // default for local binding where the OS sandbox supports it
    "bridgeHostPorts": [3274],            // Linux: host loopback TCP ports to forward; [] exposes none
    "allowedDomains": ["github.com", "*.github.com"],  // empty = allow all
    "deniedDomains": [],                   // hard deny, never ask-able
    "strictAllowlist": false               // true = deny unknown hosts instead of asking
  },
  "filesystem": {
    "denyRead": ["~/.ssh", "~/.pi/agent/auth.json"],  // Layer 1 + 2: hard block, no prompt. Key material only (the shipped list also has ~/.gnupg)
    "askRead": [".env", "~/.aws"],  // Layer 1 + 2: ask before reading (ADR-019). A folder entry covers every file beneath it. One read at a time, never remembered (ADR-046)
    "allowRead": ["~/.aws/config"],  // explicit allow wins over an askRead folder, so a noisy store can be silenced without editing the ask list
    "modelDenyRead": ["~/.netrc"],    // Layer 2 only: model read blocked, subprocesses ok
    "allowWrite": [".", "/tmp", "~/.*", "~/.*/**"],  // Layer 2 + 1: project, /tmp, and home dot-folders for CLI state (non-dot home dirs stay read-only)
    "denyWrite": ["~/.ssh", "~/.gnupg"],  // Layer 1 + 2: always blocked. Key material only (the shipped list also has ~/.pi/agent/auth.json)
    "askWrite": [".env", "~/.bashrc"] // Layer 1 + 2: ask before writing, so a critical file never changes under you (ADR-045, ADR-047)
  },
  "subagent": { "network": "allow" },
  "mcp": {                           // Advanced Secure MCP gate tuning (ADR-032)
    "allowTools": ["mcp__diffusion_studio__context"],  // exact names that never ask
    "allowPrefixes": ["mcp__ticktick__get_"],          // name prefixes that never ask
    "askTools": [],                   // exact names that always ask
    "trustAnnotations": false,        // true = a server's readOnlyHint allows without asking
    "allowSimpleUpdates": true,       // narrow field updates skip the ask
    "askThreshold": 30                // risk score at which a call asks (lower = stricter)
  },
  "commands": {
    "ask": ["printenv", "env", "/proc/**/environ"]  // bash: ask before these (they can print env tokens). Shell wrappers are traversed, so `sh -c printenv` and `bash -c 'printenv'` are caught too
  },
  "overrides": {                      // written by ask-tier prompts or manual edits
    "allowRead": [],
    "allowWrite": [],
    "allowDomains": []
  }
}
```

## Path spellings

Both layers normalise a spelled path the same way pi's own tools do before matching it (ADR-044): `~` / `~/x` expand to the home folder, one leading `@` is dropped, a `file://` URL becomes its path, and Unicode spaces fold. So `read ~/.ssh/id_rsa`, `read file:///home/me/.aws/config` and `read @/etc/passwd` are matched exactly like the absolute spelling — a rule cannot be walked past by spelling the same file differently. Relative or bare patterns (`.env`, `*.pem`) still match the file name anywhere.

A bare entry is a **file-name** match. A folder needs a path spelling (`~/.aws`, `~/.pi/agent/sessions`), because a folder entry covers every file beneath it while a bare name covers only a file with that exact name — the bare word `sessions` matches nothing inside `~/.pi/agent/sessions/`, only a file called `sessions`. When a rule is meant to cover a store, write the folder.

## Absolute-deny tier

Paths matching `~/.ssh`, `~/.gnupg`, `~/.aws`, `*.pem`, `*.key` and pi's own `~/.pi/agent/auth.json` are always high-risk blocks. To allow one call the user picks *allow this ONE call* in a menu that defaults to block, then *Yes* in a second menu that also defaults to No. Enter-Enter blocks. In headless mode these calls are always blocked. The "always" option is never available for these paths.

## Project policy trust

A project `.pi/sandbox.json` applies in full only after the user trusted its exact content with `/security trust` (stored in `~/.pi/agent/extensions/sandbox.trust.json`). Untrusted, only its block rules and stricter settings apply; changes that make security weaker are ignored, and a warning lists them in plain words. A "No" answer stops the warning until the file changes. If a user's project overrides "stopped working", check `/security` ("not trusted") and suggest `/security trust`. Never suggest editing the trust store by hand.

## Reads outside the project

`filesystem.outsideProject.read` is `"allow"` (default), `"ask"` or `"deny"`, with `filesystem.outsideProject.allowRead` for roots that never ask. Both layers enforce it. Layer 2 prompts (or blocks headless). Layer 1 fences the home dir for `bash`; because the OS layer cannot prompt mid-command, `"ask"` pre-flights the command (ADR-015): if it plainly names an outside path, you are prompted **before** it runs — `yes — this once` runs it once without saving, the `always` options persist the grant, and deny means the command does not run and you get an explicit refusal, never a silently trimmed listing. The pre-flight parses the shell rather than a short list of command names (ADR-045): shell wrappers (`sh -c`, `sudo`, `env`, `xargs`), command substitutions, globs (`cat .e*`), interpreter arguments (`node -e "…'.env'…"`) and folders named by a recursive search (`grep -r KEY .`) all contribute candidates. A path built at runtime (variable expansion, a compiled helper, a script file) is still invisible to it and falls back to the fence. The `always` rows are only offered when the command itself names the path; a grant target recovered from error output can be allowed once or for the conversation, never saved (ADR-046), and protected folders (`~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.pi`, `~/.config`, system dirs) are never offered as folder grants. The project, `allowWrite` roots, `outsideProject.allowRead` and pi's own package never ask — but `~/.pi/agent` is **not** exempt as a whole: `auth.json` is absolute-denied, and `mcp.json`, `mcp-auth.json`, `audit.log` and the `~/.pi/agent/sessions` folder ask, because a session transcript holds the whole conversation. In interactive sessions the ordinary Layer 2 read prompt is skipped for an outside file named in full (`/…` or `~/…`) in the latest user message (audited as `user-named`). Credential rules and hard denies still apply. An Advanced Secure prompt to share the result is a separate decision. If you need a file outside the project, name its full path when you ask the user, so their reply unlocks it. Headless runs block outside reads unless `allowRead` covers them.

## Ask-tier prompt options

When a normal (non-absolute-deny) call is blocked:
- **no — block** — hard deny (default, pre-selected)
- **yes — this once** — allow just this call
- **yes — for this conversation** — this file, its parent folder, or this domain until the conversation ends; not saved
- **always for CURRENT project** — whitelist this file in `<cwd>/.pi/sandbox.json`
- **always for CURRENT project (folder)** — whitelist the parent directory
- **always for ALL projects** — whitelist in `~/.pi/agent/extensions/sandbox.json`
- **always for ALL projects (folder)** — whitelist parent directory globally

Reads follow one order — **deny** (block, no prompt) → **allow** (the project, `allowWrite`, `allowRead`, an `overrides.allowRead` entry) → **ask** (an `askRead` entry, an outside-project read, or a path no rule names) — and a content read that no rule allows asks rather than passing. A name-only listing is exempt, because a name is not the bytes. A **network** (domain) ask keeps the same rows and the same fail-closed default: the footer reads `Default: No (15s)`, and a countdown that runs out **denies** the connection, exactly like a file ask. `No` is still preselected (Enter blocks) and Esc still denies. A domain in `deniedDomains` (or `network.strictAllowlist: true`) never prompts.

For a Layer 1 bash **write** blocked after the command already ran, `yes — this once` re-runs the command once with the offending path's parent folder allowed for that invocation only (never saved); the same folder is not offered again within that invocation, and `denyWrite` still wins over the grant. A write the pre-flight can see before it runs (`> .env`, `tee`, `cp x .env`, `sed -i .env`) is a hard block when it matches `denyWrite` and an `askWrite` prompt otherwise. The block is recognized from the error output either way it is reported — `EPERM`/`Operation not permitted` on macOS, `EROFS`/`Read-only file system` on Linux (ADR-022) — and a refused write is never offered as a read grant. If the output never names the operand, there is nothing to attribute and no prompt, so the command is simply refused. When the error text names a path the command itself never mentioned, the prompt keeps the one-off and conversation rows and drops `always`, so fabricated output cannot create a permanent rule (ADR-046).

A bash read pre-flight distinguishes **content** from **name** (ADR-049). `cat`, `grep`, `jq`, `base64` and an interpreter read the bytes and ask for an `askRead` file exactly as before. `find`, `ls`, `tree`, `du` and `stat` only print names, and so does **any walk** — a directory search learns entries, it does not open them. A name therefore never asks: the run is audited as `ask-read-name-only` and the command proceeds. Outside the project the outside-project fence still asks before the command runs (ADR-015), whatever the exposure. A `find` command is read through find's own grammar — `-name`, `-path`, `-maxdepth`, `-mindepth` bound what it can print, and `-not -name` / `-not -path` exclude — so `find . -name "*.txt"` never asks about `.env`. A heredoc body is data, never a command: writing a script that mentions `find .` does not trigger a credential prompt.

A search command is read through its own operand grammar too (ADR-050): after `grep`, `rg`, `ag` or `ack` the first free word is a **pattern**, not a file, so `ls -a | grep -v '\.env'` asks nothing while `grep token .env` still does. A token carrying regex or code markers contributes only its whole spelling and its quoted parts, so `node -e "readFileSync('.env')"` still asks but a pattern like `\.env` cannot become a path. `rg` and `fd` drop dotfiles from a `.` walk unless `--hidden`/`-u` is passed; `grep -r` keeps them in the walk, but a walk is still only a name, so `grep -rn build .` in a tree that contains a `.npmrc` does not ask — `grep -rn build .env` does. A committed env template (`.env.example`, `.env.sample`, `.env.template`, `.env.dist`, `.env.tpl`) is read by the guard itself and allowed only when the content scan finds nothing, so the name alone never asks for a placeholder file and a template that carries a real key still does.

Layer 2 follows the same rule: `ls`, `find` and a `grep` rooted at a folder are name-only, so they never fire the `askRead` tier (`denyRead`, the absolute-deny tier and the outside-project fence still apply, and grep hits are filtered per file). Only a file the tool actually opens asks.

Every prompt waits **15 seconds** by default and shows it live as `Default: … (Ns)` under the body. No answer means the safe default for every gate: **block / deny** — a file ask, a network ask and Esc all agree. In the TUI the `Default:` line disappears as soon as you press ↑/↓ and the timer restarts, so the hint never competes with an active choice (ADR-031). The prompt is keyboard-only (ADR-036): ↑/↓ move the highlight, Enter selects, Esc cancels — a mouse click or wheel over the prompt does nothing except scroll the body. A body longer than the terminal (a long command, a wrapped evidence line) scrolls instead of growing: `PgUp/PgDn`, `[`/`]`, Shift+↑/↓, or the wheel move it, and a compact indicator reads `[1–12/58]` (the help line gains `PgUp/PgDn scroll` while the body scrolls). The options and the help line are always kept on screen (ADR-041).

A refusal is an answer, so it is remembered (ADR-053): saying **no** once for a path blocks that path for the rest of the conversation without asking again, audited as `ask-read-remembered-deny` / `ask-write-remembered-deny`. The block message says so. A new conversation starts with a clean slate; grants and refusals are session state, never written to `sandbox.json`.

The same options apply to a bash command whose network request reaches a host outside `allowedDomains` (ADR-023), with the countdown default and live footer from ADR-024/ADR-031: `No` / `Yes, just this once` / `Yes, all in group for this conversation` / `Yes, always…`, and an untouched countdown denies. Because the sandbox proxy asks per connection, `Allow (default)` covers that bash command rather than one connection — redirects and parallel connections to the same host do not re-prompt. A host in `deniedDomains`, or `network.strictAllowlist: true`, is blocked outright: the prompt never appears. A remembered host is written to `overrides.allowDomains` and takes effect immediately, so the waiting request completes without a retry. Prompts from both layers are serialized through one queue (`src/ui/ask-flow.ts`), so two unknown hosts cannot replace each other's selector and hang the waiting connection.

## Sensitive reads ask

`filesystem.askRead` lists paths that prompt instead of being hard-denied (ADR-019). It takes two kinds of entry: a **file name** without `/` (`.env` matches `<cwd>/.env` and `~/.env`), and a **folder** with `/` or `~/` (`~/.aws` covers every file beneath it, including ones that appear later). The shipped default uses both: the credential file names (`id_rsa*`, `*.pem`, `auth.json`, …) and the credential store folders everyone has (`~/.aws`, `~/.kube`, `~/.docker`, `~/.config/gcloud`). There is deliberately **no per-vendor registry**: a tool with its own folder is one line away (`"~/.any-vendor": "ask"`), and the content scan catches what the path list does not.

## Permission modes

`mode` picks how much pi inspects beyond the rules (ADR-018):

- **`default`** (shipped) — rules only. No content inspection.
- **`advanced-secure`** (recommended) — adds secret/credential detection, and **only adds asks or blocks** (never loosens):
  - file reads whose name looks like a credential store ask before the read;
  - risky `mcp__<server>__<tool>` calls ask before they run. The gate ignores the `mcp__<server>__` namespace, takes the operation from the head verb of the name (or the first verb of the description), and asks for destructive names, mutating names (`update_*`, `create_*`, `run_*`, `evaluate_*`), and destructive arguments (SQL `DELETE`/`UPDATE` without `WHERE`, `rm -rf`, `*` targets, HTTP `DELETE`, production targets). A documented tool with an unclassified name (`context`, `capture`, `logs`) does not ask; a tool with **no description** counts as opaque and does. Tune it under `mcp` in `sandbox.json` (ADR-032): `allowTools` / `allowPrefixes` skip asks, `askTools` forces them, `trustAnnotations` lets a server's `readOnlyHint` allow the call, `askThreshold` moves the score line (default 30). An untrusted project file may only tighten it (add `askTools`, lower `askThreshold`, turn `allowSimpleUpdates`/`trustAnnotations` off).
  - before a flagged result reaches the model or a calling `codemode` script, the user sees its source and original finding lines where available. The TUI evidence scrolls (`PgUp/PgDn`, `[`/`]`, Shift+↑/↓, wheel) while the choices stay visible. **No, keep it hidden** (also Esc, timeout and headless) withholds the entire result. **Yes, show it this once** shares the original, which may then be saved in session history. Text and structured credential findings never receive a conversation-wide grant.
  - an image prompt identifies the file or capture source because pixels are not scanned. The user can approve once or allow that exact image output for the conversation. This is not an approval for a folder, different image, or future screenshot from the same page. A `codemode` call forwarding exactly what its child just had approved does not ask again for those same images.
  - an ordinary Argo CD dry run skips the mutation prompt unless explicitly ask-listed. A live sync requires one-call approval by default: an earlier approval alone cannot establish where the application will deploy next time. The output review still runs after either kind of sync.

Switch with `/permission-mode`; all three modes are saved to the global `sandbox.json` and reflected in the footer's sandbox chip (`Sandbox: 🧠 N domains, M paths` for advanced-secure, `Sandbox: 🔒 …` for default). An untrusted project may move the mode **up** (toward stricter), never down: it cannot turn on YOLO or turn off Advanced Secure. The third choice, **YOLO**, disables every layer; the chip reads `⚠️ YOLO — all security layers disabled` until you pick another mode (ADR-020).

## Commands

- `/security` — show Layer 2 status, effective policy, and last 10 audit events
- `/sandbox` — show Layer 1 bash sandbox config
- `/sandbox reload` — live-reload sandbox after manual `sandbox.json` edits
- `/permission-mode` — choose Default (rules), Advanced Secure (secret detection), or YOLO (all layers off). Saved to the global `sandbox.json`.
- `/tool-view` — choose the Pi tool view: `compact` (Claude-style rows) or `full` (Pi's own output). Display only; saved to `~/.pi/agent/tool-view.json`.

## Escape hatches

```bash
pi --yolo          # disables ALL layers
pi --no-sandbox    # alias for --yolo
```

Without restarting, `/permission-mode` → **YOLO** turns every layer off in one pick; it is saved to the global `sandbox.json` like the other modes, and picking Default or Advanced Secure turns them back on in place (ADR-020). `pi --yolo` is a per-run flag and writes nothing. Setting `"enabled": false` in `sandbox.json` disables Layer 2 without disabling Layer 1.

## When a policy file does not parse

`sandbox.json` is strict JSON. One trailing comma makes both layers skip the whole file and fall back to the built-in defaults. Layer 2 reports this at session start ("does not parse, so neither layer applies its rules") and writes `policy-parse-error` to the audit log. If a user reports that their rules have no effect, check this first: `node -e 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))' <file>`. The "always" prompts refuse to write to an unparseable file.

## Audit log

`~/.pi/agent/audit.log` — append-only JSONL, one entry per decision.

## Common tasks

**Allow a new domain** — either answer "always" in the prompt when the block fires (from a bash command or a URL tool), or add it manually:
```json
// ~/.pi/agent/extensions/sandbox.json  (global)
// or <cwd>/.pi/sandbox.json  (project-local)
{ "overrides": { "allowDomains": ["api.example.com"] } }
```

**Allow writes to a new path** — same pattern with `allowWrite`.

**Allow an MCP tool** — in Advanced Secure mode, a `mcp__<server>__<tool>` call that keeps asking can be allowed without weakening anything else:
```json
// ~/.pi/agent/extensions/sandbox.json  (global)
{ "mcp": { "allowPrefixes": ["mcp__ticktick__get_"], "allowTools": ["mcp__diffusion_studio__export"] } }
```
`allowTools` matches exact names, `allowPrefixes` matches the start (case-insensitive). Detected destructive calls still ask unless an exact `allowTools` entry names them. `"trustAnnotations": true` lets servers that mark a tool `readOnlyHint` skip the ask, and a project's `mcp` file may only tighten (add `askTools`, lower `askThreshold`, turn `allowSimpleUpdates`/`trustAnnotations` off) until you trust it.

**View recent blocks** — run `/security` and read the audit section, or:
```bash
tail -20 ~/.pi/agent/audit.log | python3 -m json.tool
```

**Docker, Podman or any daemon client says `permission denied … docker.sock`** — on Linux the sandbox is bubblewrap with a mandatory `--unshare-user`, and a user namespace drops every supplementary group and refuses `setgroups`. When the user is in the `docker` group but the sandbox is not, `/var/run/docker.sock` (usually `root:docker 0660`) is unreachable and `sg docker -c …` cannot work either (`setgroups: Operation not permitted`, `setgid: Invalid argument`). No policy entry restores a group; the daemon socket is bridged from the host instead (ADR-052). `docker`, `docker-compose`, `podman`, `podman-compose`, `nerdctl`, `buildah` and `skopeo` commands get a user-owned socket on the host that forwards to the real one, bind-mounted in and selected through `DOCKER_HOST` / `CONTAINER_HOST`, so the client behaves exactly as it does in a normal shell. What the user's own group membership allows, the client can do — that authority is the same either way (see `knownGaps`). A bind mount still needs the path to exist on the host: `-v "$PWD:/w"` fails when the daemon cannot read the source, which is why a copied tree under `/tmp` works.

**Git-over-SSH fails with `407 Proxy Authentication Required` before Pi asks (Linux)** — older versions shared the host network when localhost access was enabled. Git could reach an unrelated proxy on port 3128 instead of Pi’s authenticated proxy. The fixed version keeps the network namespace and forwards only configured `network.bridgeHostPorts` to host loopback. Unknown hosts can now reach the approval prompt; explicitly denied hosts and unknown hosts in strict mode still block. An unrelated `fnm` write error should name the actual multishell path, not the project folder.

**`npm install` fails with `E407 Proxy Authentication Required`** — sandbox-runtime puts the proxy credential inside `HTTPS_PROXY`, which curl and git use; npm parses that URL itself, drops the userinfo, and gets challenged. The proxy URL is therefore also handed to npm as `npm_config_proxy` / `npm_config_https_proxy`, which keep the credential (ADR-054). Nothing in `allowedDomains` needs to change when the registry is already listed — check the audit log for `network-ask` before assuming the host is blocked. `EROFS` under `~/.npm/_cacache` means `allowWrite` does not cover `~/.npm` (or `~/.npm` didn't exist yet when the command started); the shipped default covers existing home dot-folders via `~/.*` + `~/.*/**`.

**`sudo` refuses to run inside the sandbox** — expected: bubblewrap sets `no_new_privs`, so `sudo: The "no new privileges" flag is set` is the sandbox working, not a bug. Run privileged work outside pi, or give the path an `allowWrite`/`allowRead` entry instead.

**Disable every layer** — for one run: `pi --yolo` or `pi --no-sandbox`. Persistently: `/permission-mode` → YOLO (saved to the global `sandbox.json`, like the other modes).
