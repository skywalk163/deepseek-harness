# dsh FreeBSD fork —— 同步 dsh-v0.2.3-alpha.3/alpha.4 任务存档（2026-12-08）

> 本文是本次「上游 0.2.3-alpha.4 升级 + port 发版」的操作与踩坑归档。流程本体沿用
> `TASK-LOG-2026-11-15-rc3.md`（rc.3 那次）与 `PORTING.zh.md`；本文只记录**这一次**的实况、
> 偏离流程的地方和新踩的坑。执行者：hive 卡 **T-0716 → T-0717 → T-0718 → T-0719 → T-0734**。

---

## 0. 头部速览

| 项 | 值 |
| --- | --- |
| 目标 tag | `dsh-v0.2.3-alpha.4` = `da0d9842537f4ce472691d53ad9467eaa5a0b0a8`（2026-12-05，PR #9900） |
| 必须一并合 | `dsh-v0.2.3-alpha.3` = `841f76d3c51966375ebed9b25512ebce4ac02079`（已含在区间内） |
| 起点 | fork `master` `6e75ed5d83`（上一轮基线 `fork-after-upstream-v0.2.3-alpha.2`） |
| 增量 | **1887 commit / 8017 files changed, +385,469 −57,651**；新增 41 个 workspace 包 |
| 合并提交 | `461cf6f759`（双亲 `6e75ed5d83` / `da0d984253`） |
| 版本落地 | `package.json` `version = 0.2.3-alpha.4` |
| node / pnpm | `v24.22.3` / `11.28.5`（`engines.node` = `^24.22.3 \|\| >=26.13.1`） |
| 机器 | 192.168.0.88（FreeBSD 15.1 amd64，用户 `skywalk`，`/home/skywalk/github/deepseek-harness`） |

## 1. 取源实录

- **能通 GitHub 的只有 1.5（fb5）**，且到 GitHub 约 50 KB/s；0.88 直连 `github.com:443` 不通。
  所以走「1.5 拉 → `git bundle` → scp → 0.88 `git fetch <bundle>`」。
- 实际用过可行通道：`git bundle create /tmp/dsh-a34.bundle ^fork-after-upstream-v0.2.3-alpha.2^2 dsh-v0.2.3-alpha.3 dsh-v0.2.3-alpha.4`（约 28 MB）→ scp → `git fetch <bundle> 'refs/tags/*:refs/tags/*'`。
- 踩到的坑（沿用 rc.3 结论，本轮再次复现）：
  - `gh-proxy.com` 只适合补**单文件**，拉大 pack 会挂 0 字节（一直不返回也不报错）；
  - `codeload .../tar.gz` 实测 ~5 KB/s，等同不可用；
  - `--depth` 递进（先浅后 `--unshallow`）在这个带宽下比 bundle 更慢。
- 落地校验：`git rev-parse dsh-v0.2.3-alpha.3^{commit}` = `841f76d3c5…`、
  `dsh-v0.2.3-alpha.4^{commit}` = `da0d984253…`，两个 sha 与卡面一致才动工。

## 2. 冲突清单与处置（4 处，逐条）

| 文件 | 冲突原因 | 判定依据 | 最终保留 |
| --- | --- | --- | --- |
| `packages/api/settings-controller/src/types.ts` | 上游重写了设置文档打开值的类型，并删掉了 `AgentPresetDirectoryOpenValue`；fork 之前改过同一处 | 上游把目录选择器迁到新组合（见 alpha.3 指南 `directory-picker-composition`），此处只剩“打开文档/目录”的联合类型 | 取**上游文件整体**，再把 `SettingsDocumentOpenValue` 改回 fork 的 `{opened:true} \| {opened:false; path:string}`，并删掉上游已移除的 `AgentPresetDirectoryOpenValue` |
| `.gitignore` | 两边各加一段：上游加 `/Heap.*.heapsnapshot`、`/report.*.json`；fork 有 `dsh_web.log` / `dsh_web.pid` | 互不冲突，删任一边都会让 `git status` 变脏 | **两块都留** |
| `package.json` | 上游把 `build:lib` 改成 `tsc-compat` 两段式；fork 钉了 8 GiB 堆 + `dsh:freebsd` 脚本 | client 打包（`tsdown`）峰值超 4 GiB，旧上限会 `exit 134`；`dsh:freebsd` 是 FreeBSD 启动入口 | 以**上游为基**：`build:lib:host` / `build:lib:client` 各套 `NODE_OPTIONS=--max-old-space-size=8192`，保留上游 `dsh` 行并另加 `"dsh:freebsd": "node --expose-internals --import tsx/esm apps/cli/src/bin.ts"` |
| `vendor/README.md` | 上游重排为 Build B1–B8 / Upstream U1–U4 / Patches P1–P3；fork 有 P 系列条目 | 上游结构是新基线，fork 的 FreeBSD 补丁条目必须继续可追溯 | 取**上游结构**，末尾追加 **P4**：`loader/src/internal.ts` 的 FreeBSD native-addon guard（`Retire: DSH-owned`） |

`sh freebsd/audit-merge.sh dsh-v0.2.3-alpha.4` → 全 `[OK]`；`merge-base --is-ancestor dsh-v0.2.3-alpha.4 HEAD` 成立。

## 3. 本轮专项实测

1. **持久化默认不是 SQLite，是 JSONL + zstd。**
   实测路径：`~/.dsh/sessions/<workspace-slug>/session-<uuid>/session.v4.jsonl.zstd`，
   `file` 输出 `Zstandard compressed data (v0.8+), Dictionary ID: None`；同目录还有 `session.lock`（空文件）。
   `packages/session/session-persistence-sqlite` 早在 0.2.1-alpha.1 就从上游退休了，
   **按旧文档去 find `*.sqlite` 会一无所获**，那是正常现象，不是持久化坏了。
2. **koffi**：`node -e "require('koffi')"` → `koffi_ok`（3.1.1 prebuilt 可用，本轮未触发本地编译）；
   `node_modules/@deepseek-ai/node-addon-system-freebsd-x64` 在位。
3. **node 引擎**：`v24.22.3`，`pnpm install` 无 `Unsupported engine`，运行期无
   `Undefined symbol "uv_tcp_keepalive_ex"`（`libuv` 已是配套版本）。
4. **`DSH_RIPGREP_PATH` 仍在**：`packages/util/ripgrep/src/index.ts:45`（env 覆盖优先，其次系统 `rg`），
   合并后 `grep -rn DSH_RIPGREP_PATH packages/` 仍有 src 命中，未被上游的 `tool-fs-search` 迁走。
5. **54 条升级指南逐条对账**：`docs/upgrade-guide/v0.2.3-alpha.2`（30 条）+
   `v0.2.3-alpha.3`（24 条），目录名逐条如下，判定口径「是否产生 FreeBSD 侧改动需求」：

| 归类 | 条目 | 判定 |
| --- | --- | --- |
| 客户端槽位 / React / 主题（alpha.2，19 条） | `bundle-row-package-selection` `client-packages-dynamic-plugins` `conversation-focus-kinds` `general-settings-group-slots` `hoc-slot-children-outlet` `list-item-roots` `react-19-client-runtime` `responsive-standard-props` `slot-class-name-props` `theme-standard-prop` `session-panel-indicators` `sdk-cordis-inspect` `cordis-inspect-providers-host-runner` `headless-session-preset` `invalid-tool-arguments-code` `tool-registry-roots` `time-context-reminder` `workspace-changes-timeout` `factory-content-roots` | 不涉平台，无移植点 |
| 设置 / 工具 / 语音（alpha.2，4 条） | `apply-patch-default-on` `office-tools-renamed-document` `voice-input-cloud-default` `forge-local-changes-head` `forge-review-lists-host-scope` `forge-viewer-list-rows`（forge 3 条） | 跟随上游默认；forge 走远程 API，与 OS 无关 |
| CUA / 桌面（alpha.2 2 条 + alpha.3 7 条） | `cua-macos-show` `cua-windows-partial-observations` `windows-cua-identities` `desktop-channel-convergence` / `cua-application-authorization` `cua-macos-other-spaces` `cua-macos-window-obscured` `cua-system-input-default` `macos-cua-foreground-input` `desktop-files-remote` `desktop-three-channels` | 仅 macOS/Windows 带 CUA，FreeBSD 不启用 |
| 会话数据模型 / 持久化（alpha.2 1 条 + alpha.3 6 条） | `sqlite-event-rows` / `session-construction-data` `session-data-package` `session-empty-seed` `session-store-package` `session-panel-indicator-removed` `message-feedback-live-sessions` | 已用 §3.1 实测核对：跑的是 jsonl.zstd 存储，sqlite 路子未启用 |
| pi-ai / 模型目录（alpha.3 3 条） | `models-remote` `pi-ai-model-catalog` `pi-ai-request-defaults` | 纯远程目录与默认参数，无移植点 |
| Cordis / 插件生命周期（alpha.3 3 条） | `cordis-emit-error-isolation` `cordis-listener-removal-snapshot` `liveshare-plugin-offer-waits-for-bundles` | 运行时语义，无移植点 |
| 进程 / 环境协议 / 目录选择（alpha.3 4 条） | `environment-protocol-1` `directory-picker-composition` `ptc-state-loss` `chat-node-presentation-hook` | `environment-protocol-1` 已在 `audit-merge.sh` 覆盖；目录选择器取上游组合实现 |

结论：**54 条里产生 FreeBSD 侧改动需求的 = 0 条**；需要人判的 9 条（会话数据 7 + 环境协议/目录选择 2）已按上表逐条落判据，没有“已阅读”式含糊。

## 4. 构建与冒烟数值（实跑）

- `freebsd/sync-build-verify.sh` **12 步全 EXIT 0**：`pnpm-install` / `clean` / `native-system` /
  `test-oracle` / `build-lib#1`（一次过，**未触发** OOM 重跑）/ `build-web` / `native-addon` /
  `flock-lib` / `native-tests` / `verify-sandbox` / `translation-pairing` / `vitest-scoped`。
- native `# fail 0`；jail 沙箱 `PASS=10 FAIL=0`；翻译对全一致；`vitest-scoped` = 12 files / 322 tests 全过；
  `freebsd/run-verify.sh` PASS=10 FAIL=0。
- 产包（T-0717，`tools/make-port-distfile.sh 0.2.3a4`，总耗时约 55 分钟）：
  `deepseek-harness-0.2.3a4-freebsd-amd64.tar.gz` **124,615,040 B**，
  sha256 `cb164e7441fd0ecab0c527dd877ae3c33ac68467e07d46178ba2eb34cccbcc2c`；
  `distinfo.fragment` 187 B；`pkg-plist.fragment` **56,022 行**。
  冒烟首轮失败不是坏包：alpha.4 **冷启 ~223 s、热启 ~190 s**（470 个包，主线程长时间在
  `vdbatch_process/statat` 扫盘），把 `DSH_SMOKE_WAIT` 调到 300 才等到 token 行。
- port（T-0718）：`make checksum` / `make stage` / `make check-plist` 全过（plist 56,023 行，
  比 fragment 多一行 `@dir .../node-addon-system-workspace/.release`——生成器只产文件/符号链接，不产 `@dir`）。
- 安装：`make install` 在 **pkg 2.9.2** 上必炸（见 §6.1），换 `pkg-static` 2.8.99.1 后一次成功；
  `dsh --version` = `0.2.3-alpha.4`，`pkg info deepseek-harness` = `0.2.3.a4`，
  `/usr/local/libexec/dsh-jail-run` = `4755 root:wheel`，临时实例 3997 无 token **401**。
- 上线（T-0719）：重启 `dsh_web` 后 **68 s** 恢复监听；无 token **401**、带 token **303 + Set-Cookie**、
  带 cookie **200**；日志 `SANDBOX_UNAVAILABLE` = 0、`EPERM` = 0；
  `dsh --profile headless` 跑一轮，沙箱里 `echo dsh-ok && uname -s` 原样回 `dsh-ok` / `FreeBSD`。

## 5. tag 与三远端

- 合并提交 `461cf6f759`；基线 tag `fork-after-upstream-v0.2.3-alpha.4` = `461cf6f759`（三远端已同步）。
- 发版 tag `freebsd-0.2.3a4` = `5ffcd2edd351d9e91626d0e949d2024c43859763`（peeled `49958d4a8e`）。
- 当前三远端 `master` = `f5c24088b9`（`49958d4a8e` port bump + `f5c24088b9` 去死镜像），
  github / gitea / gitcode 三处 sha 一致；`push.sh` 报的 tag `MISMATCH` 是拿 annotated tag 对象与
  commit 比较的口径差异，不是真失败（peeled 三处都是 `49958d4a8e`）。
- GitHub release `freebsd-0.2.3a4`（id 474518370）带四个产物：tar.gz、`distinfo.fragment`、
  `pkg-plist.fragment`、`devel-deepseek-harness.diff.gz`；经 `gh-proxy` 取 HEAD = **200**。

## 6. 新坑与新结论（下一轮直接用）

1. **pkg 2.9.2 装不了这种 pnpm 大包**：`pkg-static register -i <stage>` 在 pnpm 的相对符号链接上
   报 `Failed to chown/chmod … Bad file descriptor`（先后停在 `@smithy/core`、
   `@aws-sdk/client-bedrock-runtime`），失败后 `/usr/local/libexec/deepseek-harness` 根本没落盘。
   绕法：把 `ports-mgmt/pkg-devel`（2.8.99.1）的 `pkg-static` 解到 `/tmp`，`make install PKG_BIN=<它>`
   一次成功（旧 pkg 能读 2.9.2 的库）。**下次先查 pkg 是否已修，未修就用这招。**
2. **`make stage` 有 stamp 短路**：`work/.PLIST.mktmp` 是缓存，删了它却留着
   `work/.stage_done.*`，`check-plist` 会直接 `cannot open .PLIST.mktmp`；重跑必须两个一起删。
3. **plist 生成器不产 `@dir`**：`tools/make-port-distfile.sh` 用 `find -type f -o -type l`，
   上游只要多出空目录（这次是 `.release`），`check-plist` 必报 orphan，要手工补一行 `@dir`。
4. **冒烟等待要按版本给预算**：alpha.4 冷启 ~223 s；脚本已参数化 `DSH_SMOKE_WAIT`（**默认仍 90 s**，
   不抬默认值），产包时显式传 300。
5. **GitCode release 不能放二进制附件**：`attach_files`/`assets`/`uploads` 在 `api.gitcode.com` 和
   `gitcode.com` 全 404，release 页只有自动生成的源码包；所以 `MASTER_SITES` 已只留 GitHub
   （提交 `f5c24088b9`，原因写死在 Makefile 注释里）。
6. 下一轮（alpha.5 / rc.1）提示：先看 `pkg-static` 版本有没有修 §6.1；产包前预留 ≥60 分钟
   （clean 10 / deploy 15 / fixups 10 / smoke 4 / tar 20）；升级完先跑 `check-plist` 再补 `@dir`。
