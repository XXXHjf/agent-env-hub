# AgentEnv Hub

[English](https://github.com/XXXHjf/agent-env-hub#readme) · **简体中文**

在一个本地面板查看 Codex、Claude Code、Cursor 等工具共用了哪些 Skill，选定哪些 Agent 可以使用它们，检查插件、MCP 服务和开发工具版本。

[![Checks](https://github.com/XXXHjf/agent-env-hub/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/XXXHjf/agent-env-hub/actions/workflows/checks.yml)
[![Node.js 22.19+](https://img.shields.io/badge/Node.js-22.19%2B-339933.svg)](https://nodejs.org/)
[![MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/XXXHjf/agent-env-hub/blob/main/LICENSE)

## 快速体验

在 Windows、macOS 或 Linux 上安装 [Node.js 22.19 及以上版本](https://nodejs.org/)，在终端运行以下命令。首次使用时按提示确认下载。命令中的参数只为本次运行允许从指定的发布地址安装。

```sh
npx --allow-remote=root https://github.com/XXXHjf/agent-env-hub/releases/download/v0.3.1/agent-env-hub-0.3.1.tgz
```

浏览器默认打开 `http://127.0.0.1:3847`。Hub 只监听本机，按 `Ctrl+C` 停止。请在需要管理的电脑上运行。想先看看效果，可以用内置示例数据启动，跳过本机扫描。

```sh
npx --allow-remote=root https://github.com/XXXHjf/agent-env-hub/releases/download/v0.3.1/agent-env-hub-0.3.1.tgz --demo
```

![总览展示各个 Agent、共享的 Skill 和诊断提示](https://raw.githubusercontent.com/XXXHjf/agent-env-hub/v0.3.1/docs/media/overview.png)

### 其他启动方式

- [下载 v0.3.1 安装包](https://github.com/XXXHjf/agent-env-hub/releases/download/v0.3.1/agent-env-hub-0.3.1.tgz) 后，在下载目录运行 `npx ./agent-env-hub-0.3.1.tgz`。
- 在无桌面的主机上加 `--no-open`，可通过 SSH 本地端口转发访问控制台。用 `--port 4850` 指定其他端口。
- `--sync` 会按已保存的范围同步真实链接和清单，完成后退出。它不能与 `--demo` 同用。用 `--help` 查看全部选项。

## 管理本地 Skill

在总览打开 Skill，勾选适用的 Agent，点击**迁入管理**。Hub 会先备份原目录，再将完整目录移到 `~/.agent-env-hub/skills/<名称>/`，为选中的 Agent 建立目录链接。如果原目录位于 `~/.agents/skills/`，迁移后该位置的旧入口也会移走。其他 Skill 保留原位。

再次打开 Skill，勾选或取消 Agent，点击**保存适用范围**即可。**全选**会保存为全局，以后完整扫描发现新的受支持 Agent 时会自动补上链接。指定几个 Agent 时，名单保持固定。取消已托管 Skill 的全部勾选，可仅保留 Hub 中的本体。Codex 也通过显式链接使用托管的 Skill，已有的禁用规则会在详情中提示。针对 Antigravity，Hub 还会同步维护 `~/.gemini/config/skills.json` 中指向 `~/.agent-env-hub/skills/` 的 `include_only` 清单条目（保留用户的其余 `entries`、`inherits` 与 `exclude`），使 Windows 下 Antigravity 无需复制文件即可自动发现托管技能。遇到同名目录时，Hub 保留已有内容并提示冲突。

从仓库导入子目录会直接存入 Hub。通过 Skills CLI 从 GitHub 安装时沿用 CLI 的目录布局，安装后可按需迁入。系统内置 Skill 和指向外部目录的链接不参与迁移。

用户主目录经过 Windows 目录联接或 macOS、Linux 符号链接时，Hub 会按实际路径匹配 Skill 和 Codex 禁用规则。指向外部目录的 Skill 仍不能迁入。

下面的操作在隔离的示例目录中实录。请在普通模式下保存范围，演示模式不提供迁移操作。

![在 Skill 详情中勾选适用的 Agent 并保存](https://raw.githubusercontent.com/XXXHjf/agent-env-hub/v0.3.1/docs/media/skill-scope.gif)

## 检查开发环境

打开开发环境页，对照本机版本和推荐版本，查看升级命令与发布说明。CLI 检测使用启动终端的 PATH，能否直接升级取决于安装方式和账户权限。

![开发工具的版本、状态和可用更新](https://raw.githubusercontent.com/XXXHjf/agent-env-hub/v0.3.1/docs/media/environment.png)

数据库服务控制支持 Windows 注册服务、macOS 当前 Homebrew 管理的服务和 Linux systemd 单元。多个匹配实例、Docker、Postgres.app 和手动安装的实例请在原管理器中操作。

## 核心特性

- **基于真实路径聚合的共享技能管理与诊断**
  - 扫描 `~/.agent-env-hub/skills/`、`~/.agents/skills/`、`~/.gemini/config/skills.json`、已检测 Agent 的技能目录及 `.skill-lock.json`，通过 `realpath` 解析 Windows Junction 与 Symlink 挂载关系。
  - 支持读取 Codex `~/.codex/config.toml` 中的 `[[skills.config]]`（`enabled = false`），准确还原对共享技能的屏蔽状态。
  - 自动诊断失效断链（`BROKEN_LINK`）、跨端互指（`CROSS_AGENT_LINK`）、同名未共享目录（`DUPLICATE_NAME`）与内容哈希漂移（`DIVERGENT_COPY`）。失效链接可清理，跨端链接可在技能详情中迁入管理。
  - 点击卡片即可侧滑预览 `SKILL.md` 渲染效果或 Markdown 原文，并支持按 Agent 开关挂载。
- **自动探测 20 款主流与二线 AI Agent**（未安装的不显示）：
  - **一线客户端**：Antigravity、Claude Code、Codex、Cursor、Windsurf、Gemini CLI、GitHub Copilot、OpenCode
  - **二线客户端**：Hermes Agent、WorkBuddy、CodeBuddy、Cline、Roo Code、Trae、Kiro、Goose、Qoder、OpenClaw、Factory Droid、Augment Code
  - 按已检测出的工具生成独立专属面板，分栏查看各自 Skills（Codex 区分 `.system` 内置技能）、Plugins 启停与 MCP 服务列表。
  - 显示已探测到的 CLI 版本、官方发布说明和可复制的升级命令。在 Agent 面板、技能抽屉和备份记录中可直接打开对应目录。
- **本地系统与开发环境监测**
  - 并发探测 `Node.js`、`npm`、`pnpm`、`Python`、`Java (JDK)`、`Maven`、`Git`、`GitHub CLI (gh)`、`Rust (cargo)`、`MySQL`、`PostgreSQL` 的安装状态、版本、可执行路径与官方最新稳定版比对。
  - Node.js、Java 和 MySQL 均以最新 LTS 版本为比对目标。内置工具提供官方下载页与发布说明，支持在界面中直接升级受支持的已安装工具，未安装工具提供可复制的安装命令。
  - 探测并可直接启停、重启 MySQL 与 PostgreSQL 系统服务（Windows `Win32_Service` / `ServiceController`、macOS `brew services`、Linux `systemctl`）。
  - 支持在设置界面自定义增删额外本地 CLI 工具（保存于 `~/.agent-env-hub/tools.config.json`）。
- **代理自适应的远程更新检测与安全写操作**
  - 自动识别环境变量或 Windows 系统代理，通过 `git ls-remote` 检测 GitHub 源技能更新（绕开 GitHub API 限流），支持一键调用 `npx skills update -g` 并实时流式查看终端日志。
  - 总览页可使用 Skills CLI 从 GitHub 安装技能，也可将仓库子目录导入 Hub 管理目录并挂载到选定的 Agent。安装过程实时显示日志。
  - 可从技能卡片查看上游及 GitHub Compare。稀疏技能支持预览文件差异，内容一致时可记录已同步的提交。应用文件更新前会在 `~/.agent-env-hub/backups/` 备份。
- **内置设置、双语切换与一键导出**
  - 在设置页面随时切换 **简体中文 / English**、**跟随系统 / 浅色 / 深色模式** 及网络代理模式。
  - 一键复制或下载脱敏的 Markdown / JSON 环境快照清单。

## 从源码运行

```sh
git clone https://github.com/XXXHjf/agent-env-hub.git
cd agent-env-hub
npm ci
npm run build
npm start
```

开发时用 `npm run dev` 启动 API（3847）和 Vite（3848）。`npm run demo` 构建并启动演示版本。提交前运行 `npm run typecheck`、`npm test`，构建后运行 `npm run test:package`，检查安装包、命令行、页面资源和 API。

## 开源协议

[MIT](https://github.com/XXXHjf/agent-env-hub/blob/main/LICENSE)
