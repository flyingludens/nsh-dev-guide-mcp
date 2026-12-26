# nsh-dev-guide-mcp（DSH bundle）

本 bundle 把仓库根目录的 `src/mcp-server.mjs` 以 stdio MCP 挂进 DSH（`serverName: nsh-dev-guide-mcp`），安装后工具前缀为 `mcp__nsh-dev-guide-mcp__*`。

## 安装前提（先生成机器相关的 cordis.patch.yml）

由于每台电脑仓库路径不同，`cordis.patch.yml` 不入库（已加入根目录 `.gitignore`），需先在克隆后的仓库根目录执行：

```bash
npm install
npm run setup:dsh
```

该脚本会从 `cordis.patch.example.yml` 生成 `cordis.patch.yml`（指向本机 `dsh-bundle/bin/start-mcp.sh` 的绝对路径，并确保脚本有可执行权限）。随后在 DSH 的 **Plugins → Add plugin** 选择 `dsh-bundle` 目录（或用 `plugin_manager` 的 `install_bundle`）。

## 工具一览（共 10 个，全部有真实逻辑与测试）

- **开发指导**：`guide_advise`（内置 NSH 官方样式组件方案、语言选择与项目结构方案、新项目 TSX 起步模板与任务级规则简报；支持 `projectStage: "new"`）、`guide_lookup`、`guide_checklist`（含 `kind: "new-project"` 等新检查表）、`guide_check_code`（内存 AST 静态预检）、`list_rules`（144 条规则 `implemented` 全为 `true`）、`get_standard`。
- **审计**：
  - `audit_native_gates`：脚本执行 `nsh check --format json` 与隔离目录的 `nsh build`（可选项目 `nsh test`）。
  - `audit_project`（默认 `mode: "fast"`）：原生门禁 + 96 个静态检测器 + 无头 `nsh test --trace` 默认场景矩阵 + 自定义场景 DSL + `ui/` 组件样本与受控反馈环测试 + 可选 `nsh compat check` / TUI 探针。
  - `audit_component_samples`：对 `ui/` 组件合成 variant/size/状态样本跑组件测试并返回测试源码。
  - `audit_emit_tests`：导出独立标准 `*.test.tsx`，CI 用返回的 `runCommand` 直接 `nsh test` 运行（默认 `overwrite: false` 拒绝覆盖已有文件）。

## 结果口径

规则台账 144 条全部注册执行器（不含像素截图审计）。覆盖状态严格区分 `passed`（仅 `auto` 规则真实评估干净）/ `violated` / `proxy-checked-clean`（启发式干净，非硬通过）/ `manual-review`（人工复核卡）/ `not-applicable` / `notCovered`（必附原因）。报告每次运行后内置 `design/finishing-groups-coverage-honesty` 自检器核对完成检查 15 组与人工 `pending-human` 标记。

详细使用说明与许可证（MITNC-1.0，No Claude）见仓库根目录 `README.md` 与 `LICENSE`。
