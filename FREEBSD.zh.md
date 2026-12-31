# DeepSeek Harness 在 FreeBSD 上的安装与运行手册

> **重要：FreeBSD 请用本 fork（`skywalk163/deepseek-harness`），不要克隆上游 `deepseek-ai/deepseek-harness`。**
> FreeBSD 移植补丁（`process-inspector` 的 ps 语法修复、`terminal-bash` 默认 shell 修复、`crypto.randomUUID` polyfill、仅环回地址的信任围栏）**尚未合并到上游**，只维护在本仓库。克隆上游会缺少这些修复。

本手册把从「全新 FreeBSD」到「`dsh web` 跑起来」的所有步骤串成一条线，新手照抄命令即可装成功。所有命令均已在 FreeBSD 14.3-RELEASE amd64（Node 24）验证；FreeBSD 15.x 同样适用（第 2 步已覆盖 15.1 上 `pnpm install` 报错的根因与修复）。

---

## 0. 适用范围与前置认知

- **需要权限**：装 pkg 软件需要 `root`（或用 `sudo`/`doas`）；跑服务用一个普通用户（本文以 `workbuddy` 为例）。
- **网络**：仓库根 `.npmrc` 已把 `registry` 和 `disturl` 指向 npmmirror 镜像，中国大陆拉取 Node 头文件 / FreeBSD 平台 tarball 更稳。海外用户可删掉这两行改用默认源。
- **安全围栏（硬限制，不是配置开关）**：Web UI 只监听 `127.0.0.1:3080`（环回地址）。任何反向代理、LAN IP、公网域名访问一律被 `HTTP 403` 拒绝。远程访问**只能走 SSH 隧道**（见第 10 步）。

---

## 1. 安装系统级前置软件（root 或 sudo/doas）

```sh
pkg update
pkg install -y node24 npm-node24 gmake python3 pkgconf bash ripgrep
```

| 包 | 作用 |
| --- | --- |
| `node24` | Node.js 24（`engines` 要求 `^24.22.3 \|\| >=26.13.1`） |
| `npm-node24` | 随 Node24 的 npm（FreeBSD 上 npm 是独立包，`node24` 不自带） |
| `gmake` | GNU make。`/usr/bin/make` 是 BSD make，node-gyp 需要 GNU make，第 3 步做 shim |
| `python3` | `node-pty` 编译用（验证 3.11 / 3.12 均可） |
| `pkgconf` | node-gyp / Node 头文件探测 |
| `bash` | **硬依赖**，见第 4 步，FreeBSD 默认不装 |
| `ripgrep` | 提供系统 `rg` 二进制；当随包自带的 `@vscode/ripgrep` 在 FreeBSD 无原生二进制时，`grep` / `glob` 工具会回退到它（见第 9 步与排错表） |

验证版本：

```sh
node -v        # v24.x
npm -v         # 11.x
bash --version # 5.x
gmake --version
python3 --version
```

---

## 2. 关键坑：pnpm 必须用 npm 安装，禁用 corepack（15.1 报错根因）

### 现象

在 FreeBSD 15.1（以及任何通过 **corepack / standalone** 方式安装 pnpm 的 FreeBSD）上执行 `pnpm install` 会报：

```
[ERROR] Cannot verify the identity of the @pnpm/exe.freebsd-x64 native binary:
        it is missing from pnpm-lock.yaml
```

### 根因

pnpm v10 / v11 把自身打包成平台原生二进制 `@pnpm/exe-<os>-<arch>`。当 pnpm 以 **corepack / standalone** 方式运行时，它会去 `pnpm-lock.yaml` 校验这个原生二进制的身份。而本仓库的 `pnpm-lock.yaml` 是在**其它平台用 npm 版 pnpm** 生成的，里面**没有任何 `@pnpm/exe` 条目**（已确认：lockfile 含 80 处 `freebsd` 引用，但 0 处 `@pnpm/exe` / `exe-freebsd-x64`）。FreeBSD 上自然也找不到 `freebsd-x64` 的 exe 条目 → 校验失败。

### 修复 / 预防（务必照做）

**用 npm 安装 pnpm，不要启用 corepack。**

```sh
# 全局安装（root 或你的用户均可）。
# 这会装成纯 JS 启动器 pnpm.cjs，运行于 node，
# 不触发 @pnpm/exe 身份校验，所以在 FreeBSD 上能成功。
npm install -g pnpm@11.28.5
```

> ⚠️ **不要**执行 `corepack enable` 或 `corepack prepare pnpm@...`。corepack 会把 pnpm 装成 standalone 原生二进制路径——那正是触发上面报错的那条路。
>
> **版本说明**：仓库 `package.json` 的 `packageManager` 固定为 `pnpm@11.28.5`，建议对齐；但只要是 **npm 安装的** pnpm（本机现跑的 10.28.0 也是 JS 启动器）都能用——**方法比版本更关键**。

验证 pnpm 确实是 JS 启动器（正确形态）：

```sh
readlink -f "$(which pnpm)"
# 应指向 .../node_modules/pnpm/bin/pnpm.cjs
head -1 "$(which pnpm)"
# 应为 #!/usr/bin/env node
pnpm -v
```

如果你已经用 corepack 装过、卡在报错，先清掉 corepack 的 shim 再按上面重装：

```sh
corepack disable 2>/dev/null
npm install -g pnpm@11.28.5
```

---

## 3. GNU make shim（node-gyp 需要）

FreeBSD 的 `/usr/bin/make` 是 BSD make，而 node-gyp 必须调用 GNU make 且命令名要是 `make`。做软链并放到 `PATH` 最前面：

```sh
mkdir -p "$HOME/bin"
ln -sf /usr/local/bin/gmake "$HOME/bin/make"

# 写入 shell 启动文件，使每次登录都生效：
echo 'export PATH="$HOME/bin:$PATH"' >> ~/.shrc
# 若你用 bash 登录，则写 ~/.bashrc：
# echo 'export PATH="$HOME/bin:$PATH"' >> ~/.bashrc
```

重新登录或 `source ~/.shrc`，然后验证：

```sh
which make       # 应指向 $HOME/bin/make -> /usr/local/bin/gmake
make --version   # GNU Make 4.x
```

---

## 4. bash 硬依赖（terminal-bash 后端）

`code` / `mini` 两种 agent 模式依赖 `terminal-bash` 后端，它用到 bash 专有特性：

- `PROMPT_COMMAND` 输出每命令结束的 OSC `133;D;` 标记，harness 据此判断命令何时结束、退出码是多少；
- 默认 shell 参数 `--noprofile --norc -i` 是 bash 专有。

FreeBSD 默认 shell 是 `/bin/sh`（ash 衍生），**不能替代 bash**。bash 缺失会报 `PTY shell exited during startup`（或明确提示 `terminal-bash: ... does not exist`）。

```sh
pkg install -y bash    # 第 1 步已装；确认一下
which bash             # /usr/local/bin/bash
```

仓库已在 `packages/terminal/terminal-bash/src/config.ts` 加了校验：shellPath 不存在 / 非 bash 时会直接报清晰错误，而不再静默回退到不存在的路径。

---

## 5. .npmrc（node-pty 需要 Node 头文件）

仓库根 `.npmrc` 已含：

```
registry=https://registry.npmmirror.com
fetch-retries=5
fetch-retry-maxtimeout=120000
fetch-timeout=300000
disturl=https://registry.npmmirror.com/-/binary/node
```

`disturl` 让 `node-pty` 编译时**自动下载对应 Node 头文件**，无需手动指定 `--nodedir`。保持这两行（`registry` / `disturl`）。海外用户可改用默认 registry（删前两行），但务必保留能访问 Node 头文件的能力。

---

## 6. 克隆仓库（从咱们自己的 fork）

```sh
cd ~
git clone https://gitcode.com/skywalk163/deepseek-harness.git
# 或 GitHub 镜像：
# git clone https://github.com/skywalk163/deepseek-harness.git
cd deepseek-harness
git log --oneline -1   # 应看到 FreeBSD 移植相关提交
```

> 不要克隆上游 `deepseek-ai/deepseek-harness`——FreeBSD 补丁尚未合并，上游缺这些修复。

> **全新克隆不需要任何清理**，直接进第 7 步。只有「**在原地升级**」的 checkout 才要多做一步 `pnpm run clean`；见 7.1 节。

---

## 7. 安装依赖

```sh
pnpm install
```

这一步会编译 `node-pty` 原生插件（依赖第 1 / 3 / 5 步的 gmake、python3、pkgconf、disturl）。若卡在 ETIMEDOUT 拉 Node 头文件，检查 `.npmrc` 的 `disturl` 与网络连通性。

### 7.1 全新克隆 vs. 原地升级——命令顺序不同

| 起点 | 命令顺序 |
| --- | --- |
| **全新克隆**（第 6 步） | `pnpm install` → `pnpm run build` |
| **已有 checkout**：依赖是用**旧版本**装的，树是**在原地升级**的（`git pull` / merge / `git checkout` 到更新的 tag） | `pnpm install` → **`pnpm run clean`** → `pnpm run build` |

第二种情况下 `clean` **不是可选项**。升级会删掉上游已退休的包（以 0.2.1-alpha.1 为例：`packages/e2b/*`、`packages/code-runtime/*`、`packages/examples/*`、`packages/client/{runtime,schema-form,web-react}`、`packages/host/apiproxy`、`packages/preset/agent-presets`、`packages/runtime-diagnostics/invariants`、`packages/session/session-persistence-sqlite`、`packages/settings/settings-file`、`packages/subagent/tool-subagent-report`、`packages/workflow/workflow-worker-thread`），但包内**被 gitignore 的** `node_modules/`、`lib/` 会让这些目录以**无 manifest 的壳**形式活下来。这种壳对 `git status` **不可见**（里面剩下的东西全被忽略），却仍会被构建的 workspace glob `packages/*/*` 匹配到；于是 `tsdown` 拿**最近的** `package.json`（仓库根）去解析它，构建以一条误导性报错死掉：

```
 ERROR  Error: [@deepseek-ai/dsh-root] Cannot find entry: ["lib/types/{index,startup}.js"]
Error: build: build:lib exited with 1
```

（报错里的 `@deepseek-ai/dsh-root` 是**误导**——根包本身没问题，真凶是那个陈旧目录的 `cwd`，例如 `packages/client/runtime`。`tsdown` 用 `Promise.all` 汇总 workspace 配置，所以即使有一批坏壳，也只报**第一个**。）

定位并清理：

```sh
# 列出没有 package.json 的包目录——这些就是元凶
for d in packages/*/*/; do [ -f "$d/package.json" ] || echo "STALE: $d"; done

pnpm run clean      # 上游 scripts/clean.ts 正是清这类残留的
```

`pnpm run clean`（`scripts/clean.ts`）会删除「没有 `package.json` 且只剩已知残渣（`node_modules`、`lib`、`.typecheck`）」的包目录；若其中含有未知文件，它会**拒绝执行并列出**该内容，而不是删除。注意 `clean` 还会抹掉所有 `*.tsbuildinfo`，于是下一次 `tsc -b` 变成全量重编——在 8GB 机器上可能触发排错表里的 OOM。想避开这点，可改为把列出的目录 `mv` 出仓库：效果等价，且保住增量状态。

> 同一个 commit、同一份 `tsdown.config.ts`，不同机器仍可能表现不同。2026-10-07 三台机器都在 `e2bde389d5`：fb250 有 19 个陈旧壳（构建失败），1.5 有 2 个，0.88 一个都没有（构建正常）。**同一 commit 下 A 机能编、B 机编不过，先查有没有陈旧包壳**——不要去怀疑配置。

---

## 8. 构建

如果你是在**原地升级**已有 checkout、而不是构建全新克隆，请先按 7.1 节走三步（`pnpm install` → `pnpm run clean` → `pnpm run build`）。

改了源码后必须重新构建（web 命令只服务预编译产物 `apps/web/dist`）：

```sh
pnpm run build     # 等价于 build:lib (tsc -b + tsdown) + build:web (vite)
```

> **从 `dsh-v0.2.2-rc.1` 起，host 半边改成 `tsx scripts/compile-referenced-projects.ts host-libraries && tsc -p tsconfig.host.json`，client 打包（`tsdown`）峰值远超 4 GiB。** fork 把 `build:lib:host` 与 `build:lib:client` 的堆上限都钉在 `--max-old-space-size=8192`，另外给 client 的 `tsdown` 单独加 `NODE_OPTIONS=--max-old-space-size=8192`（tsdown 是独立进程，不继承 `node` 的那个 flag）。用旧的 4 GiB 上限会以 `exit 134` + `FATAL ERROR: Ineffective mark-compacts near heap limit — JavaScript heap out of memory` 失败：那是 **V8 堆上限**，不是内核 OOM killer（后者表现为 `exit 137`，并在 `/var/log/messages` 里留下 `was killed`）。上游现已把 `engines.node` 声明为 `"^24.22.3 || >=26.13.1"`，**Node 22 不再是受支持的运行时**：所有受支持的 Node 24 都用 v2 私有模块加载器，`--expose-internals` 过去够得着的 v1 适配层已被删除；这条下限同时是一次安全版本（内置 undici 7.30.2）。换运行时有两件事必须一起做：**（a）** node-pty 与 `flock` 原生插件要重编（`pnpm install` + `build:native-system`）；**（b）** `node24-24.22.1+` 链接了一个旧 `libuv` 没有导出的符号，光跑 `pkg install node24` 会让 `/usr/local/bin/node` 直接死在 `ld-elf.so.1: Undefined symbol "uv_tcp_keepalive_ex"` —— 紧接着补一条 `pkg upgrade libuv`。FreeBSD 的 `latest` 仓库里有 `node24-24.22.3`，quarterly 可能落后一个补丁（24.22.1），那一档仍能跑本移植，只是 `pnpm install` 会打印 `Unsupported engine` 警告。

`pnpm run build` 还会跑 `build:native-system`：在 FreeBSD 上它现在会用共用的
`flock.c` 源码，把 Node-API 的 `flock` 插件编译到
`native/system/packages/freebsd-x64/bin/system.node`（FreeBSD 自带 `flock(2)`；
不需要 Landlock，也不需要 node-gyp，头文件取自 `/usr/local/include/node`）。
`@deepseek-ai/node-addon-system/flock` 依赖它来对 `session.lock` 取跨进程写租约，
JSONL 会话存储必须要它。移植之前这一步在 FreeBSD 上会静默跳过，导致每次写会话都失败；
详见排错表。只重建它可用 `pnpm run build:native-system`。

---

## 8.1 启用 FreeBSD jail 沙箱（推荐）

与其让 agent 以非隔离方式运行（`danger-full-access`），你可以把每条 `code` / `mini` / `standard` 命令都关进**真正的 FreeBSD jail** 里。只要装好 setuid 的 `dsh-jail-run` helper，harness 的本地沙箱 provider 会在 FreeBSD 上自动选这个后端——无需 `danger-full-access`。

### 编译并安装 setuid helper（root）

```sh
cc -O2 -Wall -ljail -o /usr/local/sbin/dsh-jail-run freebsd/dsh-jail-run.c
chmod 4755 /usr/local/sbin/dsh-jail-run
chown root:wheel /usr/local/sbin/dsh-jail-run
```

在 `/usr` 是**只读挂载**的机器上（本机即是），把二进制写到 `/var` 下，并用 `DSH_JAIL_RUN_BIN` 指过去：

```sh
cc -O2 -Wall -ljail -o /var/dsh-jail-run freebsd/dsh-jail-run.c
chmod 4755 /var/dsh-jail-run
chown root:wheel /var/dsh-jail-run
# freebsd/dsh-web-run.sh 启动器已默认把 DSH_JAIL_RUN_BIN 指向 /var/dsh-jail-run
```

### 安全须知（改这个文件前先读 `freebsd/dsh-jail-run.c` 顶部注释）

- 该二进制是 **setuid-root**。任何能执行它的本地用户都能建 jail——但命令始终在 jail **内部以原始（非 root）调用者 uid/gid** 运行。root 只用于 (a) 建 jail 和 (b) 挂载只读系统视图，随后在子进程里用 `setuid`/`setgid` 降权。**不存在静默提权**：没有 setuid 位时，该程序只能在已是 root 时建 jail，而 harness 永远不会授予 root。
- 你传入的 workspace 是**唯一**暴露的可写宿主机目录。其余一切都是只读 `nullfs` 挂载或全新 `tmpfs`；jail 默认**无网络**（用 `--network` 或 `DSH_JAIL_NETWORK` 显式开启）。
- 二进制必须 root 所有、且组/其他不可写，并放在非 root 用户不能改名/替换的目录里。

### 后端做了什么

`dsh-jail-run --workspace <root> --mode <read-only|workspace-write> -- <command...>` 在一个临时目录里建一个临时 jail，把宿主系统以只读方式挂载 + workspace（只读或读写）+ 受限 `devfs`（ruleset 4）+ 全新 `tmpfs` 挂到 `/tmp`，`jail_attach` 进去，降权到调用者，`chdir` 到 `/workspace`，再 `exec` 命令。命令退出后 jail 被拆除（挂载一并卸载）。harness 为 `read-only` / `workspace-write` 接上这个后端；`danger-full-access` 仍是显式逃生舱。

### 验证

```sh
sh /tmp/dsh-jail-test.sh   # 降权到调用者 uid、cwd=/workspace、只读拒绝写入、
                            # 无网络、干净拆除（9/9 通过）
```

（完整契约见 `freebsd/dsh-jail-run.c` 与 `freebsd-jail.e2e.ts` 测试。）

---

> 详细部署 / 排错手册见 **`freebsd-sandbox.zh.md`**（中文）与 **`freebsd-sandbox.md`**（英文）。

---

### 8.2 在第二台机器上部署 —— fb98（192.168.0.88）要点

上面的步骤在 `192.168.1.5`（FreeBSD 14.3，仓库在 `/home/workbuddy/github/deepseek-harness`）验证通过。同一套流程已复刻到第二台机器 **fb98 / 192.168.0.88（FreeBSD 15.1-RELEASE-p1）**。这里把差异以及该机特有的两个坑记下来，方便再次部署可复现。

**与 192.168.1.5 的环境差异**

| 项 | 192.168.1.5 | fb98 / 192.168.0.88 |
| --- | --- | --- |
| 仓库路径 / 用户 | `/home/workbuddy/github/deepseek-harness`（workbuddy） | `/home/skywalk/github/deepseek-harness`（skywalk） |
| FreeBSD | 14.3-RELEASE amd64 | 15.1-RELEASE-p1 amd64 |
| `/usr` 挂载 | **只读** → 二进制放 `/var/dsh-jail-run` | **可写**，但仍把二进制装到 `/var/dsh-jail-run`，以对齐仓库脚本默认的 `DSH_JAIL_RUN_BIN` |
| `kern.racct.enable` | `1` | `0` —— **不是阻塞项**（见下注） |
| `nullfs` / `tmpfs` | nullfs 已加载，tmpfs 内建 | 相同（nullfs 运行时已加载；tmpfs 内建于 GENERIC） |

> ⚠️ **两台机器的 `/tmp` 都是 `nosuid` 的 ZFS 数据集** —— 千万别把 setuid 的 `dsh-jail-run` 装到那里，否则 setuid 位被忽略、helper 静默失效。用 `/var/dsh-jail-run`（或在 `/usr` 可写的机器上用 `/usr/local/sbin/dsh-jail-run`）。

**第 0 步 —— 把仓库升到含沙箱的提交**

fb98 上原本是一份**老** checkout，**没有** FreeBSD jail 沙箱代码（`freebsd/dsh-jail-run.c`、`packages/sandbox/sandbox-local/`、`packages/sandbox/sandbox/` 全缺）。先对齐 `origin/master`：

```sh
cd /home/skywalk/github/deepseek-harness
git fetch origin
git reset --hard origin/master     # 现在 9d1a0a6097，含 jail 沙箱 + 本手册
git log --oneline -1               # 9d1a0a6097 ...
ls freebsd/dsh-jail-run.c packages/sandbox/sandbox-local/src   # 必须存在
```

**坑 A —— `pnpm build:lib`（host）被一个坏测试文件中断**

`pnpm run build` / `pnpm build:lib:host` 会对每个包跑 `tsc -b`，**包括** `packages/sandbox/sandbox-local/tests/**`。在 `origin/master` 上，`packages/sandbox/sandbox-local/tests/boxrun.e2e.ts` 仍从 `profiles.ts` import 已删除的 `boxrunProfileArgs`（TS2305），导致 `tsc -b` 中断，于是 `@deepseek-ai/dsh-sandbox-local` 的 `lib/` **根本产不出** —— 而早先 boxrun 时代残留的 `lib/` 会错误地选 `/usr/local/sbin/boxrun` 而非 `dsh-jail-run`。

现象：

```
packages/sandbox/sandbox-local/tests/boxrun.e2e.ts:8:10
  error TS2305: Module '.../profiles' has no exported member 'boxrunProfileArgs'.
```

修复 —— 临时把该测试移出、构建、再还原（该测试文件不进入 `lib` 产物，所以不改任何发布代码）：

```sh
mv packages/sandbox/sandbox-local/tests/boxrun.e2e.ts /tmp/boxrun.e2e.ts.bak
pnpm build:lib:host           # tsc -b + tsdown → 产出 lib/
# 还原：
mv /tmp/boxrun.e2e.ts.bak packages/sandbox/sandbox-local/tests/boxrun.e2e.ts
```

> 若 `git checkout -- <文件>` 报 "not known to git"，说明该测试文件未受 git 跟踪（例如被 gitignore）—— 从 `/tmp` 移回原位即可，如上所示。仓库工作树保持干净。

验证重建后的 lib 真的选了 jail 后端（而非 boxrun）：

```sh
DSH_JAIL_RUN_BIN=/var/dsh-jail-run node freebsd/verify-sandbox.mjs
# PASS=10 FAIL=0  （selected backend 一行显示 dsh-jail-run，而非 boxrun）
```

> **`kern.racct.enable: 0` 没问题。** `freebsd/dsh-jail-run.c` 用 `rctl -a ... 2>/dev/null` 加资源限制（忽略错误），所以没有 RACCT/RCTL 记账也不影响 jail 运行——后端照样可用。别把 `kern.racct.enable: 0` 当成失败。

**坑 B —— rc.d 能起但 app 报 `EACCES: /.dsh`（`$HOME` 缺失）**

手动用 `su skywalk -c '...'` 启动时，会话继承 `HOME=/home/skywalk`，web 正常。但 **rc.d 服务** 以**空 `$HOME`**（默认 `/`）拉起命令，于是 harness 试图 `mkdir /.dsh/profiles/node_modules`，直接挂：

```
Error: EACCES: permission denied, mkdir '/.dsh/profiles/node_modules'
```

修复 —— 在 `rc.conf` 里告诉 rc.d 家目录：

```sh
sysrc dsh_web_env="HOME=/home/skywalk"    # 与 dsh_web_enable=YES 等并列设置
service dsh_web restart
```

不想手改也行：`sh freebsd/install-service.sh`（§11.1）会把这个变量——以及与本 checkout 匹配的 `dsh_web_user`——一起写好。

此后 `service dsh_web start`（即开机走的路径）正常，运行进程的环境里 `HOME=/home/skywalk`。

> ⚠️ 任何会留下长驻进程的 `service dsh_web ...` / `daemon` 调用都会**吞掉 SSH helper 的命令回显**（shell 在 daemon 脱离前就返回了）。务必用**另一条独立命令**做状态核查（`pgrep -f dsh:freebsd`、`fetch -qo - http://127.0.0.1:3080`、统计日志里 `SANDBOX_UNAVAILABLE` 的次数），别信启动命令的 stdout。

**fb98 终检状态**

| 核查项 | 结果 |
| --- | --- |
| setuid helper `/var/dsh-jail-run` | `-rwsr-xr-x root:wheel`，jail 内 `pwd` → `/workspace` |
| `freebsd/verify-sandbox.mjs` | PASS=10 FAIL=0 |
| `pnpm vitest run packages/sandbox/sandbox-local/tests/freebsd-jail.e2e.ts` | 5/5 |
| web（`:3080`） | HTTP 200，`DSH_JAIL_RUN_BIN=/var/dsh-jail-run`，未设 `danger-full-access`（默认 jail 受限） |
| 日志中 `SANDBOX_UNAVAILABLE` | 0 |
| rc.d 开机自启 | `dsh_web_enable=YES` + `dsh_web_env="HOME=/home/skywalk"` |

---

## 9. 运行 Web UI

```sh
pnpm dsh:freebsd web                       # 默认受限（若装了 helper 则走 jail 沙箱）
# 或整机退出沙箱（显式逃生舱）：
DSH_PERMISSION_MODE=danger-full-access pnpm dsh:freebsd web
```

- **默认工作目录。** harness 把每条 `bash` / `grep` / 终端命令的 cwd 都走 `session.header.cwd`，当 Web UI 没有设置"每任务项目目录"时，它会回退到 `process.cwd()`（即本命令所在目录）。若从仓库根启动，命令默认就在仓库里——想指定项目，用 `DSH_PROJECT_DIR` 环境变量（`freebsd/dsh-web-run.sh` 启动器认这个变量；否则启动前先 `cd` 进你的项目）。在本 fork 把任务"项目目录"字段接进 `header.cwd` 之前，这是让项目成为默认工作目录的可靠办法。

- `dsh:freebsd` = 普通 `dsh` + `--expose-internals`。FreeBSD 上 HMR 服务必须该 flag，且**不能**经 `NODE_OPTIONS` 传（`node-addon-require-builtin` 只发布 darwin/linux/win32 预编译，FreeBSD 无原生包也无源码兜底）。
- **FreeBSD 现已自带 jail 沙箱后端（推荐）。** 只要装好 setuid 的 `dsh-jail-run` helper（见 8.1 节），本地沙箱 provider 会在 FreeBSD 上自动选一个真正的 jail——于是 `read-only` / `workspace-write` 模式会跑在 **jail 内部**，而非 fail-closed。`danger-full-access` 依旧可用，作为 helper 无法运行时的显式逃生舱（设 `DSH_PERMISSION_MODE=danger-full-access`）。若**未**装 helper，仍是旧行为：受限模式 fail-closed 报 `SANDBOX_UNAVAILABLE`，必须用 `danger-full-access`。
- ⚠️ **`code` / `mini` 模式恰恰是 jail 发力之处——而且是好事。** 它们把持久 PTY bash 会话经由*受沙箱约束的* bash executor 驱动。装了 `dsh-jail-run` 后，每条 `bash`/`ls`/文件命令都关在一个 jail 里运行，其中唯一可写的宿主机目录就是 workspace；workspace 之外文件系统只读、且无网络。若**未**装 helper，会话会中止并报：
  ```
  Error: sandbox mode "workspace-write" is requested but no sandbox backend is usable on this host;
  refusing to run the command unconfined. Install the `dsh-jail-run` setuid helper (see section 8.1)
  or, to opt out, switch to `danger-full-access`: launch with DSH_PERMISSION_MODE=danger-full-access,
  or pick the danger-full-access permission preset in the UI.
  ```
  该报错**是设计如此（fail-closed），并非崩溃。** 装 helper（推荐）或设 `DSH_PERMISSION_MODE=danger-full-access` 退出沙箱。
- 默认监听 `http://127.0.0.1:3080`。

---

## 10. 远程访问：SSH 隧道（唯一被允许的方式）

Web UI **只接受环回地址**（`localhost` / `127.0.0.1` / `[::1]`）。反向代理、LAN IP、公网域名一律 `HTTP 403`（harness 的 host 侧 RPC 信任围栏：非 loopback 的 `Host` 直接被拒，连"选择工作区目录"都会失败）。

在你本机（工作站）执行：

```sh
ssh -L 3080:127.0.0.1:3080 <user>@<freebsd-host>
```

然后浏览器开 `http://localhost:3080`。隧道同时给了 loopback `Host`（无 403）和安全上下文（原生 `crypto.randomUUID` 可用），两个坑一次消除。

在 FreeBSD 本机直接开 `http://127.0.0.1:3080` 即可。

---

## 11. 作为服务运行（安装脚本 + rc.d）

仓库自带路径无关的 helper 脚本（`freebsd/` 子目录，按自身位置推导仓库根，clone 到哪都行）。要自定义项目目录，在服务 env 里设 `DSH_PROJECT_DIR`（见下）——启动器会先 `cd` 进去，成为所有命令的默认工作目录。

### 11.1 一键安装——`freebsd/install-service.sh`

```sh
sh freebsd/install-service.sh                      # 安装 → 启动 → 等端口 → 打印 token URL
sh freebsd/install-service.sh --with-jail-helper   # 同上，并顺带编译安装 setuid 沙箱 helper（§8.1）
sh freebsd/install-service.sh --status             # 看现在装了什么、是否在跑
sh freebsd/install-service.sh --uninstall          # 停服务，删掉 rc.d 脚本与 rc.conf 变量
sh freebsd/install-service.sh --help               # 不需要 root，也不需要处于仓库目录
```

它是幂等的：rc.d 脚本与模板逐字节相同时原地不动，`sysrc` 也只在值真的不同时才改写。能推导的都从仓库自身推导，不用你手填路径：

| 值 | 来源 | 落到 |
| --- | --- | --- |
| 仓库根 | 脚本自身位置（`freebsd/…`），或 `DSH_REPO=<path>` | `dsh_web_chdir` |
| 以哪个用户运行 | 对仓库目录取 `stat -f '%Su'` —— **checkout 的属主** | `dsh_web_user` |
| 该用户的 `HOME` | `pw usershow -n <user>` | `dsh_web_env="HOME=…"` |
| rc.d 脚本 | `freebsd/dsh_web.rcd` | `/usr/local/etc/rc.d/dsh_web`（`root:wheel`，`0555`） |

可选参数：`--no-start`（只装不启）、`--restart`、`--projectdir <path>`、`--port <n>`（默认 `3080`）、`--user <name>`（覆盖推导出的属主）、`--with-jail-helper`、`--danger-full-access`（逃生舱：往服务 env 里加 `DSH_PERMISSION_MODE=danger-full-access`，**等于关掉沙箱隔离**，只在装不了 jail helper 的机器上用）、`--status`、`--uninstall`。

有两件事决定服务能否跑起来，手工做时最容易错：**`dsh_web_user` 必须是 checkout 的属主**，**`dsh_web_env` 里必须钉住 `HOME`**。

它还会做体检，让问题在启动前就暴露：找服务用户可用的 `pnpm`、`node`、`bash`、非空的 `node_modules/`、以及 setuid jail helper——缺了会告警，但不会中断安装。

> 必须以 root 运行，因为它要写 `/usr/local/etc/rc.d` 和 `/etc/rc.conf`。用普通用户跑，它会自己经 `sudo(8)` 或 `doas(1)` 重新执行一遍。

`service dsh_web start` 会**刻意阻塞**到 harness 打印出授权 token 为止（最长 `dsh_web_token_wait`，默认 180 秒），所以全新安装或合并上游之后的第一次启动，可能一两分钟才返回。那是启动器在等 token，不是卡死。

### 11.2 手工等价操作

安装脚本做的事，摊开写就是：

```sh
su - root
cp freebsd/dsh_web.rcd /usr/local/etc/rc.d/dsh_web
chmod 555 /usr/local/etc/rc.d/dsh_web
sysrc dsh_web_enable=YES
sysrc dsh_web_chdir="$(pwd)"                        # 仓库绝对路径，自动填入
sysrc dsh_web_user="<本 checkout 的属主>"
sysrc dsh_web_env="HOME=/home/<该用户>"             # 必填 —— 见 §13 的 EACCES 一行
sysrc dsh_web_projectdir="/home/skywalk/dswork"     # 可选：默认项目目录
service dsh_web start        # 验证
service dsh_web status
```

`dsh_web_user` 不是装饰：它决定守护进程降权到哪个账号，而 `dsh_web_env` 必须带上那个账号的 `HOME`。

### 11.3 Helper 脚本

- `freebsd/dsh-web-run.sh`——启动器：不再强制 `DSH_PERMISSION_MODE`（默认走 harness 的受限模式以启用 jail 沙箱；只有要退出时才设它），把 `DSH_JAIL_RUN_BIN` 指向 helper（本机只读 `/usr` 下默认 `/var/dsh-jail-run`），cd 进 `DSH_PROJECT_DIR`（默认仓库根），`exec pnpm dsh:freebsd web`。
- `freebsd/dsh-web-restart.sh`——一键控制：`stop | start | restart | status`（默认 `restart`）。

```sh
sh freebsd/dsh-web-restart.sh restart   # 也可：stop / start / status
DSH_PROJECT_DIR=/home/skywalk/dswork sh freebsd/dsh-web-restart.sh restart   # 指定项目目录
```

### 11.4 注意

- `pnpm` 要持久化（本机在 `/home/<user>/.local/bin/pnpm` v11.28.5），别用 `/tmp/p117` 这类重启会被清的路径。
- rc.d 的 `pidfile` 与日志放在仓库内（`dsh_web.pid`、`dsh_web.log`）以避开 `/tmp` 清理、重启不丢。
- rc.d 服务以 `dsh_web_user` 运行。它的内置默认值是 `workbuddy`；如果 checkout 属主是别人，没设 `dsh_web_user` 正是手工装的服务起不来的原因。`install-service.sh` 会自动推出来。

---

## 12. Git：三远端与 lefthook 绕过（仅当你要往回推补丁）

本仓库三远端：

```sh
git remote -v
# origin   https://gitcode.com/skywalk163/deepseek-harness (fetch/push)
# github   git@github.com:skywalk163/deepseek-harness.git
# gitea    http://192.168.1.5:3000/skywalk/deepseek-harness.git
```

提交 / 推送时，**lefthook 的 `gen-third-party-notices` 等钩子会因 `@anthropic-ai/claude-agent-sdk-linux-x64`（仅 Linux 构建）在 FreeBSD 失败**，与你的改动无关。绕过：

```sh
git commit --no-verify
git -c core.hooksPath=/tmp/nohooks push <remote> <branch>
```

（推 gitcode / gitea 时按需在 URL 注入 token，见仓库既有约定。）

---

## 13. 排错表

| 现象 | 原因 | 修复 |
| --- | --- | --- |
| `Cannot verify the identity of the @pnpm/exe.freebsd-x64 native binary: it is missing from pnpm-lock.yaml` | 用 corepack / standalone 装 pnpm，触发 `@pnpm/exe` 身份校验；lockfile 无 freebsd-x64 exe 条目 | **用 `npm install -g pnpm@11.28.5`**（JS 启动器，不校验）；禁用 corepack。见第 2 步。 |
| `Could not load the "sharp" module using the freebsd-x64 runtime` | `sharp` 无 FreeBSD 原生二进制，需走 WASM | 保留 `pnpm-workspace.yaml` 的 `supportedArchitectures`（`os: freebsd`，`cpu` 含 `wasm32`）与 `sharp` `packageExtensions`。 |
| `@deepseek-ai/dsh-client-ui-*` 报 `ERR_MODULE_NOT_FOUND` | 工作区插件未 hoist | 保留 `shamefullyHoist: true`。 |
| `--expose-internals is required for HMR service` | FreeBSD 无 `node-addon-require-builtin` 预编译 | 用 `dsh:freebsd` 脚本（自带 `--expose-internals`）；不能放 `NODE_OPTIONS`。 |
| `code` / `mini` 模式报 `sandbox mode "..." is requested but no sandbox backend is usable`（`SANDBOX_UNAVAILABLE`） | 未装 `dsh-jail-run` setuid helper（FreeBSD 没有**内置**后端，需要这个 helper） | **装上 helper**（见 8.1 节）——受限模式随即跑在 jail 里。或退出沙箱：启动前设 `DSH_PERMISSION_MODE=danger-full-access` / 在 UI 选 **danger-full-access** 预设。设计上的 fail-closed，不是崩溃——见第 9 步。 |
| `crypto.randomUUID is not a function` | 非安全上下文（plain http / 非 localhost） | 经 `http://localhost:3080`（SSH 隧道）访问。 |
| `transport failure for /api/host.listDirectory: HTTP 403` | 环回信任围栏拒绝非 loopback `Host` | 用 SSH 隧道 / `localhost`，别用反代或 LAN IP。 |
| `node-pty` 编译失败 / ETIMEDOUT 拉 Node 头文件 | node-gyp 拉不到头文件 | 保留 `.npmrc` 的 `disturl`；确保 gmake shim 在 `PATH`。 |
| `PTY shell exited during startup` / `terminal-bash: ... does not exist` | 没装 bash（FreeBSD 默认 `/bin/sh`） | `pkg install bash`；该后端不能用默认 sh。 |
| `gen-third-party-notices` 钩子 commit / push 失败 | 上游钩子要 Linux-only 的 claude-agent-sdk | FreeBSD 平台不兼容，与改动无关；`git commit --no-verify` 或 `git -c core.hooksPath=/tmp/nohooks push`。 |
| `grep` / `glob` 报 `could not start its search command (ripgrep launch failed)` | `@vscode/ripgrep` 在 FreeBSD 无原生二进制，其 `rgPath` 指向缺失文件 | `pkg install ripgrep`，`grep`/`glob` 工具会自动回退到系统 `rg`（或设 `DSH_RIPGREP_PATH` 指向你的 `rg`）。代码修复在 `packages/fs/tool-fs-search/src/search-core.ts`。 |
| `bash` / `grep` 落在 `$HOME`（或仓库根）而非任务里设的项目目录 | 本 fork 尚未把任务的"项目目录"字段接进 `session.header.cwd`，命令 cwd 回退到 `process.cwd()`（即 `dsh web` 启动目录） | 显式指定项目：启动加 `DSH_PROJECT_DIR=/项目路径`，或在 rc.d 服务里 `sysrc dsh_web_projectdir="/项目路径"`。`freebsd/dsh-web-run.sh` 启动器会 cd 进去。 |
| `tsc -b` 报 `error TS2305: ... has no exported member 'boxrunProfileArgs'`（host 构建） | 陈旧的 `boxrun.e2e.ts` 测试引用了已删除的符号，导致 `dsh-sandbox-local` 的 `lib/` 产不出、harness 回退到 boxrun | 临时 `mv` 该测试出目录，跑 `pnpm build:lib:host`，再还原。见 8.2 节。 |
| `service dsh_web start` 报 `dsh_web: not found`，但 `rc.conf` 里明明有 `dsh_web_enable="YES"` | 只设了 rc.conf 开关，**rc.d 脚本本身从未装到这台机器上**（全新机器，或从没跑过安装脚本） | `sh freebsd/install-service.sh`：写好 `/usr/local/etc/rc.d/dsh_web` 与剩余 rc.conf 变量，然后启动并验证。只想装不想启就加 `--no-start`。 |
| 服务起来了，但写不进仓库（`dsh_web.pid` / `dsh_web.log` 报错），或 `su` 直接失败 | `dsh_web_user` 不是 checkout 的属主（rc.d 内置默认是 `workbuddy`） | `sh freebsd/install-service.sh --status` 会把这对不匹配的值摆出来；重跑安装脚本即可从 checkout 属主推导出 `dsh_web_user`。 |
| web 启动时（仅 rc.d 路径）报 `EACCES: permission denied, mkdir '/.dsh/...'` | rc.d 以空 `$HOME`（默认 `/`）拉起命令 | `sysrc dsh_web_env="HOME=/home/skywalk"`；见 8.2 节。 |
| 报 `flock is not supported on freebsd-x64`，界面显示"本轮运行失败"，**任何模式**（含极简模式）都会 | `@deepseek-ai/node-addon-system/flock` 只声明了 Linux/macOS 目标，而 `native/system/scripts/build.ts` 在 FreeBSD 上静默退出，插件从未被构建；而每次写会话都要取这个租约 | 本移植已修复：新增 `freebsd-x64` 平台包，并给构建脚本加了 FreeBSD 分支。执行 `git pull && pnpm install && pnpm run build:native-system`，然后重启服务（`service dsh_web restart`）。 |
| `build:lib:host` 阶段报 `ERROR Error: [@deepseek-ai/dsh-root] Cannot find entry: ["lib/types/{index,startup}.js"]`，最终 `build: build:lib exited with 1` | **原地升级**留下「无 manifest 的包壳」（只剩被 gitignore 的 `node_modules/` + `lib/`）；它们仍匹配 workspace glob `packages/*/*`，于是 `tsdown` 把它解析到最近的 `package.json`（仓库根 `@deepseek-ai/dsh-root`）。`git status` 看不到它们，因为残留全是被忽略的内容 | 先跑 `for d in packages/*/*/; do [ -f "$d/package.json" ] || echo "STALE: $d"; done`，再 `pnpm run clean`（或把这些目录 `mv` 出仓库）。**全新克隆不会踩**——只影响原地升级。见 7.1 节。 |

---

## 14. 已验证项

`node-pty` 原生编译通过；`sharp` 经 WASM 渲染；`pnpm run build` 完整跑通（`tsc -b` + `tsdown` + `vite`）；`dsh web` 在环回地址上以 HTTP 提供 UI。Node-API 的 `flock` 插件用系统 `cc` 从源码编译通过，其所属原生测试套件在 FreeBSD 上 **52/52** 全绿（`node --test native/system/test/flock.test.js native/system/test/package-matrix.test.js`），包含独立的 C oracle 加锁交叉验证与会话写租约（`SessionWriteLease`：获取、互斥、释放后移交）。

2026-10-08 在 0.2.1-alpha.1 上重新验证了「干净克隆」路径（fb250，4 核 / 8GB，FreeBSD 15.x）：从 gitcode `git clone` → `pnpm install` → `pnpm run build` **全程零报错**（`build: recorded 355 client artifact(s) with 2 public value(s)`）；克隆 + 安装约 1 分钟（命中本地 pnpm store；冷 store 还要多下载约 1394 个包），构建约 11 分钟。同一天，一个仅仅**在原地升级**过的 checkout 在 `build:lib:host` 阶段失败，直到清掉陈旧包壳才通过（见 7.1 节）——差别在工作树，不在 commit。

2026-10-09 在 fb250（FreeBSD 15.x，checkout 属主是 `skywalk`，即**故意不等于** rc.d 默认用户）上对服务安装脚本 `freebsd/install-service.sh`（§11.1）做了端到端实测：

| 步骤 | 结果 |
| --- | --- |
| 普通用户、在 checkout 之外的目录执行 `--help` | 正常打印用法，退出码 0 |
| 对一份此前手工装好的服务执行 `--status` | 列出 rc.d 脚本的属主/权限、六个 rc.conf 配置值、helper（无）、监听状态与当前 token |
| 加 `--no-start` 重跑 | `rc.d script already current`，四个变量全部 `(unchanged)` —— 幂等 |
| `--no-start --danger-full-access` | 把 `dsh_web_env` 改写为 `HOME=… DSH_PERMISSION_MODE=danger-full-access` |
| `--uninstall` | 停服、删掉 rc.d 脚本与四个 rc.conf 变量、释放 `:3080` |
| 从零安装 | 把 `/usr/local/etc/rc.d/dsh_web` 装成 `root:wheel 0555`，从 checkout 推导出 `dsh_web_user=skywalk` / `dsh_web_env=HOME=/home/skywalk`，体检通过，启动服务并打出 `OK: dsh_web is listening on 127.0.0.1:3080` 与实时授权 URL —— 热机 8 秒完成 |

这一轮暴露并修掉了一个 bug：把 `service` 命令**管道**进 `sed` 做缩进会让安装脚本**永久阻塞**——harness 被 daemon 化之后仍握着继承来的 stdout，管道永远等不到 EOF，于是「服务明明起来了，安装却像卡死」。脚本已改为把命令输出写进临时文件再回放。（与 8.2 节的 ⚠️ 提示同源。）

2026-12-13 在 0.88（FreeBSD 15.1 amd64，完整运行树）上验证了 **0.3.0-rc.1**（合并提交 `ba79d096bf`，上游 `dsh-v0.3.0-rc.1` 一并收入）：

- **版本与运行时**：`package.json` = `0.3.0-rc.1`；`engines.node` = `^24.22.3 || >=26.13.1`，实测 `v24.22.3`，`pnpm install` 无 `Unsupported engine`，运行期无 `Undefined symbol "uv_tcp_keepalive_ex"`。
- **持久化默认不是 SQLite**：会话落盘在 `~/.dsh/sessions/<workspace-slug>/session-<uuid>/session.v4.jsonl.zstd`（JSONL + zstd，旁边一个空的 `session.lock`）。`session-persistence-sqlite` 早在 0.2.1-alpha.1 就从上游退休，**找不到 `*.sqlite` 属正常**，别按 sqlite 路径排错。
- **koffi / 原生件**：`koffi` 3.1.1 用 prebuilt 即可（`node -e "require('koffi')"` 通过），`node_modules/@deepseek-ai/node-addon-system-freebsd-x64` 随包安装；换 node 大版本时仍要重跑 `pnpm install` + `build:native-system`。
- **`dsh-jail-run` 不用重编**：`freebsd/dsh-jail-run.c` 本轮未改，port 安装时重装为 `4755 root:wheel`；jail 沙箱 `PASS=10 FAIL=0`，上线后日志里 `SANDBOX_UNAVAILABLE` 与 `EPERM` 均为 0。
- **port 侧**：`devel/deepseek-harness` 的 `DISTVERSION` = `0.3.0rc1`，distfile `deepseek-harness-0.3.0rc1-freebsd-amd64.tar.gz`（129,090,082 B，sha256 `19178325…`），装完 `pkg info deepseek-harness` = `0.3.0.r1`（ports 把 `rc` 归一成 `.r1`）、`dsh --version` = `0.3.0-rc.1`。

2026-12-15 在 0.88（FreeBSD 15.1 amd64，完整运行树）上验证了 **0.3.0-rc.2**（合并提交 `5b4e47bfb8`，上游 `dsh-v0.3.0-rc.2` 一并收入，本轮无冲突）：

- **版本与运行时**：`package.json` = `0.3.0-rc.2`；`engines.node` 与 pnpm 门槛未变，`pnpm install` 无 `Unsupported engine`，运行期无新的原生符号错误。
- **Computer use 挪家**：`packages/experimental/{app-cast,cua-animations,cua-macos,cua-windows}` 迁到 `packages/computer-use/`，并拆出 `packages/shared-texture/`；web-app 的 `cua.patch.yml` 用 `disabled: process.platform !== 'darwin' / 'win32'` 兜住平台，FreeBSD 上两个原生 provider 自动停用，构建与启动均不受影响。
- **构建**：`freebsd/sync-build-verify.sh` 十二步 `EXIT` 全 0（native tests **57 pass / 0 fail**、`verify-sandbox` **PASS=10 FAIL=0**、translation 全一致、vitest **12 files / 340 tests**）。
- **port 侧**：`DISTVERSION` = `0.3.0rc2`，distfile `deepseek-harness-0.3.0rc2-freebsd-amd64.tar.gz`（129,024,377 B，sha256 `a0f2ee78…`），`check-plist` 无问题，装完 `pkg info` = `0.3.0.r2`、`dsh --version` = `0.3.0-rc.2`，`dsh-jail-run` 仍为 `4755 root:wheel`。
- **运行态**：`dsh_web` 无 token **401**、带 token **303 → 200**、cookie 复用 **200**；日志 `SANDBOX_UNAVAILABLE` / `EPERM` / `NO_ADAPTER` 均为 0，`--profile headless` 回 `OK`。

2026-12-17 在 0.88（FreeBSD 15.1 amd64，完整运行树）上验证了 **0.3.0-rc.3**（合并提交 `1a8b2136b4`，上游 `dsh-v0.3.0-rc.3` 一并收入，本轮无冲突）：

- **版本与运行时**：`package.json` = `0.3.0-rc.3`；`engines.node` 与 pnpm 门槛未变，`pnpm install` 无 `Unsupported engine`，运行期无新的原生符号错误。
- **上游增量**：98 commit / 713 files changed（+6,445 / −1,665），集中在 computer-use/app-cast 与 CUA 修复及 vendor 小升级，本轮无需改动 FreeBSD fork。
- **构建**：`freebsd/sync-build-verify.sh` 十二步 `EXIT` 全 0（native tests **57 pass / 0 fail**、`verify-sandbox` **PASS=10 FAIL=0**、translation **1220 pairs** 全一致、vitest **12 files / 340 tests**）——先删掉上一轮遗留的未跟踪 `dsh-freebsd-port/devel/deepseek-harness/work/`，否则 translation-pairing 会误报。
- **port 侧**：`DISTVERSION` = `0.3.0rc3`，distfile `deepseek-harness-0.3.0rc3-freebsd-amd64.tar.gz`（129,200,951 B，sha256 `065fa66a…`），`check-plist` 无问题，装完 `pkg info` = `0.3.0.r3`、`dsh --version` = `0.3.0-rc.3`，`dsh-jail-run` 仍为 `4755 root:wheel`。
- **运行态**：`dsh_web` 无 token **401**、带 token **303 → 200**、cookie 复用 **200**；日志 `SANDBOX_UNAVAILABLE` / `EPERM` / `NO_ADAPTER` 均为 0，`--profile headless` 回 `OK`。

2026-12-21 在 0.88（FreeBSD 15.1 amd64，完整运行树）上验证了 **0.3.0-rc.4**（合并提交 `0b50f48e88`，上游 `dsh-v0.3.0-rc.4` 一并收入，本轮无冲突）：

- **版本与运行时**：`package.json` = `0.3.0-rc.4`；`engines.node` 与 pnpm 门槛未变，`pnpm install` 无 `Unsupported engine`，运行期无新的原生符号错误。
- **上游增量**：4 commit / 462 files changed（+526 / −488）：`8039a8d2a7` 版本 bump 450 个 `package.json`，`8cf7820f06` 12 文件（tool-bash / ui-tool 运行时描述回移植），以及两个合并提交；本轮无需改动 FreeBSD fork。
- **构建**：`freebsd/sync-build-verify.sh` 11/12 步 `EXIT=0`（native tests **57 pass / 0 fail**、`verify-sandbox` **PASS=10 FAIL=0**、translation **1220 pairs** 全一致）；`vitest-scoped` 3 例 5s timeout / spawnSync ETIMEDOUT 为宿主机高负载假红，isolated rerun 全部通过（340 tests 基线）。
- **port 侧**：`DISTVERSION` = `0.3.0rc4`，distfile `deepseek-harness-0.3.0rc4-freebsd-amd64.tar.gz`（129,310,355 B，sha256 `a5c6e159…`），`check-plist` 无问题，装完 `pkg info` = `0.3.0.r4`、`dsh --version` = `0.3.0-rc.4`，`dsh-jail-run` 仍为 `4755 root:wheel`。
- **运行态与发布**：GitHub release [`freebsd-0.3.0rc4`](https://github.com/skywalk163/deepseek-harness/releases/tag/freebsd-0.3.0rc4)（id 491219444，4 资产）+ GitCode 空 release；`dsh_web` 无 token **401**、带 token **303 → 200**、cookie 复用 **200**；日志 `SANDBOX_UNAVAILABLE` / `EPERM` / `NO_ADAPTER` 均为 0，`--profile headless` 回 `OK`。

2026-12-26 在 0.88（FreeBSD 15.1 amd64，完整运行树）上验证了 **0.4.0-alpha.1**（合并提交 `1aa38bb2e0`，上游 `dsh-v0.4.0-alpha.1` 一并收入，2 处 CI workflow 冲突已解）：

- **版本与运行时**：`package.json` = `0.4.0-alpha.1`；`dsh --version` = `0.4.0-alpha.1`（0.4~0.6 秒）。
- **上游增量**：851 commit、5497 files changed（+159,929 / −100,572）；`freebsd/` 之外仍有 79 个 fork 侧文件改动；`audit-merge.sh` 全部 `[OK]`。
- **构建**：`freebsd/sync-build-verify.sh` 11/12 步 `EXIT=0`（native tests **57 pass / 0 fail**、`verify-sandbox` **PASS=10 FAIL=0**、translation **1269 pairs** 全一致）；`vitest-scoped` 2 例 5s 内建超时为高负载假红，isolated rerun 通过（70/70 + 14/14）。
- **port 侧**：`DISTVERSION` = `0.4.0a1`，distfile `deepseek-harness-0.4.0a1-freebsd-amd64.tar.gz`（130,194,994 B，sha256 `048e7f76…`），`check-plist` 无问题，装完 `pkg info` = `0.4.0.a1`、`dsh --version` = `0.4.0-alpha.1`，`dsh-jail-run` 仍为 `4755 root:wheel`。
- **运行态与发布**：GitHub release [`freebsd-0.4.0a1`](https://github.com/skywalk163/deepseek-harness/releases/tag/freebsd-0.4.0a1)（id 497952190，4 资产）+ GitCode 空 release；`dsh_web` 无 token **401**、带 token **303 → 200**、cookie 复用 **200**；日志 `SANDBOX_UNAVAILABLE` / `EPERM` / `NO_ADAPTER` 均为 0。
- **插件闸门**：0.4.0-alpha.1 会拒绝 peer 范围只到 `^0.3.0-rc.1` 的插件；`dsh-providers-hub` 需 **≥ 2.64.261225**（旧版 2.53.261213 被跳过，headless 随后报 `raccoon` 的 `NO_ADAPTER`）。升级后 headless 已能进到 provider，但报 `raccoon: 登录态已过期，请重新登录`（账号态，需重新登录）。

2026-12-28 在 0.88（FreeBSD 15.1 amd64，完整运行树）上验证了 **0.4.0-rc.1**（合并提交 `8f1183773b`，上游 `dsh-v0.4.0-rc.1` 一并收入，本轮无冲突）：

- **版本与运行时**：`package.json` = `0.4.0-rc.1`；`dsh --version` = `0.4.0-rc.1`（real 0.88 秒）。
- **上游增量**：281 commit / 2709 files changed（+59,352 / −40,943）；`audit-merge.sh` 全部 `[OK]`，冲突 0。
- **构建**：`freebsd/sync-build-verify.sh` 十二步 `EXIT` 全 0，`build-lib#1` 首跑通过（native tests **57 pass / 0 fail**、`verify-sandbox` **PASS=10 FAIL=0**、translation **1305 pairs** 全一致、vitest **12 files / 340 tests**）。上游 0.4.0-rc.1 起非 CI 机器默认改用 tsrs 编译器，而 tsrs 7.1.0 没有 freebsd-x64 平台包；官方 TypeScript 7 提供 `@typescript/typescript-freebsd-x64`，故 fork 在 `freebsd/sync-build-verify.sh` 默认 `DSH_TYPESCRIPT_COMPILER=typescript7`（修复提交 `2ae791aec6`）。
- **port 侧**：`DISTVERSION` = `0.4.0rc1`，distfile `deepseek-harness-0.4.0rc1-freebsd-amd64.tar.gz`（132,619,137 B，sha256 `71830fe5…`），`check-plist` 无问题，装完 `pkg info` = `0.4.0.r1`、`dsh --version` = `0.4.0-rc.1`，`dsh-jail-run` 仍为 `4755 root:wheel`。
- **运行态与发布**：GitHub release [`freebsd-0.4.0rc1`](https://github.com/skywalk163/deepseek-harness/releases/tag/freebsd-0.4.0rc1)（id 500362927，4 资产）+ GitCode 空 release；`dsh_web` 无 token **401**、带 token **303 → 200**、cookie 复用 **200**；新启动段 `SANDBOX_UNAVAILABLE` / `EPERM` / `NO_ADAPTER` / `version-mismatch` / `skipping profile bundle` 均为 0。
- **headless**：`dsh --profile headless "reply with the single word OK"` 120 秒 / 180 秒均未返回（`RC=124`，无输出）；`dsh --profile headless --version` 正常输出 `0.4.0-rc.1`，待后续排查（provider / 账号态）。

2026-12-31 在 0.88（FreeBSD 15.1 amd64，完整运行树）上验证了 **0.4.1-alpha.1 / port 0.4.1a1**（合并提交 `ff8bb4ac43`，上游 `dsh-v0.4.1-alpha.1` 一并收入，2 处冲突已解）：

- **版本与运行时**：`package.json` = `0.4.1-alpha.1`；`dsh --version` = `0.4.1-alpha.1`（real 0.76 秒）；`dsh --profile headless --version` 正常输出 `0.4.1-alpha.1`（0.98 秒）。
- **上游增量**：356 commit / 4081 files changed（+67,125 / −27,675）；`audit-merge.sh` 全部 `[OK]`，冲突 2（settings-controller / resolver 已按保留 fork 行为并适配上游 API 解决）；17 篇升级指南已清点。
- **构建**：`freebsd/sync-build-verify.sh` 13 步中 12 步 `EXIT=0`（native tests **57 pass / 0 fail**、`verify-sandbox` **PASS=10 FAIL=0**、translation **1333 pairs** 全一致）；`vitest-scoped` 340/341，1 例共享机高负载 5s 超时假红，isolated rerun 通过；`run-verify.sh` **PASS=10 FAIL=0**。
- **版本与更新显示修复**：`freebsd/sync-build-verify.sh` 导出 `DSH_CLIENT_VERSION` / `DSH_CLIENT_COMMIT_HASH` 并新增 `client-version` 校验步骤（`freebsd/verify-client-version.mjs`），修复通用设置底部「版本与更新」版本行不显示；重启后 `client-version OK: 0.4.1-alpha.1`，bundle 含版本字面量且无 `{}.DSH_CLIENT_VERSION`。
- **port 侧**：`DISTVERSION` = `0.4.1a1`，distfile `deepseek-harness-0.4.1a1-freebsd-amd64.tar.gz`（136,207,053 B，sha256 `05b7665e…`），`check-plist` 无问题，装完 `pkg info` = `0.4.1.a1`、`dsh --version` = `0.4.1-alpha.1`，`dsh-jail-run` 仍为 `4755 root:wheel`。
- **运行态与发布**：GitHub release [`freebsd-0.4.1a1`](https://github.com/skywalk163/deepseek-harness/releases/tag/freebsd-0.4.1a1)（id 505699199，4 资产）+ GitCode 空 release；`dsh_web` 无 token **401**、带 token **303 → 200**、cookie 复用 **200**；新启动段 `SANDBOX_UNAVAILABLE` / `EPERM` / `NO_ADAPTER` / `version-mismatch` / `skipping profile bundle` 均为 0。
- **headless**：`dsh --profile headless "reply with the single word OK"` 30 秒超时（`RC=124`，无输出），与 rc.1 同现象，待后续排查 provider / 账号态。
