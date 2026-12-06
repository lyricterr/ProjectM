# 03 数据模型与 DDL

| 项 | 内容 |
| --- | --- |
| 上游依据 | `01-需求规格说明书.md` v1.0（需求基线）、`02-业务规则与模板.md`（模板 / 状态机 / 计算口径 / 提醒节奏） |
| 数据库 | SQLite 3（better-sqlite3），单文件 `data/ProjectM.db` |
| Schema 版本 | 1（`PRAGMA user_version = 1`） |
| 表数量 | 19 张（15 张业务表 + 3 张系统表 `app_meta`/`settings`/`backups` + 1 张关联表 `file_tags`） |
| 本文档范围 | 只描述数据：表、字段、约束、枚举、种子、迁移。不含 TypeScript 代码与实现逻辑 |

---

## 1. 概述

### 1.1 设计原则

1. **相对路径是唯一真相**：文件与目录只存相对「项目文件夹」的路径，绝对路径由 `项目根目录 + rel_dir + rel_path` 运行时拼接（02 §5.1）。项目根目录变更、整包迁移只改一个设置项，索引零改动。唯一例外是 `backups.path`（系统级绝对路径，不随项目迁移）。
2. **软删除优先**：项目、文件、待办、收款、里程碑用 `deleted_at` 标记；查询一律带 `deleted_at IS NULL`；唯一索引用 `WHERE deleted_at IS NULL` 的分部索引，保证「删除后同名可再建」，同时保留还原能力（02 §5.6）。
3. **金额用整数分**：`contract_amount`、`amount`、`received_amount` 全部 INTEGER，单位「分」；比例用整数万分比 `ratio_bp`（2500 = 25%）。库内不出现浮点金额，避免 0.1+0.2 类误差。
4. **枚举 code 化**：所有状态/类型列存英文 code（如 `in_progress`），中文名只在展示层映射。code 与 02 文档状态机表逐字一致。
5. **模板与实例分离**：`doc_templates` / `stage_templates` 是模板，`project_doc_nodes` / `project_stages` 是建项目时的快照实例。改模板不追溯已建项目（02 §1.4），实例行独立保存 `name` / `rel_path`，模板删除不会破坏历史结构。
6. **派生状态不落库**：逾期（收款/待办）、维保状态、项目进度、资料齐全度全部由查询实时计算（02 §2.3、§2.4、§3.1、§3.2），避免双写不一致。落库的只有用户显式选择的状态。
7. **单写者模型**：单人单机（01 §9 假设 A3），不引入版本号乐观锁；一致性靠事务 + CHECK 约束 + 外键。

### 1.2 命名规范

| 对象 | 规则 | 示例 |
| --- | --- | --- |
| 表 | 小写复数、下划线分词 | `project_doc_nodes`、`maintenance_logs` |
| 关联表 | 两表名按字母序，`_` 连接 | `file_tags` |
| 主键 | 统一 `id INTEGER PRIMARY KEY`（rowid 别名，不用 AUTOINCREMENT） | `id` |
| 外键 | `<被引表单数>_id`；自引用用语义名 | `project_id`、`node_id`、`parent_id` |
| 布尔 | INTEGER 0/1，列名不加前缀或用 `is_`/动词 | `archived`、`is_builtin`、`is_current`、`pinned` |
| 时间戳 | 后缀 `_at`，TEXT ISO 8601 带时区 | `created_at`、`done_at`、`toast_shown_at` |
| 纯日期 | 后缀 `_date`，TEXT `YYYY-MM-DD` | `planned_date`、`due_date` |
| 金额 | 无单位后缀，注释写明「分」 | `contract_amount`、`amount` |
| 索引 | `ix_` 普通 / `ux_` 唯一 | `ix_files_node`、`ux_projects_name` |
| 字段顺序 | id → 业务字段 → 状态字段 → `deleted_at` → `created_at` → `updated_at` | 见 §3 |

### 1.3 通用字段与时区

- `created_at` / `updated_at`：TEXT NOT NULL，格式 `2026-11-28T17:40:00+08:00`。由应用在 INSERT/UPDATE 时显式写入；DDL 的 `DEFAULT` 仅兜底（`strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'`，与 02 §9 固定 `Asia/Shanghai` 一致）。
- `updated_at` 用应用赋值而非触发器：级联更新与批量导入时触发器会产生大量无意义写放大（2 万文件批量入库）。
- `deleted_at`：TEXT NULL；NULL = 未删除，非 NULL = 删除时间。**`trash.deleted_at` 例外**，它是「进回收站时间」业务字段，非软删除标记（见 §4.16）。
- 布尔一律 `INTEGER NOT NULL DEFAULT 0/1` + `CHECK (col IN (0,1))`；不使用 TEXT 'true'。
- 「今天」= 本地 00:00–23:59:59（02 §9）；SQL 中用 `date('now','localtime')`，不用 `date('now')`（UTC 会差 8 小时导致待办/提醒错日）。

---

## 2. 实体关系

```
project_types ─1:N─ doc_templates            （删类型 → 模板 CASCADE）
project_types ─1:N─ stage_templates
project_types ─1:N─ projects                 （type_id SET NULL，应用事务内回落 generic）

projects ─1:N─ project_doc_nodes ─1:N─ project_doc_nodes（parent_id，分类子目录）
projects ─1:N─ files ─N:M─ tags（经 file_tags）
files    ─N:1─ project_doc_nodes             （node_id，删节点 → SET NULL）
projects ─1:N─ project_stages
projects ─1:N─ payments
projects ─1:N─ maintenances ─1:N─ maintenance_logs
projects ─1:N─ todos ─1:N─ todos             （parent_id，重复生成链）
projects ─1:N─ reminders                     （ref_type + ref_id 多态，无外键）
projects ─1:N─ operation_logs                （project_id SET NULL）
projects ─1:N─ trash

app_meta / settings / backups                独立系统表，无业务外键
```

| 关系 | 基数 | 说明与删除行为 |
| --- | --- | --- |
| 类型 → 目录模板 / 里程碑模板 | 1 : 0..N | 模板属于某一类型；删类型连带删模板（内置类型不可删，02 §1.1） |
| 类型 → 项目 | 1 : 0..N | 删用户自建类型时项目回落到 `generic`；`ON DELETE SET NULL` 只作兜底 |
| 项目 → 分类节点 | 1 : 0..N（树） | 节点快照自模板；`parent_id` 支持子目录；删父节点级联删子节点 |
| 项目 → 文件 | 1 : 0..N | 典型 50 项目 / 2 万文件；文件必须挂在项目下，`node_id` 可为空（未分类 / 未归档入库） |
| 文件 ↔ 标签 | N : M | `file_tags` 复合主键，无独立 id |
| 项目 → 里程碑 | 1 : 0..N | 进度分母 = 非 skipped 数；全部 skipped 时进度为 `--` |
| 项目 → 收款节点 | 1 : 0..N | 手工建立，各合同不一（01 D-09）；金额之和与合同金额仅提示不阻断 |
| 项目 → 维保周期 | 1 : 0..N | 一个项目可多次续保；`start_date` 最大者为「当前周期」（02 §2.4） |
| 维保周期 → 工单 | 1 : 0..N | 工单同时冗余 `project_id`，支持按项目直接统计次数，免连表 |
| 项目 → 待办 | 1 : 0..N | 重复待办完成后生成新实例，`parent_id` 指向上一实例形成链 |
| 项目 → 提醒 | 1 : 0..N | `ref_type` ∈ payment/maintenance/todo/stage/system；`system` 类为每日汇总，`project_id` 为空 |
| 项目 → 回收站 | 1 : 0..N | 文件类与记录类共用一张表，靠 `kind` 区分 |

---

## 3. 完整 DDL（`001_init.sql`）

### 3.1 连接初始化（每个连接必须执行）

```sql
PRAGMA journal_mode = WAL;      -- 持久化到库文件，只需成功执行一次
PRAGMA foreign_keys = ON;       -- 逐连接生效，务必在每次 open 后设置
PRAGMA synchronous = NORMAL;    -- WAL 下的推荐值
PRAGMA busy_timeout = 5000;
PRAGMA cache_size = -16000;     -- 约 16MB
```

### 3.2 建表与索引

```sql
-- 001_init.sql | schema_version = 1
-- TS 为时间戳缺省表达式：strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'

CREATE TABLE app_meta (
  key        TEXT PRIMARY KEY,                -- schema_version / install_id / first_init_at ...
  value      TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00')
);

CREATE TABLE settings (
  id         INTEGER PRIMARY KEY,
  key        TEXT NOT NULL UNIQUE,            -- project_root / backup_dir / archive_mode ...
  value_json TEXT NOT NULL,                   -- 统一 JSON 编码，字符串含引号，布尔 true/false
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00')
);

CREATE TABLE project_types (
  id          INTEGER PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  seq         INTEGER NOT NULL DEFAULT 0,
  description TEXT,
  is_builtin  INTEGER NOT NULL DEFAULT 0 CHECK (is_builtin IN (0,1)),
  deleted_at  TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00')
);

CREATE TABLE doc_templates (
  id         INTEGER PRIMARY KEY,
  type_id    INTEGER NOT NULL REFERENCES project_types(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  dir_name   TEXT NOT NULL,
  required   INTEGER NOT NULL DEFAULT 0 CHECK (required IN (0,1)),
  seq        INTEGER NOT NULL,
  note       TEXT,
  is_system  INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  UNIQUE (type_id, seq),
  UNIQUE (type_id, dir_name)
);
CREATE INDEX ix_doc_templates_type ON doc_templates(type_id, seq);

CREATE TABLE stage_templates (
  id                  INTEGER PRIMARY KEY,
  type_id             INTEGER NOT NULL REFERENCES project_types(id) ON DELETE CASCADE,
  name                TEXT NOT NULL,
  seq                 INTEGER NOT NULL,
  planned_offset_days INTEGER CHECK (planned_offset_days IS NULL OR planned_offset_days >= 0),
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  UNIQUE (type_id, seq),
  UNIQUE (type_id, name)
);

CREATE TABLE projects (
  id              INTEGER PRIMARY KEY,
  code            TEXT,                       -- 可空，如 XM-2026-001
  name            TEXT NOT NULL,
  rel_dir         TEXT NOT NULL,              -- 项目文件夹名，相对项目根目录
  type_id         INTEGER REFERENCES project_types(id) ON DELETE SET NULL,
  client_name     TEXT,
  client_contact  TEXT,
  owner           TEXT,
  contract_amount INTEGER NOT NULL DEFAULT 0 CHECK (contract_amount >= 0),
  start_date      TEXT,
  end_date        TEXT,
  risk_note       TEXT,
  last_opened_at  TEXT,
  status          TEXT NOT NULL DEFAULT 'not_started'
                  CHECK (status IN ('not_started','in_progress','paused','completed','terminated')),
  archived        INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1)),
  deleted_at      TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  CHECK (start_date IS NULL OR end_date IS NULL OR end_date >= start_date)
);
CREATE UNIQUE INDEX ux_projects_name    ON projects(name COLLATE NOCASE)    WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX ux_projects_rel_dir ON projects(rel_dir COLLATE NOCASE) WHERE deleted_at IS NULL;
CREATE INDEX ix_projects_list ON projects(archived, status, updated_at DESC);

CREATE TABLE project_doc_nodes (
  id          INTEGER PRIMARY KEY,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id   INTEGER REFERENCES project_doc_nodes(id) ON DELETE CASCADE,
  template_id INTEGER REFERENCES doc_templates(id) ON DELETE SET NULL,
  name        TEXT NOT NULL,
  dir_name    TEXT NOT NULL,
  rel_path    TEXT NOT NULL,                  -- 相对项目文件夹，正斜杠，无首尾斜杠
  required    INTEGER NOT NULL DEFAULT 0 CHECK (required IN (0,1)),
  seq         INTEGER NOT NULL DEFAULT 0,
  note        TEXT,
  is_system   INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0,1)),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  CHECK (rel_path <> '' AND rel_path NOT LIKE '/%' AND rel_path NOT LIKE '%\%')
);
CREATE UNIQUE INDEX ux_nodes_path     ON project_doc_nodes(project_id, rel_path COLLATE NOCASE);
CREATE INDEX ix_nodes_tree           ON project_doc_nodes(project_id, parent_id, seq);
CREATE INDEX ix_nodes_required       ON project_doc_nodes(project_id, required);

CREATE TABLE project_stages (
  id           INTEGER PRIMARY KEY,
  project_id   INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  template_id  INTEGER REFERENCES stage_templates(id) ON DELETE SET NULL,
  name         TEXT NOT NULL,
  seq          INTEGER NOT NULL DEFAULT 0,
  planned_date TEXT,
  actual_date  TEXT,
  note         TEXT,
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending','in_progress','done','skipped')),
  deleted_at   TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  CHECK (status <> 'done' OR actual_date IS NOT NULL)
);
CREATE INDEX ix_stages_order ON project_stages(project_id, seq);
CREATE INDEX ix_stages_status ON project_stages(project_id, status);

CREATE TABLE files (
  id            INTEGER PRIMARY KEY,
  project_id    INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  node_id       INTEGER REFERENCES project_doc_nodes(id) ON DELETE SET NULL,
  rel_path      TEXT NOT NULL,                -- 相对项目文件夹，含文件名
  rel_dir       TEXT NOT NULL DEFAULT '',     -- 相对项目文件夹的父目录，根下为空串
  base_name     TEXT NOT NULL,                -- 去扩展名、去版本后缀后的基名，用于版本分组
  name          TEXT NOT NULL,
  ext           TEXT NOT NULL DEFAULT '',     -- 小写、不含点，无扩展名为空串
  size          INTEGER NOT NULL DEFAULT 0 CHECK (size >= 0),
  mtime         TEXT,
  sha1          TEXT,
  note          TEXT,
  is_current    INTEGER NOT NULL DEFAULT 1 CHECK (is_current IN (0,1)),
  status        TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','missing','ignored')),
  missing_since TEXT,
  deleted_at    TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  CHECK (rel_path <> '' AND rel_path NOT LIKE '/%' AND rel_path NOT LIKE '%\%')
);
CREATE UNIQUE INDEX ux_files_path  ON files(project_id, rel_path COLLATE NOCASE) WHERE deleted_at IS NULL;
CREATE INDEX ix_files_node    ON files(project_id, node_id);
CREATE INDEX ix_files_group   ON files(project_id, rel_dir, base_name);
CREATE INDEX ix_files_sha1    ON files(sha1) WHERE sha1 IS NOT NULL;
CREATE INDEX ix_files_recent  ON files(project_id, mtime DESC);
CREATE INDEX ix_files_status  ON files(status);

CREATE TABLE tags (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  color      TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00')
);
CREATE UNIQUE INDEX ux_tags_name ON tags(name COLLATE NOCASE);

CREATE TABLE file_tags (
  file_id    INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  tag_id     INTEGER NOT NULL REFERENCES tags(id)  ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  PRIMARY KEY (file_id, tag_id)
);
CREATE INDEX ix_file_tags_tag ON file_tags(tag_id, file_id);

CREATE TABLE payments (
  id              INTEGER PRIMARY KEY,
  project_id      INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  seq             INTEGER NOT NULL DEFAULT 0,
  name            TEXT NOT NULL,
  kind            TEXT NOT NULL DEFAULT 'other'
                  CHECK (kind IN ('prepay','progress','online','acceptance','retention','other')),
  amount          INTEGER NOT NULL DEFAULT 0 CHECK (amount >= 0),
  received_amount INTEGER NOT NULL DEFAULT 0 CHECK (received_amount >= 0),
  ratio_bp        INTEGER NOT NULL DEFAULT 0 CHECK (ratio_bp BETWEEN 0 AND 10000),
  condition_desc  TEXT,
  planned_date    TEXT,
  actual_date     TEXT,
  note            TEXT,
  invoice_status  TEXT NOT NULL DEFAULT 'none'
                  CHECK (invoice_status IN ('none','partial','invoiced')),
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','partial','received','cancelled')),
  deleted_at      TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  CHECK (status <> 'received' OR received_amount >= amount),
  CHECK (status <> 'partial'  OR (received_amount > 0 AND received_amount < amount))
);
CREATE INDEX ix_payments_plan    ON payments(planned_date) WHERE deleted_at IS NULL;
CREATE INDEX ix_payments_project ON payments(project_id, seq);
CREATE INDEX ix_payments_status  ON payments(status, planned_date);

CREATE TABLE maintenances (
  id            INTEGER PRIMARY KEY,
  project_id    INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  start_date    TEXT NOT NULL,
  end_date      TEXT NOT NULL,
  scope         TEXT,
  auto_renew    INTEGER NOT NULL DEFAULT 0 CHECK (auto_renew IN (0,1)),
  note          TEXT,
  manual_status TEXT NOT NULL DEFAULT 'active'
                CHECK (manual_status IN ('active','renewed','ended')),
  deleted_at    TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  CHECK (end_date >= start_date)
);
CREATE INDEX ix_maintenances_project ON maintenances(project_id, start_date DESC);
CREATE INDEX ix_maintenances_end     ON maintenances(end_date) WHERE deleted_at IS NULL;

CREATE TABLE maintenance_logs (
  id             INTEGER PRIMARY KEY,
  maintenance_id INTEGER NOT NULL REFERENCES maintenances(id) ON DELETE CASCADE,
  project_id     INTEGER NOT NULL REFERENCES projects(id)      ON DELETE CASCADE,
  date           TEXT NOT NULL,
  summary        TEXT NOT NULL,
  handler        TEXT,
  hours          REAL CHECK (hours IS NULL OR hours >= 0),
  note           TEXT,
  deleted_at     TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00')
);
CREATE INDEX ix_maint_logs_project ON maintenance_logs(project_id, date DESC);
CREATE INDEX ix_maint_logs_period  ON maintenance_logs(maintenance_id, date DESC);

CREATE TABLE todos (
  id             INTEGER PRIMARY KEY,
  project_id     INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id      INTEGER REFERENCES todos(id) ON DELETE SET NULL,
  title          TEXT NOT NULL,
  detail         TEXT,
  due_date       TEXT,
  repeat_rule    TEXT NOT NULL DEFAULT 'none'
                 CHECK (repeat_rule IN ('none','daily','weekly','monthly','weekday')),
  repeat_until   TEXT,
  priority       TEXT NOT NULL DEFAULT 'P3' CHECK (priority IN ('P0','P1','P2','P3')),
  remind_enabled INTEGER NOT NULL DEFAULT 1 CHECK (remind_enabled IN (0,1)),
  pinned         INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0,1)),
  status         TEXT NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','in_progress','done','cancelled')),
  done_at        TEXT,
  deleted_at     TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  CHECK (status <> 'done' OR done_at IS NOT NULL)
);
CREATE INDEX ix_todos_due     ON todos(status, due_date);
CREATE INDEX ix_todos_project ON todos(project_id, status, due_date);
CREATE INDEX ix_todos_parent  ON todos(parent_id);
CREATE INDEX ix_todos_pinned  ON todos(pinned, due_date) WHERE pinned = 1 AND deleted_at IS NULL;

CREATE TABLE reminders (
  id             INTEGER PRIMARY KEY,
  dedupe_key     TEXT NOT NULL UNIQUE,
  ref_type       TEXT NOT NULL CHECK (ref_type IN ('payment','maintenance','todo','stage','system')),
  ref_id         INTEGER,
  project_id     INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  title          TEXT NOT NULL,
  body           TEXT,
  level          TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info','warn','urgent')),
  status         TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread','read','dismissed')),
  scheduled_for  TEXT NOT NULL,
  read_at        TEXT,
  toast_shown_at TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00')
);
CREATE INDEX ix_reminders_inbox  ON reminders(status, scheduled_for DESC);
CREATE INDEX ix_reminders_ref    ON reminders(ref_type, ref_id);
CREATE INDEX ix_reminders_project ON reminders(project_id, status);

CREATE TABLE operation_logs (
  id          INTEGER PRIMARY KEY,
  ts          TEXT NOT NULL,
  action      TEXT NOT NULL,                  -- 如 file.archive / payment.update
  entity_type TEXT NOT NULL,                  -- project/file/payment/todo/stage/template/settings/system
  entity_id   INTEGER,
  project_id  INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  summary     TEXT NOT NULL,
  detail_json TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00')
);
CREATE INDEX ix_logs_ts      ON operation_logs(ts DESC);
CREATE INDEX ix_logs_project ON operation_logs(project_id, ts DESC);
CREATE INDEX ix_logs_entity  ON operation_logs(entity_type, entity_id);
CREATE INDEX ix_logs_action  ON operation_logs(action, ts DESC);

CREATE TABLE trash (
  id                INTEGER PRIMARY KEY,
  uuid              TEXT NOT NULL UNIQUE,
  kind              TEXT NOT NULL CHECK (kind IN ('file','record')),
  project_id        INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  original_rel_path TEXT,                     -- 相对项目文件夹
  trash_rel_path    TEXT,                     -- 相对项目根目录：.projectm-trash/<uuid>/<原名>
  name              TEXT NOT NULL,
  size              INTEGER NOT NULL DEFAULT 0 CHECK (size >= 0),
  deleted_at        TEXT NOT NULL,            -- 业务时间：进回收站时间，非软删除标记
  restored_at       TEXT,
  payload_json      TEXT,                     -- kind=record 时的整行快照
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00')
);
CREATE INDEX ix_trash_deleted ON trash(deleted_at DESC, kind);

CREATE TABLE backups (
  id         INTEGER PRIMARY KEY,
  path       TEXT NOT NULL UNIQUE,
  size       INTEGER NOT NULL DEFAULT 0 CHECK (size >= 0),
  status     TEXT NOT NULL DEFAULT 'success' CHECK (status IN ('success','failed')),
  note       TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00')
);
CREATE INDEX ix_backups_created ON backups(created_at DESC);

PRAGMA user_version = 1;
```

---

## 4. 字段字典

> 类型写法：`INTEGER`（整型/布尔/金额分）、`TEXT`（字符串/日期/时间戳/JSON）、`REAL`（仅 `hours`）。`created_at / updated_at` 合并为一行，含义见 §1.3。

### 4.1 `app_meta`（系统元数据，key/value）

| 字段 | 类型 | 非空 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| key | TEXT | 是 | — | 主键。取值：`schema_version`（与 user_version 同步）、`install_id`（安装 uuid）、`first_init_at`、`last_startup_at`、`last_backup_at`、`last_reminder_tick_at` |
| value | TEXT | 是 | — | 值一律字符串；时间用 ISO 8601 带时区 |
| created_at / updated_at | TEXT | 是 | TS | 见 §1.3 |

### 4.2 `settings`（用户设置）

| 字段 | 类型 | 非空 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 是 | 自增 | 主键 |
| key | TEXT | 是 | — | 唯一键。`project_root`、`backup_dir`、`backup_keep`、`remind_enabled`、`dnd_start`、`dnd_end`、`toast_enabled`、`archive_mode`、`conflict_policy`、`delete_mode`、`scan_on_open`、`operation_log_keep_days`、`theme`、`list_density` |
| value_json | TEXT | 是 | — | JSON 编码，保持类型：`"D:\\Projects"`、`14`、`true`、`["22:00","08:00"]` |
| created_at / updated_at | TEXT | 是 | TS | 见 §1.3 |

`archive_mode` ∈ move/copy（默认 move）；`conflict_policy` ∈ overwrite/keep_both/skip（默认 keep_both）；`delete_mode` ∈ app_trash/win_recycle（默认 app_trash）；`backup_keep` ∈ 7/14/30/0（0=不限）。

### 4.3 `project_types`（项目类型）

| 字段 | 类型 | 非空 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 是 | 自增 | 主键；内置类型固定 1–5，用户类型从 6 起且不复用 |
| code | TEXT | 是 | — | 唯一。内置 `integration`/`development`/`maintenance`/`supply`/`generic`；用户自建为 `user_<n>` |
| name | TEXT | 是 | — | 中文名，如「集成实施项目」 |
| seq | INTEGER | 是 | 0 | 展示排序 |
| description | TEXT | 否 | NULL | 适用说明（02 §1.1「适用」列） |
| is_builtin | INTEGER | 是 | 0 | 1=内置，不可删除只可复制（02 §1.1） |
| deleted_at | TEXT | 否 | NULL | 软删除；仅用户自建类型可删，内置类型禁止写此列 |
| created_at / updated_at | TEXT | 是 | TS | 见 §1.3 |

### 4.4 `doc_templates`（目录模板）

| 字段 | 类型 | 非空 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 是 | 自增 | 主键 |
| type_id | INTEGER | 是 | — | → `project_types.id`，`ON DELETE CASCADE` |
| name | TEXT | 是 | — | 显示名，等同目录名（02 §1.2 定义 `dir` 默认同 `name`） |
| dir_name | TEXT | 是 | — | 物理目录名，如 `02-合同商务`；单段 ≤100 字符 |
| required | INTEGER | 是 | 0 | 1=必备，参与资料齐全度（02 §3.2） |
| seq | INTEGER | 是 | — | 顺序，同类型内唯一；新增取 `max(seq)+1`，拖拽后整体重排 |
| note | TEXT | 否 | NULL | 目录内应放什么（02 §1.2「说明」列） |
| is_system | INTEGER | 是 | 0 | 1=系统强制追加的「临时文件」「其他」，不可删除（02 §1.2） |
| created_at / updated_at | TEXT | 是 | TS | 见 §1.3 |

### 4.5 `stage_templates`（里程碑模板）

| 字段 | 类型 | 非空 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 是 | 自增 | 主键 |
| type_id | INTEGER | 是 | — | → `project_types.id`，`ON DELETE CASCADE` |
| name | TEXT | 是 | — | 里程碑名，如「合同签订」；同类型内唯一 |
| seq | INTEGER | 是 | — | 顺序，同类型内唯一 |
| planned_offset_days | INTEGER | 否 | NULL | 相对项目开始日的计划偏移天数；NULL = 新建时计划日期留空由用户填（02 §1.3）。种子全部为 NULL（02 未给定偏移） |
| created_at / updated_at | TEXT | 是 | TS | 见 §1.3 |

### 4.6 `projects`（项目主表）

| 字段 | 类型 | 非空 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 是 | 自增 | 主键 |
| code | TEXT | 否 | NULL | 项目编号，如 `XM-2026-001`；不唯一（P2 才自动建议） |
| name | TEXT | 是 | — | 项目名称。未删除记录内唯一（NOCASE，Windows 语义） |
| rel_dir | TEXT | 是 | — | 项目文件夹名，相对项目根目录；默认可等于 name，重命名项目不改此列（02 §5.1）。未删除记录内唯一 |
| type_id | INTEGER | 否 | NULL | → `project_types.id`，`ON DELETE SET NULL`；NULL 视同 `generic` |
| client_name | TEXT | 否 | NULL | 甲方名称 |
| client_contact | TEXT | 否 | NULL | 甲方联系人/电话，单字段自由文本（可含换行） |
| owner | TEXT | 否 | NULL | 负责人（可选，01 F1-01） |
| contract_amount | INTEGER | 是 | 0 | 合同金额，单位**分**，≥0 |
| start_date | TEXT | 否 | NULL | 开始日期 `YYYY-MM-DD` |
| end_date | TEXT | 否 | NULL | 结束日期 `YYYY-MM-DD`，≥ start_date |
| risk_note | TEXT | 否 | NULL | 风险备注 |
| last_opened_at | TEXT | 否 | NULL | 最近打开项目详情的时间，用于「最近访问」排序 |
| status | TEXT | 是 | not_started | `not_started`/`in_progress`/`paused`/`completed`/`terminated`（02 §2.1） |
| archived | INTEGER | 是 | 0 | 1=已归档，默认列表隐藏；与 status 独立（02 §2.1） |
| deleted_at | TEXT | 否 | NULL | 软删除。项目删除不动物理文件夹（02 §5.6） |
| created_at / updated_at | TEXT | 是 | TS | 见 §1.3 |

### 4.7 `project_doc_nodes`（项目分类节点实例）

| 字段 | 类型 | 非空 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 是 | 自增 | 主键 |
| project_id | INTEGER | 是 | — | → `projects.id`，`ON DELETE CASCADE` |
| parent_id | INTEGER | 否 | NULL | 自引用，支持子目录；NULL = 项目根下的一级分类 |
| template_id | INTEGER | 否 | NULL | 来源模板，`ON DELETE SET NULL`；手工新增的节点为 NULL |
| name | TEXT | 是 | — | 显示名，如 `02-合同商务` |
| dir_name | TEXT | 是 | — | 物理目录名；默认等于 name |
| rel_path | TEXT | 是 | — | 相对项目文件夹的目录路径，正斜杠、无首尾斜杠；项目内唯一（NOCASE） |
| required | INTEGER | 是 | 0 | 1=必备；复制自模板，可后期手工改（02 F2-13） |
| seq | INTEGER | 是 | 0 | 同级排序 |
| note | TEXT | 否 | NULL | 提示语 |
| is_system | INTEGER | 是 | 0 | 1=「临时文件」「其他」节点，不可删除（02 §1.2） |
| created_at / updated_at | TEXT | 是 | TS | 见 §1.3 |

### 4.8 `project_stages`（里程碑实例）

| 字段 | 类型 | 非空 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 是 | 自增 | 主键 |
| project_id | INTEGER | 是 | — | → `projects.id`，`ON DELETE CASCADE` |
| template_id | INTEGER | 否 | NULL | 来源模板，`ON DELETE SET NULL` |
| name | TEXT | 是 | — | 里程碑名，建项目时从模板复制，之后可改 |
| seq | INTEGER | 是 | 0 | 顺序；「当前里程碑」= seq 最小的非 done/非 skipped（02 §3.1） |
| planned_date | TEXT | 否 | NULL | 计划日期 `YYYY-MM-DD`；模板偏移为空时留空待填 |
| actual_date | TEXT | 否 | NULL | 实际完成日期；切到 `done` 自动写今天，撤销时保留（02 §2.2） |
| note | TEXT | 否 | NULL | 备注 |
| status | TEXT | 是 | pending | `pending`/`in_progress`/`done`/`skipped`（02 §2.2） |
| deleted_at | TEXT | 否 | NULL | 软删除（02 §5.6 里程碑类记录可删可还原） |
| created_at / updated_at | TEXT | 是 | TS | 见 §1.3 |

### 4.9 `files`（文件索引）

| 字段 | 类型 | 非空 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 是 | 自增 | 主键 |
| project_id | INTEGER | 是 | — | → `projects.id`，`ON DELETE CASCADE` |
| node_id | INTEGER | 否 | NULL | → `project_doc_nodes.id`，`SET NULL`；NULL = 未归类 |
| rel_path | TEXT | 是 | — | 相对项目文件夹的完整路径（含文件名），正斜杠；项目内唯一（NOCASE，仅未删除记录） |
| rel_dir | TEXT | 是 | '' | `rel_path` 的父目录部分；根目录下为空串。版本分组键之一（02 §5.4） |
| base_name | TEXT | 是 | — | 去扩展名并剥离 `_v2`、`_v2_20260101`、`(1)` 等后缀后的基名；版本分组键之一 |
| name | TEXT | 是 | — | 实际文件名（含扩展名） |
| ext | TEXT | 是 | '' | 小写、不含点的扩展名；无扩展名为空串，用于类型图标与筛选 |
| size | INTEGER | 是 | 0 | 字节数，≥0 |
| mtime | TEXT | 否 | NULL | 文件修改时间，ISO 8601 带时区；变化视为「已更新」，静默刷新（02 §5.5） |
| sha1 | TEXT | 否 | NULL | 40 位十六进制小写；>200MB 不算（02 §5.3），跨项目查重（02 F2-16） |
| note | TEXT | 否 | NULL | 文件备注，参与全局搜索 |
| is_current | INTEGER | 是 | 1 | 1=当前版本；同组内仅一条为 1，「设为当前」只改标记（02 §5.4） |
| status | TEXT | 是 | ok | `ok`/`missing`/`ignored`；missing 表示磁盘缺失（02 §5.5） |
| missing_since | TEXT | 否 | NULL | 首次检测到缺失的时间；恢复存在时清空 |
| deleted_at | TEXT | 否 | NULL | 软删除；删除时同步写 `trash`（kind=file）与物理移动 |
| created_at / updated_at | TEXT | 是 | TS | 见 §1.3 |

### 4.10 `tags` / `file_tags`（标签多对多）

| 字段 | 类型 | 非空 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 是 | 自增 | `tags` 主键 |
| name | TEXT | 是 | — | 标签名，全局唯一（NOCASE）；中文/空格允许 |
| color | TEXT | 否 | NULL | 形如 `#4F8EF7`，仅展示 |
| created_at / updated_at | TEXT | 是 | TS | 见 §1.3 |
| file_id | INTEGER | 是 | — | `file_tags` 复合主键之一，→ `files.id` CASCADE |
| tag_id | INTEGER | 是 | — | `file_tags` 复合主键之一，→ `tags.id` CASCADE |
| created_at | TEXT | 是 | TS | `file_tags` 打标签时间；关联表只增删不改，故无 updated_at |

### 4.11 `payments`（收款节点）

| 字段 | 类型 | 非空 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 是 | 自增 | 主键 |
| project_id | INTEGER | 是 | — | → `projects.id`，`ON DELETE CASCADE` |
| seq | INTEGER | 是 | 0 | 同项目内展示顺序（预付款在前） |
| name | TEXT | 是 | — | 节点名，如「预付款 30%」 |
| kind | TEXT | 是 | other | `prepay`/`progress`/`online`/`acceptance`/`retention`/`other`（02 §2.3 对应 01 F4-01） |
| amount | INTEGER | 是 | 0 | 应收金额，**分**，≥0 |
| received_amount | INTEGER | 是 | 0 | 已回款金额，**分**，≥0；允许大于 amount（多收） |
| ratio_bp | INTEGER | 是 | 0 | 占合同比例，**万分比**（2500 = 25%），0–10000；替代浮点 `ratio` |
| condition_desc | TEXT | 否 | NULL | 付款条件说明，如「验收报告签署后 15 日内」 |
| planned_date | TEXT | 否 | NULL | 计划回款日期 `YYYY-MM-DD`；逾期与提醒的比较基准 |
| actual_date | TEXT | 否 | NULL | 实际回款日期；全款到账时填 |
| note | TEXT | 否 | NULL | 备注 |
| invoice_status | TEXT | 是 | none | `none`（未开票）/`partial`（部分开票）/`invoiced`（已开票）；02 未给 code，本文档补充 |
| status | TEXT | 是 | pending | `pending`/`partial`/`received`/`cancelled`；**逾期不落库**（02 §2.3） |
| deleted_at | TEXT | 否 | NULL | 软删除 |
| created_at / updated_at | TEXT | 是 | TS | 见 §1.3 |

### 4.12 `maintenances`（维保周期）

| 字段 | 类型 | 非空 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 是 | 自增 | 主键 |
| project_id | INTEGER | 是 | — | → `projects.id`，`ON DELETE CASCADE` |
| start_date | TEXT | 是 | — | 维保开始 `YYYY-MM-DD`；同项目按此倒序取第一条为当前周期 |
| end_date | TEXT | 是 | — | 维保结束 `YYYY-MM-DD`，≥ start_date；到期提醒基准 |
| scope | TEXT | 否 | NULL | 维保范围说明（01 D-10：不记录响应时限） |
| auto_renew | INTEGER | 是 | 0 | 1=自动续保；仅标记，续保仍需新增周期记录 |
| note | TEXT | 否 | NULL | 备注 |
| manual_status | TEXT | 是 | active | `active`（按 end_date 派生状态）/`renewed`（已续保）/`ended`（手动结束）；02 §2.4 的「已结束」由此列 + end_date 共同判定 |
| deleted_at | TEXT | 否 | NULL | 软删除 |
| created_at / updated_at | TEXT | 是 | TS | 见 §1.3 |

### 4.13 `maintenance_logs`（维保工单/记录）

| 字段 | 类型 | 非空 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 是 | 自增 | 主键 |
| maintenance_id | INTEGER | 是 | — | → `maintenances.id` CASCADE |
| project_id | INTEGER | 是 | — | → `projects.id` CASCADE；冗余列，用于按项目直接统计次数 |
| date | TEXT | 是 | — | 发生日期 `YYYY-MM-DD` |
| summary | TEXT | 是 | — | 内容摘要 |
| handler | TEXT | 否 | NULL | 处理人 |
| hours | REAL | 否 | NULL | 耗时（小时），可 0.5；非金额，允许浮点 |
| note | TEXT | 否 | NULL | 备注 |
| deleted_at | TEXT | 否 | NULL | 软删除 |
| created_at / updated_at | TEXT | 是 | TS | 见 §1.3 |

### 4.14 `todos`（待办）

| 字段 | 类型 | 非空 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 是 | 自增 | 主键 |
| project_id | INTEGER | 是 | — | → `projects.id` CASCADE；待办必须挂项目（01 F6-01） |
| parent_id | INTEGER | 否 | NULL | → `todos.id` SET NULL；重复待办链的上一实例 |
| title | TEXT | 是 | — | 标题 |
| detail | TEXT | 否 | NULL | 说明 |
| due_date | TEXT | 否 | NULL | 截止日期；NULL 表示无期限（排序时排最后） |
| repeat_rule | TEXT | 是 | none | `none`/`daily`/`weekly`/`monthly`/`weekday`（01 F6-06） |
| repeat_until | TEXT | 否 | NULL | 重复截止日期；超过则不再生成下一实例 |
| priority | TEXT | 是 | P3 | `P0`/`P1`/`P2`/`P3`，四象限（01 F6-02） |
| remind_enabled | INTEGER | 是 | 1 | 1=到期当天提醒 |
| pinned | INTEGER | 是 | 0 | 1=手动置顶，强制进入今日待办（02 §3.4） |
| status | TEXT | 是 | pending | `pending`/`in_progress`/`done`/`cancelled` |
| done_at | TEXT | 否 | NULL | 完成时间；status=done 时必填；撤销后保留用于统计 |
| deleted_at | TEXT | 否 | NULL | 软删除 |
| created_at / updated_at | TEXT | 是 | TS | 见 §1.3 |

### 4.15 `reminders`（提醒）

| 字段 | 类型 | 非空 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 是 | 自增 | 主键 |
| dedupe_key | TEXT | 是 | — | 全局唯一。格式严格照 02 §4.1：`payment:{id}:{offset}:{date}`、`payment:{id}:overdue:{date}`、`maintenance:{id}:{offset}:{date}`、`maintenance:{id}:expired:{date}`、`todo:{id}:due:{date}`、`todo:daily_overdue:{date}`、`daily_brief:{date}`、`stage:{id}:{offset}:{date}` |
| ref_type | TEXT | 是 | — | `payment`/`maintenance`/`todo`/`stage`/`system`；无外键，多态引用 |
| ref_id | INTEGER | 否 | NULL | 对应业务表 id；`system` 汇总类为 NULL |
| project_id | INTEGER | 否 | NULL | → `projects.id` CASCADE；每日简报为 NULL |
| title | TEXT | 是 | — | 通知标题 |
| body | TEXT | 否 | NULL | 通知正文 |
| level | TEXT | 是 | info | `info`/`warn`/`urgent`，决定红点与配色；02 未给 code，本文档补充 |
| status | TEXT | 是 | unread | `unread`/`read`/`dismissed`（02 §4.1） |
| scheduled_for | TEXT | 是 | — | 计划提醒时间（当天 09:00 或补发时刻），ISO 8601 |
| read_at | TEXT | 否 | NULL | 标记已读时间 |
| toast_shown_at | TEXT | 否 | NULL | Toast 已弹时间；同日已弹则不再弹（02 §4.2） |
| created_at / updated_at | TEXT | 是 | TS | 见 §1.3 |

### 4.16 `operation_logs`（操作日志）

| 字段 | 类型 | 非空 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 是 | 自增 | 主键 |
| ts | TEXT | 是 | — | 业务事件时间（与 created_at 相同值，便于按时间排序/导出） |
| action | TEXT | 是 | — | 点分层级：`project.create`/`project.update`/`project.archive`/`project.delete`/`project.restore`、`file.archive`/`file.move`/`file.rename`/`file.delete`/`file.restore`/`file.relocate`、`template.create|update|delete`、`payment.*`/`maintenance.*`/`todo.*`/`stage.*`、`settings.root_change`/`settings.backup_dir_change`、`system.backup`/`system.restore`/`system.import`/`system.export`（02 §7） |
| entity_type | TEXT | 是 | — | `project`/`file`/`payment`/`todo`/`stage`/`maintenance`/`template`/`settings`/`system` |
| entity_id | INTEGER | 否 | NULL | 对象 id；设置/系统类为 NULL |
| project_id | INTEGER | 否 | NULL | → `projects.id` SET NULL，便于按项目筛选日志 |
| summary | TEXT | 是 | — | 人话摘要，如「归档 合同.pdf → 02-合同商务」 |
| detail_json | TEXT | 否 | NULL | 变更前后快照 JSON |
| created_at | TEXT | 是 | TS | 写库时间。**日志只增不改，故无 updated_at**（明确例外） |

### 4.17 `trash`（回收站）

| 字段 | 类型 | 非空 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 是 | 自增 | 主键 |
| uuid | TEXT | 是 | — | 唯一，物理回收站目录名 `.projectm-trash/<uuid>/` |
| kind | TEXT | 是 | — | `file`（磁盘文件）/`record`（数据库记录） |
| project_id | INTEGER | 否 | NULL | → `projects.id` CASCADE；记录类可能为 NULL |
| original_rel_path | TEXT | 否 | NULL | 文件类：相对项目文件夹的原路径；记录类为 NULL |
| trash_rel_path | TEXT | 否 | NULL | 文件类：相对项目根目录的回收站路径；记录类为 NULL |
| name | TEXT | 是 | — | 文件原名或记录标题，用于回收站列表展示 |
| size | INTEGER | 是 | 0 | 字节数；记录类为 0 |
| deleted_at | TEXT | 是 | — | **业务时间**：进回收站时间。注意不是软删除标记，本表不做软删除 |
| restored_at | TEXT | 否 | NULL | 还原时间；非 NULL 表示已还原，列表默认隐藏 |
| payload_json | TEXT | 否 | NULL | 记录类：被删行的完整 JSON 快照（还原时重建）；文件类为 NULL |
| created_at / updated_at | TEXT | 是 | TS | 见 §1.3 |

### 4.18 `backups`（备份记录）

| 字段 | 类型 | 非空 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| id | INTEGER | 是 | 自增 | 主键 |
| path | TEXT | 是 | — | 备份文件绝对路径，唯一；命名 `projectm-YYYYMMDD-HHmmss.db`（02 §6.1） |
| size | INTEGER | 是 | 0 | 字节数 |
| status | TEXT | 是 | success | `success`/`failed`；`PRAGMA integrity_check` 失败记 failed 并保留上一份 |
| note | TEXT | 否 | NULL | 失败原因或「启动自动备份」「还原前自动备份」等来源标记 |
| created_at / updated_at | TEXT | 是 | TS | 见 §1.3 |

---

## 5. 枚举字典（集中对照）

| 枚举组（列） | 取值 = 中文 | 依据 |
| --- | --- | --- |
| `project_types.code` | integration=集成实施项目 / development=软件开发项目 / maintenance=维保服务项目 / supply=纯供货项目 / generic=通用项目 | 02 §1.1 |
| `projects.status` | not_started=未开始 / in_progress=进行中 / paused=暂停 / completed=已完成 / terminated=已终止 | 02 §2.1 |
| `projects.archived` | 0=未归档 / 1=已归档（独立于 status） | 02 §2.1 |
| `project_stages.status` | pending=未开始 / in_progress=进行中 / done=已完成 / skipped=已跳过 | 02 §2.2 |
| `payments.kind` | prepay=预付款 / progress=进度款 / online=上线款 / acceptance=验收款 / retention=质保金 / other=其他 | 01 F4-01 |
| `payments.status` | pending=待回款 / partial=部分回款 / received=已回款 / cancelled=已取消；已逾期=派生 | 02 §2.3 |
| `payments.invoice_status` | none=未开票 / partial=部分开票 / invoiced=已开票 | 本文档补充（01 仅要求「开票状态」） |
| `maintenances.manual_status` | active=按日期派生 / renewed=已续保 / ended=手动结束 | 02 §2.4 |
| 维保派生状态（不落库） | 有效（剩余>30）/ 即将到期（1–30）/ 已到期（≤0 且 manual_status=active）/ 已结束（renewed 或 ended） | 02 §2.4 |
| `todos.priority` | P0=紧急且重要 / P1=重要不紧急 / P2=紧急不重要 / P3=一般 | 01 F6-02 |
| `todos.status` | pending=待办 / in_progress=进行中 / done=已完成 / cancelled=已取消 | 02 §2.5 |
| `todos.repeat_rule` | none=不重复 / daily=每天 / weekly=每周 / monthly=每月 / weekday=每个工作日 | 01 F6-06 |
| `files.status` | ok=正常 / missing=缺失（索引有磁盘无）/ ignored=已忽略 | 02 §5.5 |
| `reminders.ref_type` | payment=收款 / maintenance=维保 / todo=待办 / stage=里程碑 / system=系统汇总 | 02 §4.1 |
| `reminders.level` | info=普通 / warn=重要 / urgent=紧急 | 本文档补充（02 未给 code） |
| `reminders.status` | unread=未读 / read=已读 / dismissed=已忽略 | 02 §4.1 |
| `trash.kind` | file=文件 / record=数据库记录 | 02 §5.6 |
| `backups.status` | success=成功 / failed=失败 | 本文档补充（02 §6.1 完整性校验） |
| 布尔列 | 0=否 / 1=是（`is_builtin`、`is_system`、`required`、`is_current`、`archived`、`pinned`、`auto_renew`、`remind_enabled`） | 全局约定 |

---

## 6. 种子数据（与 02 §1.2、§1.3 逐条一致）

> 内置类型 id 固定 1–5（不删除，不会与自增复用）；用户自建类型 id ≥ 6。种子由 `001_init.sql` 在同一事务内执行。
> 目录模板 `name = dir_name`（02 §1.2：`dir` 默认同 `name`）；每套模板末尾的「临时文件」「其他」由系统强制追加，`is_system = 1`、`required = 0`。`development`/`maintenance`/`supply` 在 02 表格中只列到「临时文件」，「其他」按规则顺延序号追加。

### 6.1 项目类型（5 条）

```sql
INSERT INTO project_types (id, code, name, seq, description, is_builtin) VALUES
 (1,'integration','集成实施项目',1,'软硬件集成、系统对接、现场实施',1),
 (2,'development','软件开发项目',2,'定制开发、二次开发',1),
 (3,'maintenance','维保服务项目',3,'纯维保、运维服务',1),
 (4,'supply','纯供货项目',4,'只供货、不实施',1),
 (5,'generic','通用项目',5,'兜底，结构最简',1);
```

### 6.2 目录模板（44 条）

```sql
-- integration：9 个业务目录 + 08-临时文件 + 09-其他
INSERT INTO doc_templates (type_id, name, dir_name, required, seq, note, is_system) VALUES
 (1,'00-立项与需求','00-立项与需求',1,1,'立项材料、需求说明、调研记录',0),
 (1,'01-招标采购','01-招标采购',1,2,'招标文件、投标文件、中标通知书、报价单',0),
 (1,'02-合同商务','02-合同商务',1,3,'合同、补充协议、发票、付款凭证',0),
 (1,'03-接口与对接','03-接口与对接',1,4,'接口文档、对接情况说明、联调记录',0),
 (1,'04-设计与方案','04-设计与方案',1,5,'技术方案、拓扑图、部署设计',0),
 (1,'05-开发与实施','05-开发与实施',1,6,'实施计划、部署记录、配置清单',0),
 (1,'06-验收与交付','06-验收与交付',1,7,'验收报告、移交清单、培训记录',0),
 (1,'07-运维与服务器','07-运维与服务器',1,8,'服务器信息、运维手册、账号说明（加密自身保管）',0),
 (1,'08-临时文件','08-临时文件',0,9,'临时表格、PPT、草稿',1),
 (1,'09-其他','09-其他',0,10,'兜底',1);

-- development：10 个业务目录 + 10-临时文件 + 11-其他
INSERT INTO doc_templates (type_id, name, dir_name, required, seq, note, is_system) VALUES
 (2,'00-立项与需求','00-立项与需求',1,1,'立项、需求收集',0),
 (2,'01-招标采购','01-招标采购',0,2,'有招标流程时使用',0),
 (2,'02-合同商务','02-合同商务',1,3,'合同、补充协议、发票',0),
 (2,'03-需求规格','03-需求规格',1,4,'需求规格说明书、原型、确认单',0),
 (2,'04-设计文档','04-设计文档',1,5,'概要/详细设计、数据库设计、接口设计',0),
 (2,'05-开发与实现','05-开发与实现',1,6,'代码说明、构建产物说明、版本记录',0),
 (2,'06-测试与缺陷','06-测试与缺陷',1,7,'测试用例、测试报告、缺陷清单',0),
 (2,'07-上线与试运行','07-上线与试运行',1,8,'上线方案、试运行记录、回滚方案',0),
 (2,'08-验收与交付','08-验收与交付',1,9,'验收报告、交付清单、培训记录',0),
 (2,'09-运维与服务器','09-运维与服务器',0,10,'部署信息、运维手册',0),
 (2,'10-临时文件','10-临时文件',0,11,'临时文件',1),
 (2,'11-其他','11-其他',0,12,'兜底',1);

-- maintenance：5 个业务目录 + 06-临时文件 + 07-其他
INSERT INTO doc_templates (type_id, name, dir_name, required, seq, note, is_system) VALUES
 (3,'00-合同与协议','00-合同与协议',1,1,'维保合同、服务级别约定、续保协议',0),
 (3,'01-维保方案','01-维保方案',1,2,'服务方案、联系人清单、系统清单',0),
 (3,'02-巡检记录','02-巡检记录',1,3,'定期巡检表、巡检报告',0),
 (3,'03-故障工单','03-故障工单',1,4,'故障记录、处理过程、回访',0),
 (3,'04-维保报告','04-维保报告',1,5,'月度/季度/年度服务报告',0),
 (3,'05-续保材料','05-续保材料',0,6,'续保报价、审批材料',0),
 (3,'06-临时文件','06-临时文件',0,7,'临时文件',1),
 (3,'07-其他','07-其他',0,8,'兜底',1);

-- supply：6 个业务目录 + 06-临时文件 + 07-其他
INSERT INTO doc_templates (type_id, name, dir_name, required, seq, note, is_system) VALUES
 (4,'00-立项与需求','00-立项与需求',0,1,'需求与选型',0),
 (4,'01-招标采购','01-招标采购',1,2,'招标、投标、中标通知',0),
 (4,'02-合同商务','02-合同商务',1,3,'合同、发票',0),
 (4,'03-供货清单与报价','03-供货清单与报价',1,4,'清单、报价、品牌型号',0),
 (4,'04-发货与签收','04-发货与签收',1,5,'发货单、物流、签收单',0),
 (4,'05-验收与质保','05-验收与质保',1,6,'到货验收、质保卡',0),
 (4,'06-临时文件','06-临时文件',0,7,'临时文件',1),
 (4,'07-其他','07-其他',0,8,'兜底',1);

-- generic：4 个业务目录 + 04-临时文件 + 05-其他
INSERT INTO doc_templates (type_id, name, dir_name, required, seq, note, is_system) VALUES
 (5,'00-项目资料','00-项目资料',1,1,NULL,0),
 (5,'01-合同商务','01-合同商务',1,2,NULL,0),
 (5,'02-过程文档','02-过程文档',0,3,NULL,0),
 (5,'03-验收交付','03-验收交付',1,4,NULL,0),
 (5,'04-临时文件','04-临时文件',0,5,'临时文件',1),
 (5,'05-其他','05-其他',0,6,'兜底',1);
```

### 6.3 里程碑模板（37 条）

```sql
-- 02 §1.3 未给定 planned_offset_days，全部置 NULL：新建项目时计划日期留空，由用户填写
INSERT INTO stage_templates (type_id, name, seq, planned_offset_days) VALUES
 (1,'项目启动',1,NULL),(1,'招标/投标',2,NULL),(1,'中标通知',3,NULL),
 (1,'合同签订',4,NULL),(1,'需求调研确认',5,NULL),(1,'接口联调完成',6,NULL),
 (1,'系统上线/试运行',7,NULL),(1,'项目验收',8,NULL),(1,'质保期开始',9,NULL),
 (1,'维保期开始',10,NULL),
 (2,'项目启动',1,NULL),(2,'合同签订',2,NULL),(2,'需求规格确认',3,NULL),
 (2,'设计评审通过',4,NULL),(2,'开发完成',5,NULL),(2,'系统测试通过',6,NULL),
 (2,'上线试运行',7,NULL),(2,'项目验收',8,NULL),(2,'质保期开始',9,NULL),
 (2,'维保期开始',10,NULL),
 (3,'合同签订',1,NULL),(3,'维保启动',2,NULL),(3,'首次巡检',3,NULL),
 (3,'中期评估',4,NULL),(3,'维保到期评估',5,NULL),(3,'续保/结束',6,NULL),
 (4,'项目启动',1,NULL),(4,'中标通知',2,NULL),(4,'合同签订',3,NULL),
 (4,'发货完成',4,NULL),(4,'到货签收',5,NULL),(4,'验收与质保开始',6,NULL),
 (5,'项目启动',1,NULL),(5,'合同签订',2,NULL),(5,'实施中',3,NULL),
 (5,'验收完成',4,NULL),(5,'质保期开始',5,NULL);
```

---

## 7. 关键查询示例

> 全部可直接执行（示例日期基于本机今天）。`date('now','localtime')` 为本地今天；参数位 `:kw` 由调用方绑定。

### 7.1 今日待办集合与排序（02 §3.4）

```sql
WITH d(t) AS (SELECT date('now','localtime'))
SELECT td.id, p.name AS project_name, td.title, td.priority, td.status, td.due_date, td.pinned,
       CASE WHEN td.due_date < d.t THEN 1 ELSE 0 END AS is_overdue,
       CASE WHEN td.due_date < d.t
            THEN CAST(julianday(d.t) - julianday(td.due_date) AS INTEGER) ELSE 0 END AS overdue_days
FROM todos td
JOIN projects p ON p.id = td.project_id
CROSS JOIN d
WHERE td.deleted_at IS NULL AND p.deleted_at IS NULL
  AND td.status IN ('pending','in_progress')
  AND ( td.due_date < d.t
     OR td.due_date = d.t
     OR (td.due_date > d.t AND td.due_date <= date(d.t,'+3 day') AND td.priority IN ('P0','P1'))
     OR td.pinned = 1 )
ORDER BY is_overdue DESC,
         overdue_days DESC,
         td.priority ASC,
         CASE WHEN td.due_date IS NULL THEN 1 ELSE 0 END,
         td.due_date ASC,
         td.created_at ASC;
```

### 7.2 逾期收款（02 §2.3：逾期不落库）

```sql
SELECT pm.id, p.name AS project_name, pm.name AS payment_name, pm.kind,
       pm.amount, pm.received_amount, (pm.amount - pm.received_amount) AS outstanding,
       pm.planned_date,
       CAST(julianday(date('now','localtime')) - julianday(pm.planned_date) AS INTEGER) AS overdue_days
FROM payments pm
JOIN projects p ON p.id = pm.project_id
WHERE pm.deleted_at IS NULL AND p.deleted_at IS NULL AND p.archived = 0
  AND pm.status IN ('pending','partial')
  AND pm.planned_date IS NOT NULL
  AND pm.planned_date < date('now','localtime')
ORDER BY pm.planned_date ASC, pm.amount DESC;
```

### 7.3 30 天内维保到期（取每个项目的当前周期）

```sql
SELECT m.id, p.name AS project_name, m.start_date, m.end_date, m.auto_renew,
       CAST(julianday(m.end_date) - julianday(date('now','localtime')) AS INTEGER) AS remain_days
FROM maintenances m
JOIN projects p ON p.id = m.project_id
WHERE m.deleted_at IS NULL AND p.deleted_at IS NULL AND p.archived = 0
  AND m.manual_status = 'active'
  AND m.start_date = (SELECT MAX(m2.start_date) FROM maintenances m2
                      WHERE m2.project_id = m.project_id AND m2.deleted_at IS NULL)
  AND m.end_date <= date('now','localtime','+30 day')
ORDER BY remain_days ASC;
```

### 7.4 项目进度（02 §3.1：done / (total - skipped)，四舍五入）

```sql
SELECT p.id, p.name, p.status,
       COUNT(s.id) AS total_cnt,
       COUNT(s.id) FILTER (WHERE s.status = 'done')    AS done_cnt,
       COUNT(s.id) FILTER (WHERE s.status = 'skipped') AS skipped_cnt,
       CASE WHEN COUNT(s.id) - COUNT(s.id) FILTER (WHERE s.status = 'skipped') = 0 THEN NULL
            ELSE CAST(ROUND(100.0 * COUNT(s.id) FILTER (WHERE s.status = 'done')
                 / (COUNT(s.id) - COUNT(s.id) FILTER (WHERE s.status = 'skipped'))) AS INTEGER)
       END AS progress_pct
FROM projects p
LEFT JOIN project_stages s ON s.project_id = p.id AND s.deleted_at IS NULL
WHERE p.deleted_at IS NULL AND p.archived = 0
GROUP BY p.id, p.name, p.status
ORDER BY progress_pct IS NULL, progress_pct DESC, p.updated_at DESC;
```

> 聚合内使用 `FILTER (WHERE ...)`（SQLite ≥ 3.30），本机验证版本 3.49.1；分母为 0 时返回 NULL，界面显示「—」。

### 7.5 资料齐全度（02 §3.2）

```sql
WITH node_ready AS (
  SELECT n.id, n.project_id, n.rel_path,
         EXISTS (SELECT 1 FROM files f
                 WHERE f.project_id = n.project_id AND f.deleted_at IS NULL
                   AND f.status = 'ok'
                   AND ( f.node_id = n.id
                      OR substr(f.rel_path, 1, length(n.rel_path) + 1) = n.rel_path || '/' )
                ) AS ready
  FROM project_doc_nodes n
  WHERE n.required = 1
)
SELECT p.id, p.name,
       COUNT(*) AS req_total,
       SUM(r.ready) AS req_ready,
       CAST(ROUND(100.0 * SUM(r.ready) / COUNT(*)) AS INTEGER) AS ready_pct
FROM projects p
JOIN node_ready r ON r.project_id = p.id
WHERE p.deleted_at IS NULL
GROUP BY p.id, p.name
ORDER BY ready_pct ASC;
```

> 「已具备」还需目录真实存在（02 §3.2）。SQL 只统计「正常索引文件」（`status = 'ok'`），`missing`/`ignored` 不计入；磁盘存在但未入库的文件由应用扫描补充。故该值视为下限。

### 7.6 全局搜索：文件名 / 目录 / 备注 / 标签，多关键词 AND

```sql
-- 关键词由应用归一化（NFKC、去多余空格）后注入：VALUES 列表即关键词集合
WITH kw(k) AS (VALUES ('XX'),('医院'),('合同'))
SELECT f.id, p.name AS project_name, f.rel_path, f.name, f.size, f.mtime
FROM files f
JOIN projects p ON p.id = f.project_id
WHERE f.deleted_at IS NULL AND p.deleted_at IS NULL AND f.status <> 'ignored'
  AND NOT EXISTS (
        SELECT 1 FROM kw
        WHERE instr(lower(f.name),          lower(kw.k)) = 0
          AND instr(lower(f.rel_path),      lower(kw.k)) = 0
          AND instr(lower(IFNULL(f.note,'')), lower(kw.k)) = 0
          AND NOT EXISTS (
                SELECT 1 FROM file_tags ft JOIN tags tg ON tg.id = ft.tag_id
                WHERE ft.file_id = f.id AND instr(lower(tg.name), lower(kw.k)) > 0)
      )
ORDER BY CASE
           WHEN lower(f.name) = lower((SELECT k FROM kw LIMIT 1)) THEN 0
           WHEN instr(lower(f.name), lower((SELECT k FROM kw LIMIT 1))) = 1 THEN 1
           ELSE 2 END,
         f.mtime DESC, f.id DESC
LIMIT 50;
```

> 用 `instr` 而非 `LIKE '%kw%'`：关键词中的 `%`/`_` 无需转义，且 `lower()` 实现英文大小写不敏感（中文无影响）。排序遵循 02 §8：完全匹配 > 前缀 > 包含，同级按修改时间倒序。项目/待办/收款的搜索各自用同构查询，结果在应用层分组。

---

## 8. 数据一致性与约束

### 8.1 唯一性约束清单

| 约束 | 索引 | 目的 |
| --- | --- | --- |
| 项目名同根唯一 | `ux_projects_name (name NOCASE) WHERE deleted_at IS NULL` | 01 F1-02 重名拒绝；删后可重建同名 |
| 项目文件夹名唯一 | `ux_projects_rel_dir (rel_dir NOCASE) WHERE deleted_at IS NULL` | Windows 下同名目录会冲突（02 §5.1） |
| 分类节点路径唯一 | `ux_nodes_path (project_id, rel_path NOCASE)` | 同项目内不能有两个同路径目录 |
| 文件路径唯一 | `ux_files_path (project_id, rel_path NOCASE) WHERE deleted_at IS NULL` | 索引与磁盘一对一；删除后可重新归档同路径 |
| 提醒去重键唯一 | `reminders.dedupe_key UNIQUE` | 02 §4.2 同键每天最多一条，靠约束而非查询兜底 |
| 标签名唯一 | `ux_tags_name (name NOCASE)` | 避免「合同 」「合同」两个标签 |
| 模板序号/目录名 | `UNIQUE(type_id, seq)`、`UNIQUE(type_id, dir_name)` | 拖拽排序需在同一事务内整体重排 seq，否则瞬时冲突 |
| 里程碑模板名 | `UNIQUE(type_id, name)` | 同类型内不出现两个「合同签订」 |
| 回收站 uuid / 备份 path / settings.key | 各自 UNIQUE | 物理定位不重复 |

`COLLATE NOCASE` 只折叠 ASCII 大小写，中文不受影响；全角/半角与空格归一化在应用层做（写入前 `trim` + NFKC）。

### 8.2 外键级联策略

| 父 → 子 | 策略 | 说明 |
| --- | --- | --- |
| `projects` → `project_doc_nodes` / `project_stages` / `files` / `payments` / `maintenances` / `todos` / `reminders` / `trash` | CASCADE | 日常一律软删（`deleted_at`），**不触发级联**；仅在「清空回收站 / 彻底删除」物理删项目行时生效 |
| `projects` → `operation_logs.project_id` | SET NULL | 日志是审计证据，不能随项目消失 |
| `maintenances` → `maintenance_logs` | CASCADE | 删周期连带工单 |
| `project_types` → `doc_templates` / `stage_templates` | CASCADE | 删类型连带删模板 |
| `project_types` → `projects.type_id` | SET NULL | 删除用户类型前，应用事务内先 `UPDATE projects SET type_id = <generic>`；SET NULL 仅兜底，读取时 NULL 视同 generic（02 §1.1） |
| `doc_templates` / `stage_templates` → 实例 `template_id` | SET NULL | 模板删除不破坏已建项目的目录树/里程碑（02 §1.4 不追溯） |
| `project_doc_nodes` → `project_doc_nodes.parent_id` | CASCADE | 删父目录连带子目录（02 F2-12 需二次确认 + 非空提示） |
| `project_doc_nodes` → `files.node_id` | SET NULL | 目录删了文件仍在磁盘，行降级为「未归类」，由扫描重新入库 |
| `files` / `tags` → `file_tags` | CASCADE | 关联行无独立价值 |
| `todos` → `todos.parent_id` | SET NULL | 断链不删实例，重复链历史保留 |

软删除的查询纪律：所有列表/统计 SQL 必须显式写 `deleted_at IS NULL`（本文件 §7 各查询已示范），**不要依赖视图或触发器**，避免统计口径隐蔽偏差。

### 8.3 金额、比例与状态联动

- `contract_amount`、`amount`、`received_amount` 单位分；导出与展示时 `/100` 保留两位。任何写入路径不得出现浮点（`Math.round(x*100)` 后再写）。
- `ratio_bp` 万分比：`ratio_bp = round(amount * 10000 / contract_amount)`（`contract_amount = 0` 时写 0）；校验 0–10000。
- 收款节点金额合计与合同金额不一致（01 F4-07）：**只提示不阻断**，因此不建 CHECK / 触发器，由应用在保存后比较 `SUM(amount)` 与 `contract_amount` 给出黄色提示。
- `received_amount` 与 `status` 联动（02 §2.3），必须在**同一条 UPDATE** 内写完，否则会撞 §3.2 的 CHECK：

| 条件 | 写入 status |
| --- | --- |
| `0 < received_amount < amount` | `partial` |
| `received_amount >= amount`（含多收） | `received` |
| `received_amount = 0` 且原状态非 cancelled | `pending` |
| 用户手动取消 | `cancelled`（不再改金额） |

- 状态与日期的一致性由 CHECK 兜底：`project_stages.status='done'` 必须有 `actual_date`；`todos.status='done'` 必须有 `done_at`；`maintenances.end_date >= start_date`；`projects.end_date >= start_date`。
- 撤销语义：里程碑撤销不清 `actual_date`、待办撤销不清 `done_at`（02 §2.2 / §2.5），CHECK 只约束「done 时必须有」，不约束「非 done 时必须没有」。

### 8.4 其他约束

- 路径安全（02 §5.2）：`rel_path` / `rel_dir` 禁止以 `/` 开头、禁止含 `\`（CHECK 已拦截最基础两类）；`..` 穿越、符号链接越界、绝对路径必须在主进程 `path.resolve` 后再校验前缀，数据库约束只是第二道防线。
- `reminders.ref_id` 无外键（多态），删除业务对象时由应用同事务清理提醒；`daily_brief` 类 `ref_id` / `project_id` 均为 NULL。
- 时间比较统一用字符串比较（ISO 8601 字典序 = 时间序）；跨时区数据不存在（02 §9 固定本地时区）。
- 备份一致性：备份用 SQLite backup API（02 §6.1），不直接 copy `-wal` 文件；备份前 `PRAGMA wal_checkpoint(TRUNCATE)`。

---

## 9. 迁移机制

| 项 | 规则 |
| --- | --- |
| 版本源 | 以 `PRAGMA user_version` 为准；`app_meta.schema_version` 同步写入，仅用于导出包与「关于页」展示 |
| 文件目录 | `data/migrations/`，文件名 `NNN_描述.sql`，`NNN` 三位序号 = 该脚本执行后的目标版本：`001_init.sql`、`002_add_project_budget.sql` |
| 启动流程 | 读 `user_version = v` → 取序号 > v 的脚本升序执行 → 每个脚本一个事务 |
| 单步事务 | `BEGIN IMMEDIATE` → 执行脚本 → 校验（`PRAGMA foreign_key_check`）→ `PRAGMA user_version = N` → `COMMIT` |
| 失败回滚 | 任一步失败：`ROLLBACK`，`user_version` 保持在上一个成功版本，中止启动并提示「迁移失败，可用备份还原」。禁止半迁移状态继续运行 |
| 迁移前备份 | 强制先做一次完整备份（`backups` 表记 `status='success'`，`note='migration pre-backup vN→vM'`）；备份失败则不迁移 |
| 大表重建 | SQLite 改列需 12 步重建：`PRAGMA foreign_keys = OFF` → 建新表 → 复制 → 删旧表 → 改名 → 重建索引 → `PRAGMA foreign_key_check` → `foreign_keys = ON`。关闭外键仅在事务内、脚本自担完整性 |
| 降级 | `user_version` 高于程序支持版本时拒绝启动（只提示升级）；导入迁移包时 `schemaVersion` 高于当前同样拒绝（02 §6.2） |
| 禁止事项 | 迁移脚本不得包含数据修复之外的分支逻辑；不得删除已发布脚本；不得在同一脚本里 `VACUUM`（事务内无效） |

`001_init.sql` 的结构：§3.1 PRAGMA（连接级，脚本外执行）→ §3.2 建表建索引 → §6 种子 → `PRAGMA user_version = 1`，整体一个事务。§3.2 代码块末尾的 `user_version` 仅为使该块可独立执行校验；正式迁移文件中它排在种子之后。

---

## 10. 容量与性能

### 10.1 预估行数（3 年，需求上限：50 项目 / 2 万文件 / 5 千待办）

| 表 | 预估行数 | 增长来源 | 清理策略 |
| --- | --- | --- | --- |
| `projects` | 50 | 手工建档（01 D-03 从零开始） | 软删除保留 |
| `project_doc_nodes` | ~600 | 50 × 10~12 节点 | 随项目 |
| `project_stages` | ~450 | 50 × 9 | 随项目 |
| `files` | 20,000 | 归档 + 扫描入库 | 软删除；扫描可标 `missing` |
| `file_tags` | ~40,000 | 每文件 0~3 标签 | 随文件 |
| `payments` | ~300 | 50 × 6 节点 | 软删除 |
| `maintenances` | ~80 | 续保新增周期 | 保留历史周期 |
| `maintenance_logs` | ~1,500 | 每项目每月 1~2 单 | 不自动清理 |
| `todos` | 5,000 + 重复实例 ~8,000 | 重复待办每日/每周生成 | 完成实例可归档；建议「完成满 1 年」可清理（P1） |
| `reminders` | ~18,000/年 | 每日汇总 + 三级到期提醒 | **建议保留 180 天**（02 未规定，落地时按此清理，否则 3 年 5 万行拖慢未读统计） |
| `operation_logs` | ~30,000 | 关键写操作 | 90 天（02 §7，可配置） |
| `trash` | ~500 | 误删 | 手动清空；>90 天提示 |
| `backups` | 14 | 每日 1 份 | 按 `backup_keep` 滚动删除 |

### 10.2 索引选择理由

| 索引 | 支撑的访问路径 |
| --- | --- |
| `ix_todos_due (status, due_date)` | 今日待办/逾期/到期扫描（§7.1）；`status` 前导列把待办表裁到未完成集合 |
| `ix_todos_project (project_id, status, due_date)` | 项目详情待办页签 + 按项目统计 |
| `ix_files_node (project_id, node_id)` | 文档页「某分类下文件列表」；齐全度子查询 |
| `ix_files_group (project_id, rel_dir, base_name)` | 版本折叠（02 §5.4）单组查询，避免全项目扫 |
| `ix_files_sha1` | 重复检测（02 F2-16）；部分索引跳过未算哈希的行 |
| `ix_files_recent (project_id, mtime DESC)` | 项目内按修改时间排序、最近归档 |
| `ix_payments_plan (planned_date) WHERE deleted_at IS NULL` | 30/60/90 天视图与逾期列表；部分索引减小体积 |
| `ix_payments_status (status, planned_date)` | 全局收款页按状态筛选 + 日期排序 |
| `ix_maintenances_end (end_date)` | 维保到期扫描（§7.3） |
| `ix_reminders_inbox (status, scheduled_for DESC)` | 提醒中心未读列表 + 角标计数 |
| `ux_nodes_path` | 目录树按 rel_path 定位；同时保证唯一 |
| `ix_projects_list (archived, status, updated_at DESC)` | 项目列表默认排序（未归档、按更新倒序） |
| `ix_logs_ts` / `ix_logs_project` | 日志页日期范围筛选（02 §7） |

### 10.3 LIKE/子串搜索在 2 万行量级的可行性

- 文件表 20,000 行，全局搜索触及 `name`、`rel_path`、`note`、`tags.name` 四个短文本字段；`instr` 全表扫描约 8 万次子串比较，中文短字符串在 SSD 上实测处于 **20–60ms** 量级，满足 01 §7「全局搜索 ≤300ms」。
- 不做 FTS5：01 §3.2 明确排除正文检索，文件名/路径平均 <60 字符，建 FTS 索引的写放大（2 万文件 + 频繁归档）与同步复杂度不划算；若未来索引量超 10 万行再评估 FTS5 外部内容表。
- 保底手段：搜索 SQL 先由 `p.deleted_at IS NULL AND f.status <> 'ignored'` 裁剪；`LIMIT 50`；按 `project_id` 过滤时走 `ix_files_node`。
- `LIKE`/`instr` 均不使用 `%` 前缀索引（SQLite 也不支持），不要为此加 `name` 单列索引——对子串匹配无效，只增加写成本。
- 统计类查询（仪表盘）按 `projects`（50 行）驱动，子表走上述索引，避免全表聚合；仪表盘四宫格可在启动时并发执行 4 条独立查询。

### 10.4 运行期建议

- 每连接设置 §3.1 的 PRAGMA；`foreign_keys = ON` 忘记设置会让级联与 CHECK 静默失效。
- 大批量入库（首次扫描 2 万文件）包在单个事务里，结束后 `ANALYZE`；平时不需要定期 `VACUUM`，仅在清空回收站/大量物理删除后执行。
- 提醒调度器每 5 分钟 tick（02 §9），写提醒前先按 `dedupe_key` 做 `INSERT ... ON CONFLICT(dedupe_key) DO NOTHING`，让唯一约束承担去重。
</content>
