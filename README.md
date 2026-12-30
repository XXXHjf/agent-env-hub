# AgentEnv Hub

**English** · [简体中文](https://github.com/XXXHjf/agent-env-hub/blob/main/README.zh-CN.md)

See which skills Codex, Claude Code, Cursor and other agents share. Choose which agents can use each skill, inspect plugins and MCP servers, and check your development tools from one local dashboard.

[![Checks](https://github.com/XXXHjf/agent-env-hub/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/XXXHjf/agent-env-hub/actions/workflows/checks.yml)
[![Node.js 22.19+](https://img.shields.io/badge/Node.js-22.19%2B-339933.svg)](https://nodejs.org/)
[![MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/XXXHjf/agent-env-hub/blob/main/LICENSE)

## Quick start

Install [Node.js 22.19 or later](https://nodejs.org/) on Windows, macOS or Linux. Run the command below and confirm the download when prompted. The flag permits this release URL for the current command only.

```sh
npx --allow-remote=root https://github.com/XXXHjf/agent-env-hub/releases/download/v0.3.1/agent-env-hub-0.3.1.tgz
```

Hub opens `http://127.0.0.1:3847` by default. It listens on loopback only. Run it on the machine you want to manage and press `Ctrl+C` to stop. To explore the dashboard with sample data and skip local scanning, use the demo command.

```sh
npx --allow-remote=root https://github.com/XXXHjf/agent-env-hub/releases/download/v0.3.1/agent-env-hub-0.3.1.tgz --demo
```

![Overview of detected agents, shared skills and diagnostics](https://raw.githubusercontent.com/XXXHjf/agent-env-hub/v0.3.1/docs/media/overview.png)

### Other ways to run Hub

- [Download the v0.3.1 package](https://github.com/XXXHjf/agent-env-hub/releases/download/v0.3.1/agent-env-hub-0.3.1.tgz) and run `npx ./agent-env-hub-0.3.1.tgz` in the download directory.
- On a headless machine, add `--no-open` and use SSH local port forwarding. Use `--port 4850` to choose a different port.
- `--sync` reconciles real links and manifests with saved scopes, then exits. It cannot be combined with `--demo`. See `--help` for all options.

## Manage a local skill

Open a skill in the overview, select its agents, then choose **Migrate to Hub**. Hub backs up the original directory, moves it to `~/.agent-env-hub/skills/<name>/`, and creates directory links for the selected agents. Migrating from the native shared pool (`~/.agents/skills/`) also removes the original entry there. Other skills stay in place.

Reopen the skill and choose **Save scope** to change its agents. **Select all** saves a global policy. A full rescan adds links for newly detected supported agents. A selected list stays fixed. Codex receives an explicit link like other agents. For Antigravity, Hub also syncs an `include_only` entry for `~/.agent-env-hub/skills/` in `~/.gemini/config/skills.json` (preserving any user `entries`, `inherits`, and `exclude`) so Antigravity discovers managed skills on Windows without duplicating files. Clear all selections on a managed skill to keep only its Hub copy. Existing Codex disable rules are reported and left intact. If another skill occupies a destination, Hub preserves it and reports the conflict.

Repository subdirectory imports use Hub storage directly. GitHub installs through the Skills CLI retain the CLI’s layout until you explicitly migrate a skill. Built-in system skills and external link targets are outside the migration workflow.

Hub resolves home directories reached through Windows junctions or POSIX symlinks when matching skills and Codex disable rules. Skills linked to external directories remain ineligible for migration.

The recording below uses an isolated sample profile. Run Hub in normal mode to save a scope. Demo mode leaves migration controls hidden.

![Selecting agents for a skill and saving its access scope](https://raw.githubusercontent.com/XXXHjf/agent-env-hub/v0.3.1/docs/media/skill-scope.gif)

## Check your development environment

Compare installed and recommended tool versions, inspect upgrade commands and follow links to release notes. CLI detection uses the launching terminal’s PATH. In-app upgrades depend on how the tool was installed and on account permissions.

![Development tools with installed versions, status and available updates](https://raw.githubusercontent.com/XXXHjf/agent-env-hub/v0.3.1/docs/media/environment.png)

Database controls support registered Windows services, the active Homebrew installation on macOS, and systemd units on Linux. Use the original manager for multiple matching instances, Docker, Postgres.app and manual installations.

## Key Features

- **Realpath-Based Shared Skills & Junction/Symlink Diagnostics**
  - Scans `~/.agent-env-hub/skills/`, `~/.agents/skills/`, `~/.gemini/config/skills.json`, detected agent skill directories, and `.skill-lock.json`, resolving Windows Junctions and POSIX symlinks by canonical `realpath`.
  - Respects Codex `[[skills.config]]` (`enabled = false`) overrides in `~/.codex/config.toml` alongside native shared-pool loading.
  - Flags broken symlinks (`BROKEN_LINK`), cross-agent direct links (`CROSS_AGENT_LINK`), duplicate unlinked copies (`DUPLICATE_NAME`), and content hash drift (`DIVERGENT_COPY`). Broken links can be removed and cross-agent links can be migrated from the skill drawer.
  - Built-in slide-over `SKILL.md` previewer (rendered Markdown + raw source).
- **Auto-Detection for 20 Tier-1 & Tier-2 AI Agents** (uninstalled tools stay hidden):
  - **Tier 1**: Antigravity, Claude Code, Codex, Cursor, Windsurf, Gemini CLI, GitHub Copilot, OpenCode
  - **Tier 2**: Hermes Agent, WorkBuddy, CodeBuddy, Cline, Roo Code, Trae, Kiro, Goose, Qoder, OpenClaw, Factory Droid, Augment Code
  - Dedicated per-agent panels for Skills (including Codex `.system` separation), Plugins (with enable/disable toggles for Antigravity, Claude Code, Codex), and MCP servers.
  - Shows detected CLI versions, links to release notes and copies upgrade commands where supported. Open known agent, skill, and backup folders in the system file manager.
- **Local Dev Environment & Service Monitor**
  - Probes `Node.js`, `npm`, `pnpm`, `Python`, `Java (JDK)`, `Maven`, `Git`, `GitHub CLI (gh)`, `Rust (cargo)`, `MySQL`, and `PostgreSQL` (version, executable path, and comparison with latest stable releases).
  - Compares Node.js, Java, and MySQL against the newest LTS release. Each built-in tool links to its official download and release notes, runs upgrades directly where supported, and offers copyable install commands for missing tools.
  - Probes and controls (`Start` / `Stop` / `Restart`) MySQL and PostgreSQL OS services via Windows `Win32_Service` / `ServiceController`, macOS `brew services`, or Linux `systemctl`.
  - Add custom CLI tools directly in Settings (`~/.agent-env-hub/tools.config.json`).
- **Proxy-Aware Remote Update Checks & Safe Mutations**
  - Checks GitHub-sourced skills via `git ls-remote` (avoiding GitHub REST API rate limits) and triggers `npx skills update -g` with live streaming terminal logs.
  - Install skills from a GitHub repository via the Skills CLI, or import a single directory into Hub storage and mount it to selected agents. Both modes stream progress.
  - Follow upstream GitHub and Compare links from skills. Preview a sparse update and confirm an empty diff to record the matching upstream commit. Applying changes creates a backup under `~/.agent-env-hub/backups/`.
- **Bilingual (EN / 简体中文), Themeable (System / Light / Dark) & Exportable**
  - Switch language, color theme, and proxy settings inside the Settings view.
  - Export a redacted Markdown or JSON environment inventory in one click.

## Run from source

```sh
git clone https://github.com/XXXHjf/agent-env-hub.git
cd agent-env-hub
npm ci
npm run build
npm start
```

Use `npm run dev` for the API (3847) and Vite (3848) with hot reload. `npm run demo` builds and starts the demo. Run `npm run typecheck` and `npm test` before submitting changes. After building, run `npm run test:package` to check the installed CLI, web assets and API.

## License

[MIT](https://github.com/XXXHjf/agent-env-hub/blob/main/LICENSE)
