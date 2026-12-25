# AgentEnv Hub

**A lightweight local web console for managing your AI Agent skills, plugins, MCP servers, and local dev environment.**

English | [简体中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 22.19](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933.svg)](https://nodejs.org/)
[![Cross-Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)](#)

AgentEnv Hub scans your existing local agent directories. You can opt individual skills into Hub management and choose which installed agents can use them.

---

## Quick Start

Install Node.js 22.19 or later, download or clone this repository, and run these commands in its directory.

```sh
npm ci
npm run build
npm start
```

Run Hub on each computer you want to manage. The browser connects to `http://127.0.0.1:3847` by default. Database controls use registered Windows services, services managed by the active Homebrew installation on macOS, or systemd units via `systemctl` on Linux. Use the original manager for multiple matching instances, Docker, Postgres.app and manual installations. CLI detection uses the launching terminal’s PATH. Upgrade support depends on the installation method, manager and account permissions. Use official download links for manual upgrades.

For demo data run `npm start -- --demo`.

```text
-p, --port <port>   Port to bind on 127.0.0.1 (default: 3847)
--demo              Run with built-in demo dataset
--sync              Reconcile managed skill links & manifests once and exit
--no-open           Do not open the browser automatically
-v, --version       Print version
-h, --help          Show help
```

---

## Manage a local skill

Open a skill in the overview, select its agents, then choose **Migrate to Hub**. Hub backs up the original directory, moves it to `~/.agent-env-hub/skills/<name>/`, and creates directory links for the selected agents. Migrating from the native shared pool (`~/.agents/skills/`) also removes the original entry there. Other skills stay in place.

Reopen the skill and choose **Save scope** to change its agents. **Select all** saves a global policy. A full rescan adds links for newly detected supported agents. A selected list stays fixed. Codex receives an explicit link like other agents. For Antigravity, Hub also syncs an `include_only` entry for `~/.agent-env-hub/skills/` in `~/.gemini/config/skills.json` (preserving any user `entries`, `inherits`, and `exclude`) so Antigravity discovers managed skills on Windows without duplicating files. Clear all selections on a managed skill to keep only its Hub copy. Existing Codex disable rules are reported and left intact. If another skill occupies a destination, Hub preserves it and reports the conflict.

Repository subdirectory imports use Hub storage directly. GitHub installs through the Skills CLI retain the CLI’s layout until you explicitly migrate a skill. Built-in system skills and external link targets are outside the migration workflow.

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

---

## Development

```bash
npm ci
npm run dev
```

Available scripts:

- `npm run dev` — Run Hono API (`127.0.0.1:3847`) + Vite client (`127.0.0.1:3848`) with hot reload
- `npm run demo` — Start server in `--demo` mode
- `npm run build` — Build frontend & compile server to `dist/`
- `npm test` — Run unit and integration tests (`node --import tsx --test`)
- `npm run typecheck` — Typecheck both client and server

---

## License

[MIT](LICENSE)
