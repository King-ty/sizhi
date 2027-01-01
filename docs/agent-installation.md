# 安装与卸载 Agent 组件

安装前选定用户级 `--scope user` 或项目级 `--scope project`。项目级默认使用当前目录，也可传 `--project-dir`。用 `--dry-run` 预览。命令行脚本执行需要 `--yes`，不会自动开启报告保存。

## 第一次接入

默认使用本机 CLI 和一份通用 Skill。用户级安装在 `~/.agents/skills/legal-verifier/`，项目级安装在项目根下的 `.agents/skills/legal-verifier/`。目录中包含 `SKILL.md` 和三个示例。安装记录是旁边的 `legal-verifier.sizhi-install.json`。默认不注册 MCP，不修改已有的 MCP 配置。

```sh
# 预览项目级安装，然后按相同范围执行
sizhi install --scope project --dry-run
sizhi install --scope project --yes

# 为 Cursor 单独加装、卸载 MCP，保留通用 Skill
sizhi install --scope project --agent cursor --no-skill --yes
sizhi uninstall --scope project --agent cursor --no-skill --yes

# 移除共用的 Skill 会影响读取此目录的所有客户端
sizhi uninstall --scope project --agent universal --yes
```

支持通用目录的客户端可共用同一份 Skill。`--agent codex`、`--agent kimi`、`--agent kimi-code` 是 `--agent universal` 的 Skill 别名，不会自动配置这些客户端的 MCP。安装后重开客户端会话，检查能否发现 `legal-verifier` 并调用本机 `sizhi`。也可指定 `--agent cursor`、`--agent vscode` 或 `--agent claude` 使用专用目录。

交互安装可以分别选择通用 Skill 和某个客户端的 MCP。非交互方式要保留通用目录时，按上例分两步操作。要一次安装专用 Skill 和 MCP，可以运行 `sizhi install --scope project --agent cursor --with-mcp --yes`。独立的 MCP 和通用 Skill 分开登记。已有专用目录会原地升级，不自动迁移。

## Claude 的共享 Skill

```sh
sizhi install --scope user --agent claude
sizhi install --scope user --agent claude-code --with-mcp
sizhi install --scope user --agent claude-desktop --no-skill
```

第一条管理共享目录 `.claude/skills/legal-verifier/`。第二条给 Claude Code 加装 MCP。第三条只配置 Claude Desktop 的 MCP。用户级选装 MCP 时要指定客户端，交互终端也可以从列表选择。Claude Desktop 没有项目级 MCP 配置。

```sh
sizhi uninstall --scope user --agent claude-desktop --no-skill
sizhi uninstall --scope user --agent claude
```

第一条只移除 Desktop 的 MCP，保留 Code 的配置和共享 Skill。第二条移除共享 Skill，会影响使用此目录的所有客户端。卸载指定客户端时，有该客户端的受管 MCP 就只处理该 MCP。没有注册时，旧名称 `claude-code` 和 `claude-desktop` 仍可用来管理共享 Skill。若只希望操作 MCP，请加 `--no-skill`。

## 记录与兼容性

Claude 共享 Skill 只有一份 `.claude/skills/legal-verifier.sizhi-install.json`，各客户端的 MCP 记录位于各自配置文件旁。旧版本将两者合并记录。升级时按安装目录合并旧 Skill 记录，保留各端独立的 MCP 登记。仅预览不会迁移记录。修改过的文件在默认卸载时保留，备份独立于安装记录。

## 已有 MCP 配置

如果目标配置已经有完全相同的 `sizhi` 条目，交互安装会询问是否让司直接管。回车、拒绝和非交互执行都保留手工配置，后续默认升级与卸载不会修改它。选择接管后只登记归属，原文件字节保持不变。最终确认前取消不会写入登记。

`--yes` 只确认本次执行。同名条目内容不同仍适用冲突保护，不能用 `--yes` 跳过。需要替换时请先预览，确认后显式选择覆盖。自定义配置中的其他条目会保留。

## 自动选择安装目标

在指定的用户级或项目级范围内执行 `sizhi install` 或 `sizhi uninstall`，优先检查司直在已知位置写入的记录。仅安装了 Skill 时也能识别，其他客户端偶然存在的 MCP 配置不会抢占已登记目标。Claude 的共享 Skill 只列一次，各端已登记的 MCP 可以单独选择。

只有一个目标时自动选定。仅安装 Skill 的候选项显示实际目录。单独列出的 MCP 只管理该客户端的配置，不会升级或删除同一客户端的 Skill。多个目标时，终端只选择一个，脚本与预览请用 `--agent` 指定。不扫描整个磁盘。自定义配置或非标准目录请显式提供原路径。格式无效或指向其他目标的记录不会参与自动选择。
