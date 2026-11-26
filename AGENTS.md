# Agent Env Hub 维护说明

## Skills 的目录与所有权

- Hub 管理的 Skill 本体在 `~/.agent-env-hub/skills/<name>/`。每个选中的 Agent 使用自己 Skills 目录中的显式链接。Windows 使用 junction，POSIX 使用目录 symlink。Codex 遵循相同规则。
- `~/.agents/skills/` 是外部工具的原生共享池。保留现有扫描、原生可见性和旧挂载操作。用户逐个点击“迁入管理”才移动已有目录。不要将此路径当作 Hub 管理目录，也不要为了限制托管 Skill 的范围写 Codex 黑名单。
- 范围保存在 `~/.agent-env-hub/skill-scopes.json`。每个目录名对应 `{"mode":"global"}` 或 `{"mode":"selected","agentIds":[...]}`。全局随完整扫描覆盖新检测到的工具。指定名单只覆盖记录的 ID。空名单表示仅存入 Hub。展示未托管 Skill 时仍可按当前挂载数量推断范围。
- 迁移和范围保存走 `POST /api/skills/:id/scope`。服务端根据扫描记录解析来源和目标，备份待移动的本体，检查同名冲突，再移动、更新链接并保存范围。失败时回滚本次改动。详情和诊断入口共用此流程。不要删除未由当前 Skill 占用的目录。
- 安装仓库子目录直接使用 Hub 存储并记录稀疏上游。GitHub Skills CLI 安装保留 CLI 的布局和更新方式。迁入 Hub 后，CLI 的全局更新命令由外部 CLI 决定其作用路径；不要假设它会更新 Hub 本体。
- 主要实现位于 `server/updaters/managedSkills.ts`、`server/scanners/skills/aggregator.ts`、`client/src/components/SkillScopeForm.tsx`。修改目录或范围语义时，同时更新中英文 README。
- 验证迁移使用独立临时 home，覆盖私有目录与旧共享池、部分与全局双向切换、新 Agent、同名冲突和回滚。不要用开发者的真实 Skills 目录做迁移测试。
