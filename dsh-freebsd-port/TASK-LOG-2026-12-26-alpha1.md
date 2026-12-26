# TASK-LOG 2026-12-26 — 0.4.0-alpha.1 升级（FreeBSD fork）

## 0. 结论速览

| 项 | 值 |
| --- | --- |
| 上游 tag / sha | `dsh-v0.4.0-alpha.1` = `e018ed8b99eca2bef24dcd5299146e4e9ab002c4`（prerelease） |
| 合并提交 | `1aa38bb2e05f2bdb33756315f13d7af4d3ee99dd`（双亲 `feb83057f5` + `e018ed8b99`），**冲突 2 处**（`.github/workflows/ci-master.yml`、`e2e.yml`）已解 |
| 基线 tag | `fork-after-upstream-v0.4.0-alpha.1`（tag 对象 `63f0f0039bd407bc4a305474698e40e8fe61c433`）→ `1aa38bb2e0` |
| 上游增量 | 851 commit（`dsh-v0.3.0-rc.4..dsh-v0.4.0-alpha.1`），合并 diff 5497 files changed，+159929 −100572；fork 侧仍有 79 个非端口文件改动（`dsh-freebsd-port`/`freebsd` 之外） |
| 构建 | `freebsd/sync-build-verify.sh` 11/12 步 `EXIT=0`（native tests **57 pass / 0 fail**、verify-sandbox **PASS=10 FAIL=0**、translation **1269 pairs all consistent**）；`vitest-scoped` 2 例 5s 内建超时为宿主机高负载（load ~9）假红，isolated rerun 通过（exec-host.spec **70/70**、单用例 6.2s 通过、ripgrep **14/14**）；`audit-merge.sh` RESULT 全部 `[OK]` |
| distfile | `deepseek-harness-0.4.0a1-freebsd-amd64.tar.gz`，**130,194,994 B**，sha256 `048e7f76c5d2f87921f42d4af4fdd3f49cfaaad48608da0d9d27636037a0e0f6`，smoke PASS |
| port | `DISTVERSION=0.4.0a1`（pkg `0.4.0.a1`），`check-plist` 无问题，`pkg add -f` 后 `dsh --version` = `0.4.0-alpha.1`，`dsh-jail-run` = `4755 root:wheel` |
| 发布 | GitHub release `freebsd-0.4.0a1`（id **497952190**，4 资产）；GitCode 空 release；三远端 master/tag 一致 |
| 关键发现 | 插件 `dsh-providers-hub@2.53.261213` 的 peer 范围只到 `^0.3.0-rc.1`，在 0.4.0-alpha.1 上被**跳过**（`dsh: skipping profile bundle`），headless 的 `raccoon` provider 报 `NO_ADAPTER`；升级到 `2.64.261225`（peer 已含 `^0.4.0-alpha.1`）后插件正常加载。web 已恢复；headless 仍报 `raccoon: 登录态已过期，请重新登录`（账号态，需机主重新登录） |

## 1. 同步合并（T-1300）

- 取上游 tag 并核对 sha 后 `git merge --no-ff --no-edit dsh-v0.4.0-alpha.1`，冲突 2 处：`.github/workflows/ci-master.yml`（取上游 ours=upstream）、`.github/workflows/e2e.yml`（取上游后把 fork 的 `Disabled 2026-09-02` 说明块放回原位置）。
- `sh freebsd/audit-merge.sh dsh-v0.4.0-alpha.1` → **RESULT: 全部 [OK]**。
- 合并提交 `1aa38bb2e0` 上打 `fork-after-upstream-v0.4.0-alpha.1` 基线 tag（annotated，tag 对象 `63f0f0039b`）。
- 折叠判断：磁盘余量 25G，未做 `git gc --prune=now --aggressive`。

## 2. 构建与验证（T-1300）

- `freebsd/sync-build-verify.sh` 12 步中 11 步 `EXIT=0`：pnpm-install / clean / native-system / test-oracle / build-lib / build-web / native-addon / flock-lib / native-tests / build-tests / verify-sandbox / translation-pairing。
- `native-tests`：**57 pass / 0 fail**；`verify-sandbox`：**PASS=10 FAIL=0**；`translation-pairing`：**1269 pair(s) all consistent**。
- ⚠️ `vitest-scoped` `EXIT=1`：12 files / 340 tests 中 1 failed（`packages/fs/tool-fs-search/tests/exec-host.spec.ts` 5103ms > 内建 5000ms timeout），宿主机 load ~9。isolated rerun：`exec-host.spec.ts` 单文件 **70/70 pass**；重跑整组仍偶发超时（同因）；`packages/sandbox/sandbox-local/tests/local.spec.ts` 的 `loads the full source runner` spawnSync 5s 超时在高负载下同样假红，单用例孤立重跑 **6.2s 通过**；`packages/util/ripgrep` **14/14 pass**。
- `sh freebsd/run-verify.sh`：**PASS=10 FAIL=0**。

## 3. 产包（distfile，T-1301）

- `DSH_REPO=... DSH_WORK=/home/skywalk/dsh-port-dist DSH_SMOKE_WAIT=300 DSH_SMOKE_PORT=3999 sh dsh-freebsd-port/tools/make-port-distfile.sh 0.4.0a1`，21:26 启动；清理旧目录（chflags/chmod/rm 在 25 万+ 文件上约 40 分钟）→ deploy → fixups（reconcile 补 6 个 workspace 包，deref 4 个残留 symlink）→ size 445M。
- smoke：脚本 300s 等待不足（load ~11 下 web 冷启动约 5.5 分钟才出 token），脚本退出码 1；未重跑（重跑须重做清理+部署），在已部署 stage 上手工续跑：`/?token=…` 跟随 **200**、无 token **401**，`smoke.log` 记 PASS。
- tar --uid 0 --gid 0 --uname root --gname wheel 正常；产物 **130,194,994 B**，sha256 `048e7f76c5d2f87921f42d4af4fdd3f49cfaaad48608da0d9d27636037a0e0f6`；`distinfo.fragment` 187 B、`pkg-plist.fragment` 10,162,160 B（**57,400 行**）。

## 4. port 更新与安装（T-1302）

- `DISTVERSION` 0.3.0rc4 → **0.4.0a1**；README.md / README.zh.md 同步；`distinfo` 与 `pkg-plist` 取自 fragment（pkg-plist 55,244 行变更）。
- `make checksum` OK → `do-build` / `do-install` OK → 手工补 `.PLIST.mktmp` 的 `@(root,wheel,0755) etc/rc.d/dsh_web` → `make check-plist`：**No pkg-plist issues found**（CHECKPLIST_RC=0）。
- `pkg-static create -f tzst -r work/stage -M /tmp/alpha1-manifest.json -p work/.PLIST.mktmp -o /tmp` → `/tmp/deepseek-harness-0.4.0.a1.pkg`（**69,673,583 B**）。
- `sudo -n pkg add -f`（约 30 分钟）`ADD_RC=0`：`pkg info deepseek-harness` = **0.4.0.a1**（Installed on Sat Dec 26 08:57:19 2026 CST）；`dsh --version` = **0.4.0-alpha.1**；`/usr/local/libexec/dsh-jail-run` = `-rwsr-xr-x root:wheel`；`/usr/local/etc/rc.d/dsh_web` 存在；安装树 `package.json` version `0.4.0-alpha.1`。
- port 提交 `80a98b17ae93a0434b99c22a189fe89b6ac5436a`（`port: deepseek-harness 0.4.0a1 (distfile 0.4.0-alpha.1, plist from fragment)`，5 files，+27766 −27488）。

## 5. 发布与推送（T-1303）

- annotated tag `freebsd-0.4.0a1`（tag 对象 `eb90e418e60168e8780fb488ba58efae11d5030c`）→ `80a98b17ae`。
- `sh freebsd/push.sh` → github / gitea / gitcode 三端 `master` + 基线 tag + 发版 tag 全部 `RESULT: OK`。
- GitHub release `freebsd-0.4.0a1`（id **497952190**）四资产：
  - `deepseek-harness-0.4.0a1-freebsd-amd64.tar.gz` 130,194,994 B（asset 943972379）
  - `distinfo.fragment` 187 B（asset 943974899）
  - `pkg-plist.fragment` 10,162,160 B（asset 943974998）
  - `devel-deepseek-harness.diff.gz` 332,765 B（asset 943975215；`git diff freebsd-0.3.0rc4..HEAD -- dsh-freebsd-port/devel | gzip -9`）
- GitCode 空 release：tag `freebsd-0.4.0a1`，name `FreeBSD runtime bundle 0.4.0a1`，正文指向 GitHub 资产。

## 6. 服务重启与冒烟（T-1303）

- 现场状况：旧 `rc.d dsh_web`（`/usr/local/bin/dsh web` 经 daemon 托管，隔夜遗留进程 75194）仍占 3080，且 repo 的 `dsh-web-restart.sh` 只认 `pnpm dsh:freebsd` argv，`status` 误报 NOT running。处理：`sudo -n service dsh_web stop` 清掉旧 rc.d 进程 → `dsh-web-restart.sh stop/restart` 重启 repo 托管 dev 进程（`pnpm dsh:freebsd web`，监听 3080，pid 46776）。
- 插件兼容：`dsh-providers-hub@2.53.261213` 在 0.4.0-alpha.1 被拒（peer 只到 `^0.3.0-rc.1`），web 日志 `skipping profile bundle` 3 次、headless `NO_ADAPTER: no adapter registered for provider "raccoon"`。`dsh plugin --profile headless/web add dsh-providers-hub@2.64.261225`（peer 已含 `^0.4.0-alpha.1`）升级两 profile 后重启，新启动行 `skipping profile bundle` 计数 **0**。
- HTTP（升级插件重启后）：无 token **401**、`/?token=…` **303 + Set-Cookie**、带 cookie 跟随 **200**、cookie 复用 **200**。
- 日志近 400 行 `SANDBOX_UNAVAILABLE` / `EPERM` / `NO_ADAPTER` / `version-mismatch` 均 **0**。
- `dsh --version`：**0.4.0-alpha.1**，`/usr/bin/time -p` real **0.42s / 0.53s / 0.59s**（显著快于 rc4 的 5~6s）。
- ⚠️ `dsh --profile headless "reply with the single word OK"`：升级插件后不再报 NO_ADAPTER，但报 `dsh: UNKNOWN: raccoon: 登录态已过期，请重新登录`（HEADLESS_RC=1）——provider 账号态过期，需机主重新登录，不是代码回归；另有 openai-gateway 8326 被 web 占用提示（与 rc4 同）。
- `dsh-providers-hub` 新版本在 headless 与 web 两个 profile 的 `package.json` 均为 `2.64.261225`。

## 7. 下一轮提示

1. 发布顺序沿用：commit → push master + 基线 tag + 发版 tag → 建 GitHub/GitCode release → 上传四资产。
2. 0.4.0 起 profile 插件有 peer 版本闸门：升级后先看日志 `skipping profile bundle`；`dsh-providers-hub` 需 ≥ `2.64.261225`（含 `^0.4.0-alpha.1`）。应急豁免 `dsh plugin allow-version <pkg@ver> --dsh-version <ver> --accept-risk` 仅作最后手段。
3. 宿主机高负载（load 8~13）时清理旧 stage（`chflags/chmod/rm`）、`pkg add -f`、`tar` 都会数十分钟，不要误判挂死；`make-port-distfile.sh` 的 `DSH_SMOKE_WAIT=300` 在低负载之外可能不够（本轮冷启动约 5.5 分钟），可按需调大。
4. rc.d `dsh_web`（`/usr/local/bin/dsh web`）与 repo 的 `dsh-web-restart.sh`（`pnpm dsh:freebsd web`）是两套入口，重启前先 `sockstat -4 -l | grep 3080` 确认端口占用者。
5. 其余沿用：`merge --no-ff` → `audit-merge.sh` → `sync-build-verify.sh` → `make-port-distfile.sh` → 覆盖 port 片段 → 手工补 work/stage → `check-plist` → `pkg-static create` + `pkg add -f` → 重启 dsh_web 冒烟 → 推送 + 归档。
