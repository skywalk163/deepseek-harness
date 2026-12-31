# DeepSeek Harness on FreeBSD — Installation & Runbook

> **Important: on FreeBSD use this fork (`skywalk163/deepseek-harness`), not upstream `deepseek-ai/deepseek-harness`.**
> The FreeBSD port patches (the `process-inspector` ps-syntax fix, the `terminal-bash` default-shell fix, the `crypto.randomUUID` polyfill, and the loopback-only trust fence) are **not yet merged upstream** and are only maintained in this repository. Cloning upstream would leave those fixes out.

This runbook strings every step from "fresh FreeBSD" to "`dsh web` running" into one linear, copy-paste flow. All commands are verified on FreeBSD 14.3-RELEASE amd64 (Node 24); FreeBSD 15.x works the same (step 2 covers the root cause and fix for the `pnpm install` error seen on 15.1).

---

## 0. Scope & prerequisites

- **Privileges**: installing pkg software needs `root` (or `sudo`/`doas`); running the service uses a normal user (example: `workbuddy`).
- **Network**: the repo-root `.npmrc` already points `registry` and `disturl` at the npmmirror mirror, which makes FreeBSD platform tarballs and the `node-pty` Node-headers download reliable from mainland China. Overseas users may drop those two lines to use the default registry.
- **Security fence (hard limit, not a config toggle)**: the Web UI listens only on `127.0.0.1:3080` (loopback). Any reverse proxy, LAN IP, or public-domain access is rejected with `HTTP 403`. Remote access is **only** possible via an SSH tunnel (step 10).

---

## 1. Install system prerequisites (root or sudo/doas)

```sh
pkg update
pkg install -y node24 npm-node24 gmake python3 pkgconf bash ripgrep
```

| Package | Purpose |
| --- | --- |
| `node24` | Node.js 24 (`engines` requires `^24.22.3 \|\| >=26.13.1`) |
| `npm-node24` | npm that ships with Node24 (on FreeBSD npm is a separate package; `node24` does not bundle it) |
| `gmake` | GNU make. `/usr/bin/make` is BSD make; node-gyp needs GNU make — step 3 adds a shim |
| `python3` | used to compile `node-pty` (3.11 / 3.12 both verified) |
| `pkgconf` | node-gyp / Node-header probing |
| `bash` | **hard dependency**, see step 4; not installed by default on FreeBSD |
| `ripgrep` | provides the system `rg` binary used by the `grep` / `glob` tools as a fallback when the bundled `@vscode/ripgrep` has no FreeBSD native binary (see step 9 and the troubleshooting table) |

Verify versions:

```sh
node -v        # v24.x
npm -v         # 11.x
bash --version # 5.x
gmake --version
python3 --version
```

---

## 2. Critical pitfall: install pnpm via npm, disable corepack (root cause of the 15.1 error)

### Symptom

On FreeBSD 15.1 (and on any FreeBSD where pnpm was installed via **corepack / standalone**) running `pnpm install` fails with:

```
[ERROR] Cannot verify the identity of the @pnpm/exe.freebsd-x64 native binary:
        it is missing from pnpm-lock.yaml
```

### Root cause

pnpm v10 / v11 ships itself as a platform-native binary `@pnpm/exe-<os>-<arch>`. When pnpm runs via **corepack / standalone**, it verifies that native binary's identity against `pnpm-lock.yaml`. But this repo's `pnpm-lock.yaml` was generated on **another platform using the npm-installed pnpm**, so it contains **no `@pnpm/exe` entry at all** (confirmed: the lockfile has 80 `freebsd` references but 0 `@pnpm/exe` / `exe-freebsd-x64` entries). On FreeBSD there is naturally no `freebsd-x64` exe entry to verify against → verification fails.

### Fix / prevention (do exactly this)

**Install pnpm via npm; do not enable corepack.**

```sh
# Install globally (as root or your user). This installs the pure-JS launcher
# pnpm.cjs that runs under node and does NOT perform the @pnpm/exe identity
# check, so it succeeds on FreeBSD.
npm install -g pnpm@11.28.5
```

> ⚠️ **Do not** run `corepack enable` or `corepack prepare pnpm@...`. corepack installs pnpm on the standalone native-binary path — that is exactly the route that triggers the error above.
>
> **Version note**: the repo's `package.json` pins `packageManager` to `pnpm@11.28.5`; aligning is recommended. But any **npm-installed** pnpm works (the box currently running 10.28.0 is also a JS launcher) — **method matters more than version**.

Verify pnpm really is the JS launcher (the correct form):

```sh
readlink -f "$(which pnpm)"
# should point to .../node_modules/pnpm/bin/pnpm.cjs
head -1 "$(which pnpm)"
# should be #!/usr/bin/env node
pnpm -v
```

If you already used corepack and are stuck on the error, clear the shim and reinstall via npm:

```sh
corepack disable 2>/dev/null
npm install -g pnpm@11.28.5
```

---

## 3. GNU make shim (node-gyp needs it)

FreeBSD's `/usr/bin/make` is BSD make, but node-gyp must invoke GNU make under the name `make`. Symlink it and put it first on `PATH`:

```sh
mkdir -p "$HOME/bin"
ln -sf /usr/local/bin/gmake "$HOME/bin/make"

# Persist across logins:
echo 'export PATH="$HOME/bin:$PATH"' >> ~/.shrc
# If you log in with bash, write ~/.bashrc instead:
# echo 'export PATH="$HOME/bin:$PATH"' >> ~/.bashrc
```

Re-login or `source ~/.shrc`, then verify:

```sh
which make       # should point to $HOME/bin/make -> /usr/local/bin/gmake
make --version   # GNU Make 4.x
```

---

## 4. bash hard dependency (terminal-bash backend)

The `code` / `mini` agent modes depend on the `terminal-bash` backend, which uses bash-only features:

- `PROMPT_COMMAND` emits the per-prompt OSC `133;D;` marker that the harness reads to know when a command finished and with what exit status;
- the default shell flags `--noprofile --norc -i` are bash-only.

FreeBSD's default shell is `/bin/sh` (an ash derivative) and **cannot be substituted**. If bash is missing the service fails with `PTY shell exited during startup` (or, with the bundled guard, a clear `terminal-bash: ... does not exist` message).

```sh
pkg install -y bash    # already done in step 1; confirm
which bash             # /usr/local/bin/bash
```

The repo added a check in `packages/terminal/terminal-bash/src/config.ts`: when shellPath is missing or not bash it fails with a clear error instead of silently falling back to a non-existent path.

---

## 5. .npmrc (node-pty needs Node headers)

The repo-root `.npmrc` already contains:

```
registry=https://registry.npmmirror.com
fetch-retries=5
fetch-retry-maxtimeout=120000
fetch-timeout=300000
disturl=https://registry.npmmirror.com/-/binary/node
```

`disturl` makes `node-pty` automatically download the matching Node headers at compile time, so no manual `--nodedir` is needed. Keep those two lines (`registry` / `disturl`). Overseas users may switch to the default registry (drop the first two lines) but must keep the ability to fetch Node headers.

---

## 6. Clone the repo (from our own fork)

```sh
cd ~
git clone https://gitcode.com/skywalk163/deepseek-harness.git
# or the GitHub mirror:
# git clone https://github.com/skywalk163/deepseek-harness.git
cd deepseek-harness
git log --oneline -1   # should show a FreeBSD-port commit
```

> Do not clone upstream `deepseek-ai/deepseek-harness` — the FreeBSD patches are not merged there and would be missing.

> **A fresh clone needs no cleanup** — go straight to step 7. Only a checkout that is being **upgraded in place** needs the extra `pnpm run clean` step; see §7.1.

---

## 7. Install dependencies

```sh
pnpm install
```

This compiles the `node-pty` native addon (needs gmake, python3, pkgconf, disturl from steps 1 / 3 / 5). If it hangs on ETIMEDOUT fetching Node headers, check `.npmrc`'s `disturl` and network connectivity.

### 7.1 Fresh clone vs. in-place upgrade — the command order differs

| Starting point | Command order |
| --- | --- |
| **Fresh clone** (step 6) | `pnpm install` → `pnpm run build` |
| **Existing checkout** whose dependencies were installed from an **older** version and whose tree is upgraded **in place** (`git pull` / merge / `git checkout` a newer tag) | `pnpm install` → **`pnpm run clean`** → `pnpm run build` |

`clean` is **not optional** in the second case. Upgrading deletes packages that upstream retired (in 0.2.1-alpha.1, for example `packages/e2b/*`, `packages/code-runtime/*`, `packages/examples/*`, `packages/client/{runtime,schema-form,web-react}`, `packages/host/apiproxy`, `packages/preset/agent-presets`, `packages/runtime-diagnostics/invariants`, `packages/session/session-persistence-sqlite`, `packages/settings/settings-file`, `packages/subagent/tool-subagent-report`, `packages/workflow/workflow-worker-thread`), but the **gitignored** `node_modules/` and `lib/` left inside them keep those directories alive as **manifest-less shells**. Such a shell is invisible to `git status` (everything remaining in it is ignored), yet it still matches the build's workspace glob `packages/*/*`, so `tsdown` resolves the directory against the *nearest* `package.json` — the repository root — and the build dies with a misleading error:

```
 ERROR  Error: [@deepseek-ai/dsh-root] Cannot find entry: ["lib/types/{index,startup}.js"]
Error: build: build:lib exited with 1
```

(`@deepseek-ai/dsh-root` in that message is a red herring — the root package is fine. The real culprit is the stale directory's `cwd`, e.g. `packages/client/runtime`. `tsdown` collects workspace configs with `Promise.all`, so when several shells exist it still reports only the **first** one.)

Find and clear them:

```sh
# list the manifest-less package directories — these are the culprits
for d in packages/*/*/; do [ -f "$d/package.json" ] || echo "STALE: $d"; done

pnpm run clean      # upstream scripts/clean.ts removes exactly this residue
```

`pnpm run clean` (`scripts/clean.ts`) deletes package directories that have no `package.json` and contain **only** known residue (`node_modules`, `lib`, `.typecheck`); if one of them holds an unknown file it **refuses and lists it** instead of deleting. Note that `clean` also wipes every `*.tsbuildinfo`, so the next `tsc -b` becomes a full recompile — on an 8 GB host that can hit the OOM in the troubleshooting table. To avoid it, `mv` the listed directories out of the repository instead: same effect, incremental build state preserved.

> Same commit + same `tsdown.config.ts` can still behave differently across hosts. On 2026-10-07 three machines were all at `e2bde389d5`: fb250 had 19 stale shells (build failed), 1.5 had 2, 0.88 had none (build fine). **If one host builds and another fails at the same commit, check for stale package shells first** — do not go hunting for a configuration problem.

---

## 8. Build

Upgrading an existing checkout in place rather than building a fresh clone? Run §7.1's three steps first (`pnpm install` → `pnpm run clean` → `pnpm run build`).

After changing source you must rebuild (the web command only serves the prebuilt `apps/web/dist`):

```sh
pnpm run build     # = build:lib (tsc -b + tsdown) + build:web (vite)
```

> **Since `dsh-v0.2.2-rc.1` the host half is `tsx scripts/compile-referenced-projects.ts host-libraries && tsc -p tsconfig.host.json`, and the client bundle (`tsdown`) peaks well above 4 GiB.** The fork pins `--max-old-space-size=8192` on both `build:lib:host` and `build:lib:client`, plus `NODE_OPTIONS=--max-old-space-size=8192` for the `tsdown` half (a separate process that does not inherit the `node` flag). With the old 4 GiB cap the build dies as `exit 134` with `FATAL ERROR: Ineffective mark-compacts near heap limit — JavaScript heap out of memory`: that is a **V8 heap cap**, *not* the kernel OOM killer (which shows up as `exit 137` plus `was killed` in `/var/log/messages`). Upstream now declares `engines.node "^24.22.3 || >=26.13.1"`, and Node 22 is no longer a supported runtime: every supported Node 24 release uses the v2 private module loader, so the v1 adapters that `--expose-internals` used to reach are gone. The floor is also a security release (bundled undici 7.30.2). Two things bite when you swap the runtime: **(a)** the node-pty and `flock` native addons must be recompiled (`pnpm install` + `build:native-system`); **(b)** `node24-24.22.1+` links a symbol older `libuv` does not export, so a bare `pkg install node24` leaves `/usr/local/bin/node` dying with `ld-elf.so.1: Undefined symbol "uv_tcp_keepalive_ex"` — run `pkg upgrade libuv` immediately after. On FreeBSD the `latest` pkg repo carries `node24-24.22.3`; a quarterly repo may lag one patch (24.22.1), which still runs the port and only makes `pnpm install` print `Unsupported engine`.

`pnpm run build` also runs `build:native-system`, which on FreeBSD now compiles
the Node-API `flock` addon into `native/system/packages/freebsd-x64/bin/system.node`
from the shared `flock.c` source (FreeBSD has `flock(2)`; no Landlock, no
node-gyp, headers come from `/usr/local/include/node`). The addon is required by
`@deepseek-ai/node-addon-system/flock`, which the JSONL session store uses to take
the cross-process write lease on `session.lock`. Before this port the build step
silently did nothing on FreeBSD and every session write failed; see the
troubleshooting table. Rebuild it alone with `pnpm run build:native-system`.

---

## 8.1 Enable the FreeBSD jail sandbox (recommended)

Instead of running the agent unconfined (`danger-full-access`), you can confine every `code` / `mini` / `standard` command inside a **real FreeBSD jail**. The harness's local sandbox provider selects this backend automatically on FreeBSD once the setuid helper `dsh-jail-run` is installed — no `danger-full-access` needed.

### Build & install the setuid helper (root)

```sh
cc -O2 -Wall -ljail -o /usr/local/sbin/dsh-jail-run freebsd/dsh-jail-run.c
chmod 4755 /usr/local/sbin/dsh-jail-run
chown root:wheel /usr/local/sbin/dsh-jail-run
```

On hosts where `/usr` is a **read-only** mount (this one), write the binary under `/var` instead and point the harness at it via `DSH_JAIL_RUN_BIN`:

```sh
cc -O2 -Wall -ljail -o /var/dsh-jail-run freebsd/dsh-jail-run.c
chmod 4755 /var/dsh-jail-run
chown root:wheel /var/dsh-jail-run
# the freebsd/dsh-web-run.sh launcher already defaults DSH_JAIL_RUN_BIN to /var/dsh-jail-run
```

### Security notes (read `freebsd/dsh-jail-run.c` before touching it)

- The binary is **setuid-root**. Any local user who can execute it can create jails — but the command always runs **inside** the jail as the *original* (non-root) caller uid/gid. Root is used only to (a) create the jail and (b) mount the read-only system view, then privileges are dropped via `setuid`/`setgid` in the child. **No silent privilege escalation**: without the setuid bit the program can only create jails when already root, and the harness never grants root.
- The workspace you pass is the **only** writable host directory exposed. Everything else is a read-only `nullfs` mount or a fresh `tmpfs`; the jail has **no network** by default (opt in with `--network` or `DSH_JAIL_NETWORK`).
- The binary must be root-owned and not group/world writable, and live in a directory non-root users cannot rename/replace.

### What the backend does

`dsh-jail-run --workspace <root> --mode <read-only|workspace-write> -- <command...>` builds an ephemeral jail rooted at a fresh dir, mounts the host system read-only + the workspace (read-only or read-write) + a restricted `devfs` (ruleset 4) + a fresh `tmpfs` at `/tmp`, attaches, drops to the caller, `chdir`s to `/workspace`, and `exec`s the command. The jail is removed (mounts unmounted) on command exit. The harness wires this for `read-only` / `workspace-write`; `danger-full-access` remains an explicit escape hatch.

### Verify

```sh
sh /tmp/dsh-jail-test.sh   # drops to caller uid, cwd=/workspace, ro denies writes,
                            # no network, clean teardown (9/9 checks)
```

(The full contract is in `freebsd/dsh-jail-run.c` and the `freebsd-jail.e2e.ts` test.)

---

> For a detailed deployment & troubleshooting manual, see **`freebsd-sandbox.md`** (English) and **`freebsd-sandbox.zh.md`** (Chinese).

---

### 8.2 Deploying on a second machine — notes for fb98 (192.168.0.88)

The steps above were verified on `192.168.1.5` (FreeBSD 14.3, repo at `/home/workbuddy/github/deepseek-harness`). The same procedure was replicated on a second box **fb98 / 192.168.0.88 (FreeBSD 15.1-RELEASE-p1)**. The differences and two extra pitfalls specific to that machine are recorded here so a second deployment is reproducible.

**Environment differences from 192.168.1.5**

| Item | 192.168.1.5 | fb98 / 192.168.0.88 |
| --- | --- | --- |
| Repo path / user | `/home/workbuddy/github/deepseek-harness` (workbuddy) | `/home/skywalk/github/deepseek-harness` (skywalk) |
| FreeBSD | 14.3-RELEASE amd64 | 15.1-RELEASE-p1 amd64 |
| `/usr` mount | **read-only** → binary in `/var/dsh-jail-run` | **writable**, but install binary to `/var/dsh-jail-run` anyway to match the repo scripts' default `DSH_JAIL_RUN_BIN` |
| `kern.racct.enable` | `1` | `0` — **not a blocker** (see note below) |
| `nullfs` / `tmpfs` | nullfs loaded, tmpfs built-in | same (nullfs loaded at runtime; tmpfs built into GENERIC) |

> ⚠️ **`/tmp` is a `nosuid` ZFS dataset on both boxes** — never install the setuid `dsh-jail-run` there, or the setuid bit is ignored and the helper silently fails. Use `/var/dsh-jail-run` (or `/usr/local/sbin/dsh-jail-run` on a writable-`/usr` host).

**Step 0 — bring the repo up to the sandbox commit**

On fb98 the repo was an *old* checkout with **no** FreeBSD jail sandbox code (`freebsd/dsh-jail-run.c`, `packages/sandbox/sandbox-local/`, `packages/sandbox/sandbox/` were all missing). Align it to `origin/master` first:

```sh
cd /home/skywalk/github/deepseek-harness
git fetch origin
git reset --hard origin/master     # now 9d1a0a6097, includes the jail sandbox + this runbook
git log --oneline -1               # 9d1a0a6097 ...
ls freebsd/dsh-jail-run.c packages/sandbox/sandbox-local/src   # must exist
```

**Pitfall A — `pnpm build:lib` (host) aborts on a broken test file**

`pnpm run build` / `pnpm build:lib:host` runs `tsc -b` over every package **including** `packages/sandbox/sandbox-local/tests/**`. On `origin/master`, `packages/sandbox/sandbox-local/tests/boxrun.e2e.ts` still imports `boxrunProfileArgs` from `profiles.ts`, but that symbol was **removed** (TS2305). `tsc -b` aborts, so the `lib/` for `@deepseek-ai/dsh-sandbox-local` is **never produced** — and the stale `lib/` from an earlier boxrun-era build will wrongly select `/usr/local/sbin/boxrun` instead of `dsh-jail-run`.

Symptom:

```
packages/sandbox/sandbox-local/tests/boxrun.e2e.ts:8:10
  error TS2305: Module '.../profiles' has no exported member 'boxrunProfileArgs'.
```

Fix — temporarily move the offending test out, build, then restore it (the test file is not part of the `lib` output, so this changes no shipped code):

```sh
mv packages/sandbox/sandbox-local/tests/boxrun.e2e.ts /tmp/boxrun.e2e.ts.bak
pnpm build:lib:host           # tsc -b + tsdown → lib/ produced
# restore:
mv /tmp/boxrun.e2e.ts.bak packages/sandbox/sandbox-local/tests/boxrun.e2e.ts
```

> If `git checkout -- <file>` reports "not known to git", the test file is untracked (e.g. gitignored) — restore it from `/tmp` instead, as shown. The repo working tree stays clean.

Verify the rebuild actually selects the jail backend (not boxrun):

```sh
DSH_JAIL_RUN_BIN=/var/dsh-jail-run node freebsd/verify-sandbox.mjs
# PASS=10 FAIL=0  (selected backend line shows dsh-jail-run, not boxrun)
```

> **`kern.racct.enable: 0` is fine.** `freebsd/dsh-jail-run.c` applies rctl resource limits with `rctl -a ... 2>/dev/null` (errors ignored), so the absence of RACCT/RCTL accounting does not block the jail — the backend still runs. Do not treat `kern.racct.enable: 0` as a failure.

**Pitfall B — rc.d starts but the app hits `EACCES: /.dsh` (missing `$HOME`)**

When started manually via `su skywalk -c '...'` the session inherits `HOME=/home/skywalk` and the web starts fine. But the **rc.d service** launches the command with an **empty `$HOME`** (defaults to `/`), so the harness tries to `mkdir /.dsh/profiles/node_modules` and dies with:

```
Error: EACCES: permission denied, mkdir '/.dsh/profiles/node_modules'
```

Fix — tell rc.d the home directory in `rc.conf`:

```sh
sysrc dsh_web_env="HOME=/home/skywalk"    # added alongside dsh_web_enable=YES etc.
service dsh_web restart
```

Or skip the hand-editing entirely: `sh freebsd/install-service.sh` (§11.1) writes this variable — and the `dsh_web_user` that matches this checkout — for you.

After this, `service dsh_web start` (the boot path) works and the running process shows `HOME=/home/skywalk`.

> ⚠️ Any `service dsh_web ...` / `daemon` invocation that leaves a long-lived process will **swallow the SSH helper's command output** (the shell returns before the daemon detaches). Always verify the result with a **separate** status check (`pgrep -f dsh:freebsd`, `fetch -qo - http://127.0.0.1:3080`, count `SANDBOX_UNAVAILABLE` in the log) rather than trusting the start command's stdout.

**Final verified state on fb98**

| Check | Result |
| --- | --- |
| setuid helper `/var/dsh-jail-run` | `-rwsr-xr-x root:wheel`, `pwd` inside jail → `/workspace` |
| `freebsd/verify-sandbox.mjs` | PASS=10 FAIL=0 |
| `pnpm vitest run packages/sandbox/sandbox-local/tests/freebsd-jail.e2e.ts` | 5/5 |
| web (`:3080`) | HTTP 200, `DSH_JAIL_RUN_BIN=/var/dsh-jail-run`, no `danger-full-access` (default jail-confined) |
| `SANDBOX_UNAVAILABLE` in log | 0 |
| rc.d boot autostart | `dsh_web_enable=YES` + `dsh_web_env="HOME=/home/skywalk"` |

---

## 9. Run the Web UI

```sh
pnpm dsh:freebsd web                       # confined by default (jail sandbox, if helper installed)
# or opt out entirely (explicit escape hatch):
DSH_PERMISSION_MODE=danger-full-access pnpm dsh:freebsd web
```

- **Default working directory.** The harness routes every `bash` / `grep` / terminal command's cwd through `session.header.cwd`, which falls back to `process.cwd()` (the directory this command runs in) when the web UI does not set a per-task project directory. If you launch from the repo root, commands default to the repo — set the project explicitly with the `DSH_PROJECT_DIR` env var (the `freebsd/dsh-web-run.sh` launcher honors it; otherwise `cd` into your project before launching). Until the web fork wires the task "项目目录" field into `header.cwd`, this is the dependable way to make your project the default working directory.

- `dsh:freebsd` = normal `dsh` + `--expose-internals`. On FreeBSD the HMR service requires that flag, and it **cannot** be passed via `NODE_OPTIONS` (`node-addon-require-builtin` only ships darwin/linux/win32 prebuilds; no FreeBSD native package and no source fallback).
- **FreeBSD now ships a jail sandbox backend (recommended).** The local sandbox provider selects a real FreeBSD jail automatically once the setuid `dsh-jail-run` helper (section 8.1) is installed — so `read-only` / `workspace-write` modes run **inside a jail** instead of failing closed. `danger-full-access` is still available as an explicit escape hatch (set `DSH_PERMISSION_MODE=danger-full-access`) for hosts where the helper cannot run. If the helper is **not** installed, the old behavior holds: confined modes fail closed with `SANDBOX_UNAVAILABLE` and you must use `danger-full-access`.
- ⚠️ **`code` / `mini` modes are exactly where the jail bites — in a good way.** They drive a persistent PTY bash session through the sandbox-confined bash executor. With the `dsh-jail-run` helper installed, every `bash`/`ls`/file command runs confined in a jail whose only writable host directory is the workspace; outside the workspace the filesystem is read-only and there is no network. If the helper is **not** installed, the session aborts with:
  ```
  Error: sandbox mode "workspace-write" is requested but no sandbox backend is usable on this host;
  refusing to run the command unconfined. Install the `dsh-jail-run` setuid helper (see section 8.1)
  or, to opt out, switch to `danger-full-access`: launch with DSH_PERMISSION_MODE=danger-full-access,
  or pick the danger-full-access permission preset in the UI.
  ```
  This error is **by design (fail-closed), not a crash.** Install the helper (recommended) or set `DSH_PERMISSION_MODE=danger-full-access` to opt out.
- Listens on `http://127.0.0.1:3080` by default.

---

## 10. Remote access: SSH tunnel (the only allowed way)

The Web UI **only answers loopback addresses** (`localhost` / `127.0.0.1` / `[::1]`). Reverse proxy, LAN IP, and public domain all get `HTTP 403` (the harness's host-side RPC trust fence rejects any non-loopback `Host` before the handler runs — even "choose workspace directory" fails).

On your workstation:

```sh
ssh -L 3080:127.0.0.1:3080 <user>@<freebsd-host>
```

Then open `http://localhost:3080`. The tunnel gives both a loopback `Host` (no 403) **and** a secure context (native `crypto.randomUUID` works) — both pitfalls disappear at once.

On the FreeBSD box itself just open `http://127.0.0.1:3080`.

---

## 11. Running as a service (install script + rc.d)

The repo ships path-independent helper scripts under `freebsd/` (they resolve the repo root from their own location, so clone anywhere). For a custom project directory, set `DSH_PROJECT_DIR` in the service env (see below) — the launcher `cd`s into it before starting, making it the default working directory for all commands.

### 11.1 One-shot install — `freebsd/install-service.sh`

```sh
sh freebsd/install-service.sh                      # install → start → wait for the port → print the token URL
sh freebsd/install-service.sh --with-jail-helper   # the same, plus build/install the setuid sandbox helper (§8.1)
sh freebsd/install-service.sh --status             # what is installed right now, and whether it is up
sh freebsd/install-service.sh --uninstall          # stop it, drop the rc.d script and the rc.conf variables
sh freebsd/install-service.sh --help               # needs neither root nor a checkout
```

It is idempotent: an rc.d script that is already byte-identical is left in place, and `sysrc` only rewrites a variable whose value actually differs. Everything it can, it derives from the checkout rather than making you paste paths:

| Value | Derived from | Written as |
| --- | --- | --- |
| repository root | the script's own location (`freebsd/…`), or `DSH_REPO=<path>` | `dsh_web_chdir` |
| user to run as | `stat -f '%Su'` on the repo — **the owner of the checkout** | `dsh_web_user` |
| that user's `HOME` | `pw usershow -n <user>` | `dsh_web_env="HOME=…"` |
| the rc.d script | `freebsd/dsh_web.rcd` | `/usr/local/etc/rc.d/dsh_web` (`root:wheel`, mode `0555`) |

Options: `--no-start` (install only), `--restart`, `--projectdir <path>`, `--port <n>` (default `3080`), `--user <name>` (override the derived owner), `--with-jail-helper`, `--danger-full-access` (escape hatch: adds `DSH_PERMISSION_MODE=danger-full-access` to the service environment — **this disables confinement**, so use it only where the jail helper cannot be installed), `--status`, `--uninstall`.

Two things make the service work and are easy to get wrong by hand: **`dsh_web_user` must be the user that owns the checkout**, and **`HOME` must be pinned in `dsh_web_env`**.

It preflights, so a broken install is visible before it is started: it looks for `pnpm` (for the service user), `node`, `bash`, a populated `node_modules/`, and a setuid jail helper — warning, but not aborting, when something is missing.

> It must run as root, since it writes `/usr/local/etc/rc.d` and `/etc/rc.conf`. Invoked as a normal user it re-executes itself through `sudo(8)` or `doas(1)`.

`service dsh_web start` deliberately blocks until the harness prints its auth token (up to `dsh_web_token_wait`, 180 s by default), so the first start after a fresh install or a merge can take a couple of minutes to return. That is the launcher waiting for the token, not a hang.

### 11.2 The manual equivalent

What the installer does, spelled out:

```sh
su - root
cp freebsd/dsh_web.rcd /usr/local/etc/rc.d/dsh_web
chmod 555 /usr/local/etc/rc.d/dsh_web
sysrc dsh_web_enable=YES
sysrc dsh_web_chdir="$(pwd)"                        # repo absolute path, filled automatically
sysrc dsh_web_user="<the user that owns this checkout>"
sysrc dsh_web_env="HOME=/home/<that user>"          # REQUIRED — see the EACCES row in §13
sysrc dsh_web_projectdir="/home/skywalk/dswork"     # optional: default project dir
service dsh_web start        # verify
service dsh_web status
```

`dsh_web_user` is not cosmetic: it decides which account the daemon drops to, and `dsh_web_env` must carry that account's `HOME`.

### 11.3 Helper scripts

- `freebsd/dsh-web-run.sh` — launcher: no longer forces `DSH_PERMISSION_MODE` (defaults to the harness's confined mode so the jail sandbox engages; set it only to opt out), points `DSH_JAIL_RUN_BIN` at the helper (defaults to `/var/dsh-jail-run` on this read-only-`/usr` box), `cd`s into `DSH_PROJECT_DIR` (default repo root), and `exec`s `pnpm dsh:freebsd web`.
- `freebsd/dsh-web-restart.sh` — one-shot control: `stop | start | restart | status` (default `restart`).

```sh
sh freebsd/dsh-web-restart.sh restart   # also: stop / start / status
DSH_PROJECT_DIR=/home/skywalk/dswork sh freebsd/dsh-web-restart.sh restart   # with a project dir
```

### 11.4 Notes

- `pnpm` must be persisted (on this box at `/home/<user>/.local/bin/pnpm` v11.28.5); do not rely on a `/tmp/p117`-style path that `/tmp` cleanup would wipe on reboot.
- The rc.d `pidfile` and log live inside the repo (`dsh_web.pid`, `dsh_web.log`) so they survive reboots and `/tmp` cleanup.
- The rc.d service runs as `dsh_web_user`. Its built-in default is `workbuddy`; on a checkout owned by anyone else, an unset `dsh_web_user` is why a hand-installed service refuses to come up. `install-service.sh` derives it for you.

---

## 12. Git: three remotes & lefthook bypass (only if you push patches back)

This repo has three remotes:

```sh
git remote -v
# origin   https://gitcode.com/skywalk163/deepseek-harness (fetch/push)
# github   git@github.com:skywalk163/deepseek-harness.git
# gitea    http://192.168.1.5:3000/skywalk/deepseek-harness.git
```

On commit / push, **lefthook's `gen-third-party-notices` hook fails on FreeBSD because it needs `@anthropic-ai/claude-agent-sdk-linux-x64` (Linux-only build)** — unrelated to your change. Bypass:

```sh
git commit --no-verify
git -c core.hooksPath=/tmp/nohooks push <remote> <branch>
```

(Inject the token into the URL when pushing to gitcode / gitea, per the repo's existing convention.)

---

## 13. Troubleshooting table

| Symptom | Cause | Fix |
| --- | --- | --- |
| `Cannot verify the identity of the @pnpm/exe.freebsd-x64 native binary: it is missing from pnpm-lock.yaml` | pnpm installed via corepack / standalone triggers the `@pnpm/exe` identity check; lockfile has no freebsd-x64 exe entry | **Use `npm install -g pnpm@11.28.5`** (JS launcher, no check); disable corepack. See step 2. |
| `Could not load the "sharp" module using the freebsd-x64 runtime` | `sharp` has no FreeBSD native binary; WASM path not installed | Keep `supportedArchitectures` (`os: freebsd`, `cpu` includes `wasm32`) and the `sharp` `packageExtensions` in `pnpm-workspace.yaml`. |
| `ERR_MODULE_NOT_FOUND` for `@deepseek-ai/dsh-client-ui-*` | workspace plugins not hoisted | Keep `shamefullyHoist: true` in `pnpm-workspace.yaml`. |
| `--expose-internals is required for HMR service` | native-addon route unavailable on FreeBSD | Use the `dsh:freebsd` script (adds `--expose-internals`). Flag cannot go in `NODE_OPTIONS`. |
| `sandbox mode "..." is requested but no sandbox backend is usable` (`SANDBOX_UNAVAILABLE`) in `code` / `mini` mode | `dsh-jail-run` setuid helper not installed (FreeBSD has no *built-in* backend; it needs this helper) | **Install the helper** (section 8.1) — confined modes then run inside a jail. Or, to opt out, set `DSH_PERMISSION_MODE=danger-full-access` at launch / pick the **danger-full-access** preset. Fail-closed-by-design, not a crash — see step 9. |
| `crypto.randomUUID is not a function` | non-secure context (plain http, non-localhost) | Browse via `http://localhost:3080` (SSH tunnel). Polyfill included, but prefer localhost. |
| `transport failure for /api/host.listDirectory: HTTP 403` | loopback trust fence rejects non-loopback `Host` | Reach the UI via SSH tunnel / `localhost` (see step 10). Do **not** use a reverse proxy or LAN IP. |
| `node-pty` build fails / ETIMEDOUT fetching Node headers | node-gyp cannot reach headers | Keep `disturl=https://registry.npmmirror.com/-/binary/node` in `.npmrc`; ensure the gmake shim is on `PATH`. |
| `PTY shell exited during startup` / `terminal-bash: ... does not exist` | `bash` not installed (FreeBSD ships `/bin/sh`, not bash) | `pkg install bash`; the backend cannot use the default `/bin/sh`. |
| `gen-third-party-notices` hook fails on commit/push | upstream hook needs Linux-only claude-agent-sdk | FreeBSD platform incompatibility, unrelated to your change. Bypass with `git commit --no-verify` or `git -c core.hooksPath=/tmp/nohooks push`. |
| `grep` / `glob` fail with `could not start its search command (ripgrep launch failed)` | `@vscode/ripgrep` ships no FreeBSD native binary, so its `rgPath` points at a missing file | `pkg install ripgrep`, then the `grep`/`glob` tools auto-fall-back to the system `rg` (or set `DSH_RIPGREP_PATH` to your `rg`). Fixed in code at `packages/fs/tool-fs-search/src/search-core.ts`. |
| `bash` / `grep` run in `$HOME` (or the repo root) instead of the project you set in the task | the web fork does not yet wire the task "项目目录" field into `session.header.cwd`; the command cwd falls back to `process.cwd()` (where `dsh web` was launched) | set the project explicitly: launch with `DSH_PROJECT_DIR=/path/to/project`, or in the rc.d service `sysrc dsh_web_projectdir="/path/to/project"`. The `freebsd/dsh-web-run.sh` launcher `cd`s into it. |
| `tsc -b` fails with `error TS2305: ... has no exported member 'boxrunProfileArgs'` (host build) | stale `boxrun.e2e.ts` test references a removed symbol; `lib/` for `dsh-sandbox-local` is not produced, harness falls back to boxrun | temporarily `mv` the test out, run `pnpm build:lib:host`, restore it. See §8.2. |
| `service dsh_web start` → `dsh_web: not found`, even though `dsh_web_enable="YES"` is in `rc.conf` | only the rc.conf flag was set — the rc.d script itself was never installed on this host (fresh machine, or one where the installer was never run) | install it: `sh freebsd/install-service.sh` writes `/usr/local/etc/rc.d/dsh_web` plus the remaining rc.conf variables and then starts/verifies. `--no-start` installs without touching the running service. |
| service comes up but cannot write into the repo (`dsh_web.pid` / `dsh_web.log`), or `su` fails outright | `dsh_web_user` is not the owner of the checkout (the rc.d default is `workbuddy`) | `sh freebsd/install-service.sh --status` shows the mismatched pair; re-running the installer derives `dsh_web_user` from the checkout owner. |
| `EACCES: permission denied, mkdir '/.dsh/...'` at web start (only via rc.d) | rc.d launches with empty `$HOME` (defaults to `/`) | `sysrc dsh_web_env="HOME=/home/skywalk"`; see §8.2. |
| `flock is not supported on freebsd-x64` — the UI reports a failed turn (`本轮运行失败`) in **every** mode, minimal included | `@deepseek-ai/node-addon-system/flock` declared only Linux/macOS targets, and `native/system/scripts/build.ts` exited silently on FreeBSD, so no addon was ever built; every session write needs that lease | Fixed in this fork: a `freebsd-x64` platform package plus a FreeBSD branch in the build script. Run `git pull && pnpm install && pnpm run build:native-system`, then restart the service (`service dsh_web restart`). |
| `build:lib:host` dies with `ERROR Error: [@deepseek-ai/dsh-root] Cannot find entry: ["lib/types/{index,startup}.js"]`, finally `build: build:lib exited with 1` | an **in-place** upgrade left manifest-less package "shells" (only the gitignored `node_modules/` + `lib/` survived the package removal); they still match the workspace glob `packages/*/*`, so `tsdown` resolves them to the nearest `package.json` — the repo root, `@deepseek-ai/dsh-root`. `git status` shows nothing because the leftovers are ignored | `for d in packages/*/*/; do [ -f "$d/package.json" ] || echo "STALE: $d"; done`, then `pnpm run clean` (or `mv` those directories out of the repo). **A fresh clone is immune** — this only bites upgrade-in-place. See §7.1. |

---

## 14. Verified on FreeBSD

`node-pty` compiles natively, `sharp` renders through WASM, `pnpm run build` completes (`tsc -b` + `tsdown` + `vite`), and `dsh web` serves the UI over HTTP on loopback. The Node-API `flock` addon builds from source with the system `cc`, and the native suite it belongs to passes on FreeBSD — 52/52 (`node --test native/system/test/flock.test.js native/system/test/package-matrix.test.js`), including the independent C-oracle lock cross-checks and the session write lease (`SessionWriteLease`: acquire, mutual exclusion, hand-over after release).

The clean-clone path was re-verified on 2026-10-08 at 0.2.1-alpha.1 (fb250, 4 cores / 8 GB, FreeBSD 15.x): `git clone` from gitcode → `pnpm install` → `pnpm run build` finished with **no errors** (`build: recorded 355 client artifact(s) with 2 public value(s)`), taking ~1 minute for clone + install (warm pnpm store; a cold store also downloads ~1394 packages) and ~11 minutes for the build. On the same day, a checkout that had merely been **upgraded in place** failed at `build:lib:host` until its stale package shells were removed (§7.1) — the difference is the working tree, not the commit.

The service installer `freebsd/install-service.sh` (§11.1) was exercised end-to-end on 2026-10-09 on fb250 (FreeBSD 15.x, checkout owned by `skywalk` — i.e. deliberately *not* the rc.d default user):

| Step | Result |
| --- | --- |
| `--help`, run as a normal user from a directory outside the checkout | prints usage, exit 0 |
| `--status` against a pre-existing hand install | listed the rc.d script's owner/mode, all six rc.conf values, the helper (none), the listener and the live token |
| re-run with `--no-start` | `rc.d script already current` and all four variables `(unchanged)` — idempotent |
| `--no-start --danger-full-access` | rewrote `dsh_web_env` to `HOME=… DSH_PERMISSION_MODE=danger-full-access` |
| `--uninstall` | stopped the service, removed the rc.d script and all four rc.conf variables, released `:3080` |
| from-scratch install | installed `/usr/local/etc/rc.d/dsh_web` as `root:wheel 0555`, derived `dsh_web_user=skywalk` / `dsh_web_env=HOME=/home/skywalk` from the checkout, passed preflight, started the service and printed `OK: dsh_web is listening on 127.0.0.1:3080` plus the live auth URL — 8 s wall clock on a warm host |

One bug surfaced and was fixed during that run: piping the `service` invocation into `sed` for indentation made the installer **block forever** — the daemonized harness child keeps the inherited stdout open, so the pipe never reaches EOF and the install looks hung although the service came up fine. The script now captures the command's output to a temporary file and replays it. (Same family as the ⚠️ note in §8.2.)

Verified again on 2026-12-13 (0.88, FreeBSD 15.1 amd64, full runtime tree) on **0.3.0-rc.1** (merge `ba79d096bf`, upstream `dsh-v0.3.0-rc.1` folded in):

- **Version / runtime**: `package.json` = `0.3.0-rc.1`; `engines.node` = `^24.22.3 || >=26.13.1`; `v24.22.3` shows neither `Unsupported engine` nor `Undefined symbol "uv_tcp_keepalive_ex"`.
- **Persistence is not SQLite by default**: sessions land in `~/.dsh/sessions/<workspace-slug>/session-<uuid>/session.v4.jsonl.zstd` (JSONL + zstd, next to an empty `session.lock`). `session-persistence-sqlite` retired back in 0.2.1-alpha.1, so **the absence of `*.sqlite` is expected** — do not debug by looking for it.
- **koffi / native bits**: `koffi` 3.1.1 works from its prebuilt binary (`node -e "require('koffi')"` passes); `node_modules/@deepseek-ai/node-addon-system-freebsd-x64` ships with the install. A node major bump still requires `pnpm install` + `build:native-system`.
- **`dsh-jail-run` needs no rebuild**: `freebsd/dsh-jail-run.c` is unchanged this round; the port reinstalls it as `4755 root:wheel`, jail sandbox tests are `PASS=10 FAIL=0`, and the live log has zero `SANDBOX_UNAVAILABLE` / `EPERM`.
- **Port side**: `devel/deepseek-harness` `DISTVERSION` = `0.3.0rc1`, distfile `deepseek-harness-0.3.0rc1-freebsd-amd64.tar.gz` (129,090,082 B, sha256 `19178325…`); after install `pkg info deepseek-harness` = `0.3.0.r1` (ports normalises `rc` to `.r1`) and `dsh --version` = `0.3.0-rc.1`.

Verified on 2026-12-15 on 0.88 (FreeBSD 15.1 amd64, full runtime tree) on **0.3.0-rc.2** (merge `5b4e47bfb8`, upstream `dsh-v0.3.0-rc.2` folded in; this round merged clean):

- **Version / runtime**: `package.json` = `0.3.0-rc.2`; the `engines.node` and pnpm floors are unchanged, `pnpm install` reports no `Unsupported engine`, and the runtime shows no new native symbol errors.
- **Computer use moved**: `packages/experimental/{app-cast,cua-animations,cua-macos,cua-windows}` now live under `packages/computer-use/`, and `packages/shared-texture/` was split out; the web-app `cua.patch.yml` gates the two native providers with `disabled: process.platform !== 'darwin' / 'win32'`, so FreeBSD disables them automatically and neither build nor boot is affected.
- **Build**: all twelve `freebsd/sync-build-verify.sh` steps exit 0 (native tests **57 pass / 0 fail**, `verify-sandbox` **PASS=10 FAIL=0**, translation pairing clean, vitest **12 files / 340 tests**).
- **Port side**: `DISTVERSION` = `0.3.0rc2`, distfile `deepseek-harness-0.3.0rc2-freebsd-amd64.tar.gz` (129,024,377 B, sha256 `a0f2ee78…`), `check-plist` clean; after install `pkg info` = `0.3.0.r2` and `dsh --version` = `0.3.0-rc.2`, with `dsh-jail-run` still `4755 root:wheel`.
- **Runtime**: `dsh_web` returns **401** without a token, **303 → 200** with one, and **200** on cookie reuse; the log has zero `SANDBOX_UNAVAILABLE` / `EPERM` / `NO_ADAPTER`, and `--profile headless` replies `OK`.

Verified on 2026-12-17 on 0.88 (FreeBSD 15.1 amd64, full runtime tree) on **0.3.0-rc.3** (merge `1a8b2136b4`, upstream `dsh-v0.3.0-rc.3` folded in; this round merged clean):

- **Version / runtime**: `package.json` = `0.3.0-rc.3`; the `engines.node` and pnpm floors are unchanged, `pnpm install` reports no `Unsupported engine`, and the runtime shows no new native symbol errors.
- **Upstream delta**: 98 commits / 713 files changed (+6,445 / −1,665), concentrated in computer-use/app-cast and CUA fixes plus vendor bumps; no FreeBSD fork changes were needed.
- **Build**: all twelve `freebsd/sync-build-verify.sh` steps exit 0 (native tests **57 pass / 0 fail**, `verify-sandbox` **PASS=10 FAIL=0**, translation pairing **1220 pairs** clean, vitest **12 files / 340 tests**) — after removing the stale untracked `dsh-freebsd-port/devel/deepseek-harness/work/` from the previous round that falsely failed pairing.
- **Port side**: `DISTVERSION` = `0.3.0rc3`, distfile `deepseek-harness-0.3.0rc3-freebsd-amd64.tar.gz` (129,200,951 B, sha256 `065fa66a…`), `check-plist` clean; after install `pkg info` = `0.3.0.r3` and `dsh --version` = `0.3.0-rc.3`, with `dsh-jail-run` still `4755 root:wheel`.
- **Runtime**: `dsh_web` returns **401** without a token, **303 → 200** with one, and **200** on cookie reuse; the log has zero `SANDBOX_UNAVAILABLE` / `EPERM` / `NO_ADAPTER`, and `--profile headless` replies `OK`.

Verified on 2026-12-21 on 0.88 (FreeBSD 15.1 amd64, full runtime tree) on **0.3.0-rc.4** (merge `0b50f48e88`, upstream `dsh-v0.3.0-rc.4` folded in; this round merged clean):

- **Version / runtime**: `package.json` = `0.3.0-rc.4`; the `engines.node` and pnpm floors are unchanged, `pnpm install` reports no `Unsupported engine`, and the runtime shows no new native symbol errors.
- **Upstream delta**: 4 commits / 462 files changed (+526 / −488): `8039a8d2a7` bumps 450 `package.json` files, `8cf7820f06` touches 12 files (tool-bash / ui-tool runtime descriptions backport), plus two merge commits; no FreeBSD fork changes were needed.
- **Build**: 11 of 12 `freebsd/sync-build-verify.sh` steps exit 0 (native tests **57 pass / 0 fail**, `verify-sandbox` **PASS=10 FAIL=0**, translation pairing **1220 pairs** clean); the 3 `vitest-scoped` failures were 5s timeout / spawnSync ETIMEDOUT false reds under heavy host load, and isolated reruns all passed (340-test baseline).
- **Port side**: `DISTVERSION` = `0.3.0rc4`, distfile `deepseek-harness-0.3.0rc4-freebsd-amd64.tar.gz` (129,310,355 B, sha256 `a5c6e159…`), `check-plist` clean; after install `pkg info` = `0.3.0.r4` and `dsh --version` = `0.3.0-rc.4`, with `dsh-jail-run` still `4755 root:wheel`.
- **Runtime / release**: GitHub release [`freebsd-0.3.0rc4`](https://github.com/skywalk163/deepseek-harness/releases/tag/freebsd-0.3.0rc4) (id 491219444, 4 assets) plus an empty GitCode release; `dsh_web` returns **401** without a token, **303 → 200** with one, and **200** on cookie reuse; the log has zero `SANDBOX_UNAVAILABLE` / `EPERM` / `NO_ADAPTER`, and `--profile headless` replies `OK`.

Verified on 2026-12-26 on 0.88 (FreeBSD 15.1 amd64, full runtime tree) on **0.4.0-alpha.1** (merge `1aa38bb2e0`, upstream `dsh-v0.4.0-alpha.1` folded in; 2 CI workflow conflicts resolved):

- **Version / runtime**: `package.json` = `0.4.0-alpha.1`; `dsh --version` = `0.4.0-alpha.1` (0.4~0.6 s).
- **Upstream delta**: 851 commits, 5497 files changed (+159,929 / −100,572); 79 fork-side files outside `freebsd/` kept; `audit-merge.sh` all `[OK]`.
- **Build**: 11 of 12 `freebsd/sync-build-verify.sh` steps exit 0 (native tests **57 pass / 0 fail**, `verify-sandbox` **PASS=10 FAIL=0**, translation pairing **1269 pairs** clean); the 2 `vitest-scoped` failures were 5 s built-in timeouts under heavy host load and passed on isolated reruns (70/70 + 14/14).
- **Port side**: `DISTVERSION` = `0.4.0a1`, distfile `deepseek-harness-0.4.0a1-freebsd-amd64.tar.gz` (130,194,994 B, sha256 `048e7f76…`), `check-plist` clean; after install `pkg info` = `0.4.0.a1` and `dsh --version` = `0.4.0-alpha.1`, with `dsh-jail-run` still `4755 root:wheel`.
- **Runtime / release**: GitHub release [`freebsd-0.4.0a1`](https://github.com/skywalk163/deepseek-harness/releases/tag/freebsd-0.4.0a1) (id 497952190, 4 assets) plus an empty GitCode release; `dsh_web` returns **401** without a token, **303 → 200** with one, and **200** on cookie reuse; the log has zero `SANDBOX_UNAVAILABLE` / `EPERM` / `NO_ADAPTER`.
- **Plugin gate**: 0.4.0-alpha.1 refuses plugins whose peer range stops at `^0.3.0-rc.1`; `dsh-providers-hub` must be **≥ 2.64.261225** (older 2.53.261213 is skipped and headless then reports `NO_ADAPTER` for `raccoon`). After the upgrade headless reaches the provider but reports the `raccoon` account login expired (needs re-login).

Verified on 2026-12-28 on 0.88 (FreeBSD 15.1 amd64, full runtime tree) on **0.4.0-rc.1** (merge `8f1183773b`, upstream `dsh-v0.4.0-rc.1` folded in; this round merged clean):

- **Version / runtime**: `package.json` = `0.4.0-rc.1`; `dsh --version` = `0.4.0-rc.1` (0.88 s real).
- **Upstream delta**: 281 commits / 2709 files changed (+59,352 / −40,943); `audit-merge.sh` all `[OK]` with 0 conflicts.
- **Build**: all twelve `freebsd/sync-build-verify.sh` steps exit 0 on the first `build-lib` pass (native tests **57 pass / 0 fail**, `verify-sandbox` **PASS=10 FAIL=0**, translation pairing **1305 pairs** clean, vitest **12 files / 340 tests**) after defaulting `DSH_TYPESCRIPT_COMPILER=typescript7` in the FreeBSD build script: upstream made `tsrs` the local default and `tsrs` 7.1.0 ships no freebsd-x64 binary, while the official TypeScript 7 compiler ships `@typescript/typescript-freebsd-x64` (fix commit `2ae791aec6`).
- **Port side**: `DISTVERSION` = `0.4.0rc1`, distfile `deepseek-harness-0.4.0rc1-freebsd-amd64.tar.gz` (132,619,137 B, sha256 `71830fe5…`), `check-plist` clean; after install `pkg info` = `0.4.0.r1` and `dsh --version` = `0.4.0-rc.1`, with `dsh-jail-run` still `4755 root:wheel`.
- **Runtime / release**: GitHub release [`freebsd-0.4.0rc1`](https://github.com/skywalk163/deepseek-harness/releases/tag/freebsd-0.4.0rc1) (id 500362927, 4 assets) plus an empty GitCode release; `dsh_web` returns **401** without a token, **303 → 200** with one, and **200** on cookie reuse; the new startup segment has zero `SANDBOX_UNAVAILABLE` / `EPERM` / `NO_ADAPTER` / `version-mismatch` / `skipping profile bundle`.
- **Headless**: `dsh --profile headless "reply with the single word OK"` did not return within 120 s / 180 s (`RC=124`, no output); `dsh --profile headless --version` prints `0.4.0-rc.1` normally — pending follow-up (provider / account state).

Verified on 2026-12-31 on 0.88 (FreeBSD 15.1 amd64, full runtime tree) on **0.4.1-alpha.1 / port 0.4.1a1** (merge `ff8bb4ac43`, upstream `dsh-v0.4.1-alpha.1` folded in; 2 conflicts resolved):

- **Version / runtime**: `package.json` = `0.4.1-alpha.1`; `dsh --version` = `0.4.1-alpha.1` (0.76 s real); `dsh --profile headless --version` prints `0.4.1-alpha.1` (0.98 s).
- **Upstream delta**: 356 commits / 4081 files changed (+67,125 / −27,675); `audit-merge.sh` all `[OK]` with 2 conflicts (`settings-controller` / `resolver`, resolved keeping fork behavior and adopting the new upstream APIs); all 17 upgrade guides reviewed.
- **Build**: 12 of 13 `freebsd/sync-build-verify.sh` steps exit 0 (native tests **57 pass / 0 fail**, `verify-sandbox` **PASS=10 FAIL=0**, translation pairing **1333 pairs** clean); `vitest-scoped` was 340/341 with one 5s timeout false red under shared-host load (isolated rerun passed); `run-verify.sh` **PASS=10 FAIL=0**.
- **Version & Updates row fix**: `freebsd/sync-build-verify.sh` now exports `DSH_CLIENT_VERSION` / `DSH_CLIENT_COMMIT_HASH` and runs a `client-version` step (`freebsd/verify-client-version.mjs`), fixing the missing version row at the bottom of General Settings; after restart `client-version OK: 0.4.1-alpha.1`, the bundle contains the version literal and no `{}.DSH_CLIENT_VERSION`.
- **Port side**: `DISTVERSION` = `0.4.1a1`, distfile `deepseek-harness-0.4.1a1-freebsd-amd64.tar.gz` (136,207,053 B, sha256 `05b7665e…`), `check-plist` clean; after install `pkg info` = `0.4.1.a1` and `dsh --version` = `0.4.1-alpha.1`, with `dsh-jail-run` still `4755 root:wheel`.
- **Runtime / release**: GitHub release [`freebsd-0.4.1a1`](https://github.com/skywalk163/deepseek-harness/releases/tag/freebsd-0.4.1a1) (id 505699199, 4 assets) plus an empty GitCode release; `dsh_web` returns **401** without a token, **303 → 200** with one, and **200** on cookie reuse; the new startup segment has zero `SANDBOX_UNAVAILABLE` / `EPERM` / `NO_ADAPTER` / `version-mismatch` / `skipping profile bundle`.
- **Headless**: `dsh --profile headless "reply with the single word OK"` timed out after 30 s (`RC=124`, no output), same as rc.1 — pending provider / account-state follow-up.
