-- 001_init.sql | schema_version = 1
-- 依据：03-数据模型与DDL §3.2 建表建索引 + §6 种子数据 + PRAGMA user_version = 1
-- 时间戳缺省表达式：strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'

CREATE TABLE app_meta (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00'),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S','now','localtime') || '+08:00')
);

CREATE TABLE settings (
  id         INTEGER PRIMARY KEY,
  key        TEXT NOT NULL UNIQUE,
  value_json TEXT NOT NULL,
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
  code            TEXT,
  name            TEXT NOT NULL,
  rel_dir         TEXT NOT NULL,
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
  rel_path    TEXT NOT NULL,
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
  rel_path      TEXT NOT NULL,
  rel_dir       TEXT NOT NULL DEFAULT '',
  base_name     TEXT NOT NULL,
  name          TEXT NOT NULL,
  ext           TEXT NOT NULL DEFAULT '',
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
  action      TEXT NOT NULL,
  entity_type TEXT NOT NULL,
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
  original_rel_path TEXT,
  trash_rel_path    TEXT,
  name              TEXT NOT NULL,
  size              INTEGER NOT NULL DEFAULT 0 CHECK (size >= 0),
  deleted_at        TEXT NOT NULL,
  restored_at       TEXT,
  payload_json      TEXT,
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

-- ============================ 种子数据（03 §6） ============================

INSERT INTO project_types (id, code, name, seq, description, is_builtin) VALUES
 (1,'integration','集成实施项目',1,'软硬件集成、系统对接、现场实施',1),
 (2,'development','软件开发项目',2,'定制开发、二次开发',1),
 (3,'maintenance','维保服务项目',3,'纯维保、运维服务',1),
 (4,'supply','纯供货项目',4,'只供货、不实施',1),
 (5,'generic','通用项目',5,'兜底，结构最简',1);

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
 (1,'09-其他','09-其他',0,10,'兜底',1),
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
 (2,'11-其他','11-其他',0,12,'兜底',1),
 (3,'00-合同与协议','00-合同与协议',1,1,'维保合同、服务级别约定、续保协议',0),
 (3,'01-维保方案','01-维保方案',1,2,'服务方案、联系人清单、系统清单',0),
 (3,'02-巡检记录','02-巡检记录',1,3,'定期巡检表、巡检报告',0),
 (3,'03-故障工单','03-故障工单',1,4,'故障记录、处理过程、回访',0),
 (3,'04-维保报告','04-维保报告',1,5,'月度/季度/年度服务报告',0),
 (3,'05-续保材料','05-续保材料',0,6,'续保报价、审批材料',0),
 (3,'06-临时文件','06-临时文件',0,7,'临时文件',1),
 (3,'07-其他','07-其他',0,8,'兜底',1),
 (4,'00-立项与需求','00-立项与需求',0,1,'需求与选型',0),
 (4,'01-招标采购','01-招标采购',1,2,'招标、投标、中标通知',0),
 (4,'02-合同商务','02-合同商务',1,3,'合同、发票',0),
 (4,'03-供货清单与报价','03-供货清单与报价',1,4,'清单、报价、品牌型号',0),
 (4,'04-发货与签收','04-发货与签收',1,5,'发货单、物流、签收单',0),
 (4,'05-验收与质保','05-验收与质保',1,6,'到货验收、质保卡',0),
 (4,'06-临时文件','06-临时文件',0,7,'临时文件',1),
 (4,'07-其他','07-其他',0,8,'兜底',1),
 (5,'00-项目资料','00-项目资料',1,1,NULL,0),
 (5,'01-合同商务','01-合同商务',1,2,NULL,0),
 (5,'02-过程文档','02-过程文档',0,3,NULL,0),
 (5,'03-验收交付','03-验收交付',1,4,NULL,0),
 (5,'04-临时文件','04-临时文件',0,5,'临时文件',1),
 (5,'05-其他','05-其他',0,6,'兜底',1);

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

PRAGMA user_version = 1;
