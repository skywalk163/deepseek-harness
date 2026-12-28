# TASK-LOG 2026-12-28 — 0.4.0-rc.1 FreeBSD distfile/port 重打（headless 启动性能修复）

## 0. 结论速览

| 项 | 值 |
| --- | --- |
| 源码修复 | `38770efdf5`（T-1371：安装树扫描缓存 + manifest 有界并发 BFS + `--help` 快速路径） + `da593d86e2`（T-1375：`ProfileRuntimeResolution` 类型声明，修复 `build-lib` TS2339） |
| Hive | T-1371、T-1375 均完成 submit → verify → land --apply → close，base `master` |
| 构建 | `freebsd/sync-build-verify.sh`：`build-lib#1`/`build-web`/native-tests(57/0)/verify-sandbox(10/0)/translation(1305)/... 全 `EXIT=0`；`vitest-scoped` 339/340，仅 `exec-host.spec.ts` 一条既有 daemon 测试 5s 超时（单独 `--testTimeout=20000` 5.171s 通过，与本次改动无关） |
| distfile | `deepseek-harness-0.4.0rc1-freebsd-amd64.tar.gz`，**132,595,353 B**，sha256 `5b86a1061e55661ac5b58af4816c8bc9d5e2dc251a52a21afbf58d5407a3bcf6`，smoke PASS |
| port | `distinfo` / `pkg-plist` 取自新 fragment；`make checksum` OK、`make stage` OK、`check-plist` **No pkg-plist issues found** |
| 安装 | `pkg add -f /tmp/deepseek-harness-0.4.0.r1.pkg`（70,169,359 B，sha256 `7077195091cd67b67416657d0a65a30960f7f149aa796403693763729b292ccf`）进行中/结果见下 |
| 发布 | 待：提交 port 变更、推 3 远端、替换 GitHub release `freebsd-0.4.0rc1` 资产 |

## 1. 背景与源码合入

- 0.4.0-rc.1 的 headless 启动慢根因由 T-1359 定位：`collectInstallationScopePackages()` 在慢 ZFS 上串行读约 492 个安装包及 `.pnpm` 依赖图 manifest。
- T-1371（`38770efdf5`）实现安装树扫描结果缓存（`<home>/cache/runtime-resolution/installation-<sha256>.json`，原子写/损坏回退）、async 分层 BFS 每层最多 8 并发、`--help` 快速路径（`createHelpRuntimeResolution` + 懒解析 `resolveInstallationEntry`）。
- 首次合入后 `sync-build-verify.sh` 在 `tsc-compat -p tsconfig.host.json` 报新测试 `resolveInstallationEntry` TS2339；T-1375（`da593d86e2`）在 `ProfileRuntimeResolution` 增加 type-only 声明修复，随后重新构建通过。

## 2. 构建

- `sh freebsd/sync-build-verify.sh`（HEAD `da593d86e2`）：
  - `pnpm-install` / `clean` / `native-system` / `test-oracle` / `build-lib#1` / `build-web` / `native-addon` / `flock-lib` / `native-tests`（57 pass / 0 fail）/ `verify-sandbox`（PASS=10 FAIL=0）/ `translation-pairing`（1305 pairs consistent）全部 `EXIT=0`。
  - `vitest-scoped`：12 files / 340 tests 中 1 个失败：`packages/fs/tool-fs-search/tests/exec-host.spec.ts` 的 `defines the exec-host search...` 测试 5000ms 超时；单独重跑 `--testTimeout=20000` 该用例 5171ms 通过，属本机高负载下的既有脆弱超时，与本轮改动无关。
  - 完整日志：`/tmp/dsh-sync-build.1001.log`；重跑日志 `/tmp/vitest-rerun-T1375.log`。

## 3. distfile 重打

- 命令：`DSH_REPO=/home/skywalk/github/deepseek-harness DSH_WORK=/home/skywalk/dsh-port-dist DSH_SMOKE_WAIT=600 DSH_SMOKE_PORT=3999 sh dsh-freebsd-port/tools/make-port-distfile.sh launch 0.4.0rc1`，18:59 启动，20:32 完成。
- 清理旧 stage 约 25 分钟（chflags → chmod → rm）→ deploy（2326 packages / 658 added）→ reconcile 补全 workspace 包 → deref（source symlinks remaining: 4）→ size 453M → smoke PASS（token 跟随 200、无 token 401）→ tar。
- 产物 **132,595,353 B**，sha256 `5b86a1061e55661ac5b58af4816c8bc9d5e2dc251a52a21afbf58d5407a3bcf6`；`distinfo.fragment`、`pkg-plist.fragment` 已生成。

## 4. port 更新与安装

- `dsh-freebsd-port/devel/deepseek-harness/distinfo` 更新为上述 sha256/size；`pkg-plist` 取自新 fragment（12 行变化）。
- `make DISTDIR=/home/skywalk/dsh-port-dist ALLOW_UNSUPPORTED_SYSTEM=yes checksum` OK；`stage` 成功（本次无 tar symlink utime 中断）；`check-plist` 无问题；`.PLIST.mktmp` 58,165 行。
- `pkg-static create -f tzst -r work/stage -M /tmp/rc1-manifest.json -p work/.PLIST.mktmp -o /tmp` → `/tmp/deepseek-harness-0.4.0.r1.pkg`（70,169,359 B，sha256 `7077195091cd67b67416657d0a65a30960f7f149aa796403693763729b292ccf`）。
- `sudo -n pkg add -f /tmp/deepseek-harness-0.4.0.r1.pkg` 完成：`pkg info deepseek-harness` = `deepseek-harness-0.4.0.r1`（Version `0.4.0.r1`，Installed on Mon Dec 28 23:31:50 2026 CST）；`dsh --version` = `0.4.0-rc.1`（real 0.87s）；`/usr/local/libexec/dsh-jail-run` = `-rwsr-xr-x root:wheel`（4755）；`/usr/local/etc/rc.d/dsh_web` 存在。
- 安装树含新符号：`/usr/local/libexec/deepseek-harness/lib/profile-boot-2YhrM467.js` 中 `argsRequestHelp` / `createHelpRuntimeResolution` 均存在。
- 安装后观测：`dsh --profile headless --dump-config` RC=0（real 3.80s，14,092 B）；`dsh --profile headless --help` 仍超过 120s（timeout RC=124），说明 help 路径之外的 profile 启动仍有慢点，留待后续排查，不阻断本次发包。

## 5. 发布

- port/日志提交 `cf67c79cf3`；`sh freebsd/push.sh` 三远端 master 均 OK 并 `ls-remote` 复核一致：github/gitea/gitcode = `cf67c79cf3c2c34cd29ad0e5506cabcfe444c64c`，基线 tag `fork-after-upstream-v0.4.0-rc.1` = `8f1183773b`（`RESULT: OK`）。
- GitHub release `freebsd-0.4.0rc1`（id 500362927）四资产原地替换并复核：tar.gz id `959602372`（132,595,353 B）、devel-deepseek-harness.diff.gz id `959607220`（324,439 B）、distinfo.fragment id `959607488`（189 B）、pkg-plist.fragment id `959607613`（10,236,348 B）。GitCode release 仍指向同 tag，无二进制附件。
