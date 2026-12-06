# ProjectM（项目管家）开发约定

本文件是所有参与开发者（含 AI 协作代理）**开工前必读**的工程约定。产品需求以 `docs/01`～`docs/07` 为准，本文件只写"怎么落地、怎么避坑"。

## 1. 文档地图（唯一需求来源）

| 文档 | 作用 |
| --- | --- |
| `docs/01-需求规格说明书.md` | 需求基线：功能域 F1–F9、用户故事 US-01～US-12、非功能指标 |
| `docs/02-业务规则与模板.md` | 业务规则、状态机、进度/齐全度算法、模板种子、提醒规则 |
| `docs/03-数据模型与DDL.md` | 19 张表、索引、约束、枚举字典、种子数据 |
| `docs/04-技术方案.md` | 分层、IPC 契约、错误码、文件操作要点、打包、性能 |
| `docs/05-界面与交互说明.md` | 页面布局、字段、空状态、交互细节 |
| `docs/06-开发任务拆解.md` | 51 个任务（M0–M7）、DoD、并行分组 |
| `docs/07-验收清单.md` | 143 条验收点 |

## 2. 本机环境硬约束（务必先读，否则一定踩坑）

1. **`ELECTRON_RUN_AS_NODE=1` 被宿主环境注入**。直接跑 `electron.exe` 会变成纯 Node 模式，主进程报
   `TypeError: Cannot read properties of undefined (reading 'requestSingleInstanceLock')`。
   所有启动 Electron 的命令必须走 `node scripts/dev.mjs dev`（即 `pnpm dev` / `pnpm start`），该脚本会清除该变量。
2. **本机没有 Visual Studio / MSVC**，`node-gyp` 必失败：
   - 安装依赖只用 `pnpm install --ignore-scripts`；
   - `better-sqlite3` 用 electron-v130 预编译包，`pnpm rebuild`（`scripts/rebuild-sqlite.mjs`）会从 npmmirror 拉取；
   - 若 `node_modules/better-sqlite3/build/Release/better_sqlite3.node` 缺失，跑 `pnpm rebuild`。
3. **原生模块 ABI 不匹配**：`better_sqlite3.node` 是给 Electron 33（ABI 130）编的，**普通 `node` 加载会失败**。
   因此：单元测试（`pnpm test`，vitest）只测纯函数/纯逻辑；涉及数据库/文件系统的集成验证走
   `pnpm smoke`（在 Electron 内运行 `scripts/smoke.ts`）。
4. 报错信息、日志、UI 文案**全部中文**。
5. 开发库目录固定为 `.dev-data\`（`PROJECTM_DATA_DIR` 可覆盖）；生产绿色版为 `<exe>/data`。

## 3. 常用命令

```powershell
pnpm typecheck   # tsc --noEmit（node + web 两套），提交前必须通过
pnpm dev         # 启动 Electron（唯一允许启动窗口的人：集成负责人）
pnpm build       # typecheck + electron-vite build
pnpm dist        # 打包绿色版到 release/win-unpacked
pnpm test        # vitest run（纯逻辑）
pnpm smoke       # Electron 内跑全链路冒烟
pnpm rebuild     # 修复 better-sqlite3 原生二进制
```

> 并发开发期间**不要**各自 `pnpm dev`：单实例锁 + 固定端口 5173 会互相踢掉。窗口验证由集成负责人统一做。

## 4. 代码约定

- TypeScript 严格模式，**禁止 `any`**（必要时用 `unknown` + 收窄）；禁止 `@ts-ignore`。
- 所有 IPC 返回 `Result<T>`（`{ok:true,data}` / `{ok:false,code,message,detail?}`），**永不 reject**。
  - 主进程用 `handle(channel, fn, zodSchema?)`（`src/main/ipc/result.ts`）注册；
  - 业务错误抛 `AppError(code, message?, detail?)`，`mapError` 会转成 21 个错误码之一。
- 通道常量与出入参只在 `src/shared/ipc-channels.ts`（`IPC_CHANNELS` + `ApiMap`）定义；
  **只允许追加**，不得改名/删除已用通道。共享类型只在 `src/shared/types/*`。
- 渲染层没有 Node 权限，只能用 `window.projectm`（preload 白名单）；渲染层**永不提交绝对路径**：
  先用 `file:registerSources`（或 `dialog:pickFiles`）换 token，`file:archive` 只收 token。
- 日期一律 `dayjs` + `YYYY-MM-DD` 字符串（纯日期）或 `shared/utils/date.ts` 里的 `nowIso()`（时间戳）。
- 金额：数据库与主进程内存一律 **分（integer）**，UI 展示用 `formatMoney`。
- 查询列表必须带 `deleted_at IS NULL`（软删表）；`project_stages`/`projects`/`todos` 同理。
- 数据库**绝不存绝对路径**，只存项目内相对路径（`rel_dir` / `rel_path` / `relPath`）。
- 关键写操作必须写 `operation_logs`：调 `src/main/services/oplog.service.ts` 的 `writeLog({...})`（内部不抛异常）。
- 文件系统操作前必须 `assertInsideRoot(root, absPath)`；命名清洗用 `sanitizeName`；
  ≥240 字符路径用 `longPath` 工具；瞬时占用错误用 `fsRetry`。
- UI 三态（`loading` / 空 / 错误）+ 失败用 AntD `message.error` 提示中文原因；空状态给出下一步操作。
- 页面全部懒加载；表格大数据量用虚拟滚动（`virtual`）。
- 提交粒度：一个任务一次提交，信息格式 `feat(T2-04): 归档核心逻辑`。

## 5. 目录与写作用域（并行开发时互不重叠）

```
src/shared/            契约层：constants/enums/types/ipc-channels/utils  ← 只追加，改动需报备
src/main/
  bootstrap/           启动引导、路径解析、日志
  db/                  connection/migrate/index + migrations/*.sql + repositories/
  ipc/                 *.ipc.ts（每个域一个）+ result.ts/events.ts/index.ts
  services/            *.service.ts 业务实现（每个域一组）
  fs/                  pathGuard/sanitize/longPath/retry/archive/move/trash
  scheduler/           提醒调度
  utils/               主进程通用工具
  window.ts/tray.ts/index.ts
src/preload/           contextBridge 白名单
src/renderer/src/      pages/ components/ layout/ stores/ hooks/ lib/ styles/
scripts/               dev.mjs / rebuild-sqlite.mjs / smoke.ts
```

| 分组 | 写作用域 |
| --- | --- |
| A 基础设施 | `src/main/{bootstrap,db,ipc/result.ts,ipc/events.ts,ipc/index.ts,fs/{pathGuard,longPath,retry,sanitize}.ts,utils}`、`src/preload`、`src/shared` |
| B 项目域 | `src/main/services/{template,project,stage}.service.ts`、`src/main/ipc/{template,project,stage}.ipc.ts`、`src/renderer/src/pages/{Projects,Onboarding,Projects/Detail}`、`pages/Templates` |
| C 文件域 | `src/main/fs/{archive,move,trash}.ts`、`src/main/services/{file,scan,dir,tag,trashRecord}.service.ts`、`src/main/ipc/{file,dir}.ipc.ts`、`src/renderer/src/pages/Files` |
| D 商务域 | `src/main/services/{payment,maintenance}.service.ts`、`src/main/ipc/{payment,maintenance}.ipc.ts`、`src/renderer/src/pages/{Payments,Maintenance}` |
| E 待办域 | `src/main/services/{todo,reminder}.service.ts`、`src/main/scheduler/*`、`src/main/ipc/{todo,reminder}.ipc.ts`、`src/renderer/src/pages/{Todos,Reminders}` |
| F 呈现域 | `src/main/services/{dashboard,search,report,backup,migration,oplog,settings}.service.ts`、`src/main/ipc/{dashboard,search,report,backup,migration,log,trash,settings,dialog}.ipc.ts`、`src/renderer/src/pages/{Home,Reports,Settings,Trash,Logs}` |

跨域调用请调用对方 `service` 导出函数，不要复制 SQL；需要改 `src/shared/*` 或他人文件时，先在团队消息里报备。

## 6. 关键业务口径（易错，务必按此实现）

- 进度 = `done / (total - skipped)`；分母为 0 → `progress = null`，UI 显示「—」。`in_progress`/`pending` 都算未完成。
- `stage` 置 `done` 必须同时写 `actual_date`；置回未完成要清空 `actual_date`。
- 齐全度：按 `doc_templates.required`/节点 `required` 统计，节点下存在 `status='ok'` 且 `rel_path` 以该节点目录前缀开头的文件即视为齐全。
- 逾期：不落库，SQL 用 `julianday(date('now','localtime')) - julianday(planned_date)`；禁止用 UTC。
- 收款：`status` 由 `received_amount` 与 `amount` 推导（0=待回款、0<x<amount=部分回款、x>=amount=已回款）。
- 提醒去重键 `dedupe_key` UNIQUE + `INSERT OR IGNORE`，`changes===1` 才算新增；同一 tick 最多 3 条 Toast，≥3 条合并。
- 删除默认进软件回收站（`trash` 表 + 项目内 `.projectm-trash\` 目录），还原时同名冲突自动加 `(1)`。
- 归档同名策略：`overwrite` / `keep_both`（生成 `name_v2.ext`）/ `skip`；跨盘走 copy → 校验 size → unlink。
- 搜索只搜文件名/目录名/标签/备注，不搜正文；多关键词 AND；每组最多 5 条；总耗时预算 300ms。

## 7. 验证与交付

- 每个任务完成前自查：`pnpm typecheck` 通过；涉及页面则 `pnpm dev` 能点通（集成负责人统一验证）；
  边界（空值/超长/0 金额/空日期/不存在 id）有明确中文报错。
- 集成负责人在合并后跑 `pnpm build`、`pnpm dist`，并在 `release/win-unpacked/ProjectM.exe` 上冒烟。

## 8. v1.1 增量（齐全度矩阵 / 每周复盘 / 待办拖拽）

- 数据库 schema 已升到 **v2**：`002_todo_sort_order.sql` 给 `todos` 加 `sort_order INTEGER`
  （NULL = 未手工排序）与 `ix_todos_sort(project_id, sort_order)`。`SCHEMA_VERSION` 必须与
  `migrate.ts` 的 `MIGRATIONS` 最大版本保持一致；老库首次启动会自动迁移并先做备份。
- 齐全度矩阵：后端 `report.service.ts` 的 `buildReadinessMatrix` / `exportReadinessMatrix`
  （通道 `report:readinessMatrix`、`report:exportReadiness`）；列来自 `doc_templates`，
  单元格状态 `has_file`（有索引文件，含子目录）/ `empty`（目录在但空）/ `missing`（目录不存在）；
  前端 `pages/Reports/CompletenessMatrix.tsx`。
- 每周复盘：`services/weeklyReview.service.ts` + `ipc/weekly.ipc.ts`
  （`report:weeklyReview`、`report:exportWeeklyReview`），`scheduler` 在周一 ≥09:00 调
  `maybeGenerateWeeklyReview(day)`，去重键 `weekly_review:{周一日期}`，`ref_type='system'`，
  点击跳 `/review`；页面 `pages/Review/index.tsx`。
- 待办拖拽：`todo:reorder` → `todo.service.reorder()`（按 `(index+1)*10` 写 `sort_order`，
  传空 `ids` + `projectId` 可清空该项目手工排序）；默认排序前置于五级规则；前端
  `pages/Todos/useDragReorder.ts`（HTML5 拖放，无新依赖），仅在「全部 + 默认排序」下启用。
- 冒烟脚本现有 21 步（新增：待办拖拽排序、资料齐全度矩阵、每周复盘与导出）。
  注意：`回收站删除与还原` 必须排在 `迁移包导入` 之前——`mode: 'new'` 会把项目根目录切到新目录，
  之后的旧项目文件操作会因越界而失败。
