/**
 * 无头全链路冒烟（T7-05 相关，`pnpm smoke`）
 *
 * 为什么不用 vitest：本机 better-sqlite3 是 Electron ABI 130 的预编译二进制，
 * 普通 node 加载会失败，所以集成验证必须在 Electron 主进程内跑。
 *
 * 触发方式：主进程 index.ts 检测到 `PROJECTM_SMOKE=1` 后调用 `runSmoke()`，
 * 数据目录由 `scripts/smoke.mjs` 通过 `PROJECTM_DATA_DIR` 指定为临时目录，
 * 不会污染开发数据。所有调用走真实 IPC 通道（含 zod 校验与 Result 包装），
 * 因此同时也验证了通道注册完整性。
 */
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { formatMoney } from '@shared/utils/money'
import { addDays, diffDays, today } from '@shared/utils/date'
import { getPaths } from './bootstrap/paths'
import { invokeLocal, listLocalChannels } from './ipc/result'

interface StepResult {
  name: string
  ok: boolean
  detail: string
  ms: number
}

const results: StepResult[] = []

function assertTrue(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(`断言失败：${message}`)
}

async function step(name: string, fn: () => Promise<string>): Promise<void> {
  const started = Date.now()
  try {
    const detail = await fn()
    results.push({ name, ok: true, detail, ms: Date.now() - started })
    console.log(`[smoke] ✅ ${name} — ${detail}`)
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    results.push({ name, ok: false, detail: message, ms: Date.now() - started })
    console.error(`[smoke] ❌ ${name} — ${message}`)
    throw e
  }
}

/** 必须存在的通道（缺一个就说明某个域没注册） */
const REQUIRED_CHANNELS = [
  'app:info',
  'settings:get',
  'settings:completeWizard',
  'template:listTypes',
  'template:previewSkeleton',
  'project:create',
  'project:get',
  'dir:tree',
  'file:registerSources',
  'file:archive',
  'file:list',
  'file:delete',
  'stage:list',
  'stage:setStatus',
  'payment:quickNodes',
  'payment:receive',
  'payment:summary',
  'todo:create',
  'todo:today',
  'todo:setStatus',
  'reminder:tick',
  'reminder:unreadCount',
  'search:query',
  'dashboard:get',
  'report:exportExcel',
  'backup:create',
  'backup:list',
  'migration:export',
  'migration:import',
  'trash:list',
  'trash:restore',
  'log:list'
]

/**
 * 运行冒烟，返回是否全部通过。
 * 注意：调用方负责在结束后退出应用。
 */
export async function runSmoke(): Promise<boolean> {
  const paths = getPaths()
  const workRoot = join(tmpdir(), `projectm-smoke-${Date.now()}`)
  const projectRoot = join(workRoot, '项目库')
  const backupDir = join(workRoot, '备份')
  const sourceDir = join(workRoot, '外部文件')
  mkdirSync(projectRoot, { recursive: true })
  mkdirSync(backupDir, { recursive: true })
  mkdirSync(sourceDir, { recursive: true })

  let projectId = 0
  let firstDirId = 0
  let firstStageId = 0
  let fileId = 0
  let fileRelPath = ''
  let projectRelDir = ''
  const projectName = '冒烟测试项目'

  try {
    await step('通道注册完整性', async () => {
      const channels = listLocalChannels()
      const missing = REQUIRED_CHANNELS.filter((c) => !channels.includes(c))
      assertTrue(missing.length === 0, `缺少通道：${missing.join('、')}`)
      return `已注册 ${channels.length} 个通道`
    })

    await step('首次运行与初始化向导', async () => {
      const info = await invokeLocal('app:info', {})
      assertTrue(info.schemaVersion >= 1, 'schemaVersion 应 >= 1')
      const settings = await invokeLocal('settings:completeWizard', { projectRoot, backupDir })
      assertTrue(settings.wizardCompleted, '向导完成后 wizardCompleted 应为 true')
      assertTrue(settings.projectRoot === projectRoot, '项目根目录未写入')
      return `数据目录 ${paths.dataDir}`
    })

    await step('空库不产生空通知', async () => {
      const tickResult = await invokeLocal('reminder:tick', { force: true })
      assertTrue(tickResult.created === 0, `空库不应生成提醒，实际生成 ${tickResult.created} 条`)
      const inbox = await invokeLocal('reminder:list', { status: 'all', page: 1, pageSize: 100 })
      assertTrue(inbox.total === 0, `空库提醒中心应为空，实际 ${inbox.total} 条`)
      const unread = await invokeLocal('reminder:unreadCount', {})
      assertTrue(unread.unread === 0, `空库未读数应为 0，实际 ${unread.unread}`)
      return '0 条提醒 / 0 未读（没有待办与逾期时不通知）'
    })

    await step('分类模板与目录骨架', async () => {
      const types = await invokeLocal('template:listTypes', {})
      assertTrue(types.length >= 5, `内置项目类型应不少于 5 个，实际 ${types.length}`)
      const skeleton = await invokeLocal('template:previewSkeleton', { typeCode: 'integration' })
      assertTrue(skeleton.dirs.length > 0, '目录模板骨架为空')
      assertTrue(skeleton.stages.length > 0, '里程碑模板骨架为空')
      return `${types.length} 个项目类型 / ${skeleton.dirs.length} 个目录 / ${skeleton.stages.length} 个里程碑`
    })

    await step('新建项目（含物理目录与里程碑实例）', async () => {
      const skeleton = await invokeLocal('template:previewSkeleton', { typeCode: 'integration' })
      const created = await invokeLocal('project:create', {
        name: projectName,
        typeCode: 'integration',
        code: 'SMOKE-001',
        clientName: '冒烟客户',
        contractAmount: 100_000_000,
        startDate: today(),
        endDate: addDays(today(), 120),
        skeleton: skeleton.dirs,
        stages: skeleton.stages
      })
      assertTrue(created.id > 0, '项目 id 无效')
      assertTrue(created.dirsCreated > 0, '未创建任何目录节点')
      assertTrue(created.stagesCreated > 0, '未创建任何里程碑')
      projectId = created.id
      const detail = await invokeLocal('project:get', { id: projectId })
      assertTrue(detail.name === projectName, '项目名称不一致')
      assertTrue(detail.contractAmount === 100_000_000, '合同额不一致')
      projectRelDir = detail.relDir
      const absDir = join(projectRoot, detail.relDir)
      assertTrue(existsSync(absDir), `项目物理目录不存在：${absDir}`)
      return `id=${projectId} 目录 ${detail.relDir}（${created.dirsCreated} 个节点）`
    })

    await step('项目状态流转', async () => {
      const detail = await invokeLocal('project:setStatus', { id: projectId, status: 'in_progress' })
      assertTrue(detail.status === 'in_progress', '项目状态未更新为进行中')
      return `状态 → ${detail.status}`
    })

    await step('文档目录树', async () => {
      const tree = await invokeLocal('dir:tree', { projectId })
      assertTrue(tree.length > 0, '目录树为空')
      const first = tree[0]
      assertTrue(typeof first.id === 'number' && first.id > 0, '目录节点 id 无效')
      firstDirId = first.id
      return `根节点 ${tree.length} 个（首个：${first.name}）`
    })

    await step('拖入文件并归档', async () => {
      const sourceName = '冒烟合同.txt'
      const sourcePath = join(sourceDir, sourceName)
      writeFileSync(sourcePath, `项目管家冒烟测试文件 ${Date.now()}`, 'utf8')
      const registered = await invokeLocal('file:registerSources', { absPaths: [sourcePath] })
      assertTrue(registered.tokens.length === 1, '未换取到来源 token')
      const archived = await invokeLocal('file:archive', {
        projectId,
        dirId: firstDirId,
        tokens: registered.tokens,
        mode: 'move',
        onConflict: 'keep_both'
      })
      assertTrue(archived.failed.length === 0, `归档失败：${JSON.stringify(archived.failed)}`)
      assertTrue(archived.archived.length === 1, '归档成功数应为 1')
      assertTrue(!existsSync(sourcePath), 'move 模式下源文件应已被移除')
      const list = await invokeLocal('file:list', { projectId, page: 1, pageSize: 50 })
      assertTrue(list.total >= 1, '归档后文件列表仍为空')
      const row = list.rows[0]
      fileId = row.id
      fileRelPath = row.relPath
      assertTrue(!row.relPath.includes(projectRoot), '数据库存了绝对路径')
      assertTrue(!row.relPath.includes(':'), '相对路径不应包含盘符')
      const absFile = join(projectRoot, projectRelDir, row.relPath)
      assertTrue(existsSync(absFile), `归档后的物理文件不存在：${absFile}`)
      return `${row.name} → ${row.relPath}（${row.size} 字节）`
    })

    await step('里程碑推进与进度计算', async () => {
      const list = await invokeLocal('stage:list', { projectId })
      assertTrue(list.stages.length > 0, '里程碑列表为空')
      firstStageId = list.stages[0].id
      const set = await invokeLocal('stage:setStatus', {
        projectId,
        stageId: firstStageId,
        status: 'done'
      })
      assertTrue(Boolean(set.stage.actualDate), '置为完成后应自动写入实际完成日期')
      assertTrue(set.progress.done >= 1, '已完成数应 >= 1')
      const pct = set.progress.progressPct
      assertTrue(pct !== null && pct > 0, '完成一个里程碑后进度应大于 0')
      return `${set.progress.done}/${set.progress.total}，进度 ${pct}%`
    })

    await step('收款节点（30/30/30/10）与登记收款', async () => {
      const nodes = await invokeLocal('payment:quickNodes', {
        projectId,
        contractAmount: 100_000_000
      })
      assertTrue(nodes.length === 4, `快捷节点应为 4 个，实际 ${nodes.length}`)
      const sum = nodes.reduce((acc, n) => acc + n.amount, 0)
      assertTrue(sum === 100_000_000, `节点金额合计应等于合同额，实际 ${formatMoney(sum)}`)
      const first = nodes[0]
      const received = await invokeLocal('payment:receive', {
        id: first.id,
        receivedAmount: first.amount,
        receivedDate: today(),
        note: '冒烟收款'
      })
      assertTrue(received.status === 'received', `登记全额收款后状态应已回款，实际 ${received.status}`)
      const summary = await invokeLocal('payment:summary', { projectId })
      assertTrue(summary.receivedAmount > 0, '汇总已收金额应大于 0')
      assertTrue(summary.outstanding > 0, '仍有未回款节点')
      return `合计 ${formatMoney(summary.totalAmount)}，已收 ${formatMoney(summary.receivedAmount)}`
    })

    await step('待办创建 / 今日集合 / 完成', async () => {
      const created = await invokeLocal('todo:create', {
        projectId,
        title: '冒烟待办：确认归档结果',
        detail: '由 pnpm smoke 自动创建',
        priority: 'P0',
        dueDate: today()
      })
      assertTrue(created.id > 0, '待办 id 无效')
      const todayGroups = await invokeLocal('todo:today', {})
      assertTrue(todayGroups.total >= 1, '今日待办集合应包含刚创建的任务')
      const done = await invokeLocal('todo:setStatus', { id: created.id, status: 'done' })
      assertTrue(Boolean(done.todo.doneAt), '完成后应写入完成时间')
      return `今日 ${todayGroups.total} 条（逾期 ${todayGroups.overdue.length}）`
    })

    await step('待办拖拽排序', async () => {
      const a = await invokeLocal('todo:create', { projectId, title: '拖拽排序 A', priority: 'P1' })
      const b = await invokeLocal('todo:create', { projectId, title: '拖拽排序 B', priority: 'P1' })
      const c = await invokeLocal('todo:create', { projectId, title: '拖拽排序 C', priority: 'P1' })
      const order = [c.id, a.id, b.id]
      const res = await invokeLocal('todo:reorder', { projectId, ids: order })
      assertTrue(res.updated >= 3, `手工排序应更新至少 3 条，实际 ${res.updated}`)
      const after = await invokeLocal('todo:list', { projectId, pageSize: 200 })
      const head = after.rows.slice(0, 3).map((item) => item.id)
      assertTrue(
        head.join(',') === order.join(','),
        `手工排序未生效：期望 ${order.join(',')}，实际 ${head.join(',')}`
      )
      const cleared = await invokeLocal('todo:reorder', { projectId, ids: [] })
      assertTrue(cleared.updated >= 3, `清空手工排序应影响 3 条，实际 ${cleared.updated}`)
      return `已重排 ${res.updated} 条：${head.join(',')}；随后清空 ${cleared.updated} 条`
    })

    await step('提醒生成与未读数', async () => {
      const tick = await invokeLocal('reminder:tick', { force: true })
      const unread = await invokeLocal('reminder:unreadCount', {})
      const list = await invokeLocal('reminder:list', { status: 'all', page: 1, pageSize: 20 })
      assertTrue(list.total >= 0, '提醒列表读取失败')
      return `本次新增 ${tick.created} 条，未读 ${unread.unread} 条`
    })

    await step('全局搜索', async () => {
      const res = await invokeLocal('search:query', { keyword: projectName })
      assertTrue(res.projects.length >= 1, '按项目名搜索不到项目')
      assertTrue(res.elapsedMs < 3000, `搜索耗时异常：${res.elapsedMs}ms`)
      const fileHit = await invokeLocal('search:query', { keyword: '冒烟合同' })
      assertTrue(fileHit.files.length >= 1, '按文件名搜索不到归档文件')
      return `项目 ${res.projects.length} 条 / 文件 ${fileHit.files.length} 条（${fileHit.elapsedMs}ms）`
    })

    await step('资料齐全度矩阵', async () => {
      const matrix = await invokeLocal('report:readinessMatrix', {})
      assertTrue(matrix.groups.length >= 1, '矩阵分组为空')
      const group = matrix.groups[0]
      assertTrue(group.columns.length > 0, '矩阵列为空')
      assertTrue(group.rows.length >= 1, '矩阵行为空')
      const row = group.rows[0]
      assertTrue(Object.keys(row.cells).length === group.columns.length, '矩阵单元格数量应与列数一致')
      const hasFile = group.columns.find((column) => row.cells[column.key]?.state === 'has_file')
      assertTrue(Boolean(hasFile), '已归档文件所在分类应显示为「有文件」')
      const out = await invokeLocal('report:exportReadiness', {
        targetPath: join(workRoot, '齐全度矩阵.xlsx')
      })
      assertTrue(existsSync(out.path), `矩阵导出文件不存在：${out.path}`)
      assertTrue(out.sheets.length >= 1, '矩阵导出缺少工作表')
      return `${matrix.groups.length} 个类型 / ${matrix.projectCount} 个项目；导出 ${out.sheets.length} 个 Sheet（${(
        statSync(out.path).size / 1024
      ).toFixed(1)} KB）`
    })

    await step('仪表盘统计', async () => {
      const data = await invokeLocal('dashboard:get', {})
      assertTrue(data.counts.projectsActive >= 1, '进行中项目数应 >= 1')
      assertTrue(data.counts.filesTotal >= 1, '文件总数应 >= 1')
      assertTrue(data.counts.paymentsOutstandingAmount > 0, '未回款金额应大于 0')
      return `项目 ${data.counts.projectsActive} / 文件 ${data.counts.filesTotal} / 未回款 ${formatMoney(
        data.counts.paymentsOutstandingAmount
      )}`
    })

    await step('Excel 报表导出（5 张表）', async () => {
      const out = await invokeLocal('report:exportExcel', {
        kind: 'projects',
        kinds: ['projects', 'payments', 'todos', 'maintenance', 'documents'],
        saveAs: false,
        targetPath: join(workRoot, '报表导出.xlsx')
      })
      assertTrue(existsSync(out.path), `导出的文件不存在：${out.path}`)
      const size = statSync(out.path).size
      assertTrue(size > 0, '导出的 Excel 为空文件')
      assertTrue(out.sheets.length >= 5, `应有 5 个工作表，实际 ${out.sheets.length}`)
      return `${out.sheets.join('、')}（${(size / 1024).toFixed(1)} KB）`
    })

    await step('回收站删除与还原', async () => {
      // 必须在迁移包导入之前做：导入模式 new 会把项目根目录切到新目录，旧项目文件就不在当前根下了
      const del = await invokeLocal('file:delete', { projectId, fileIds: [fileId] })
      assertTrue(del.trashed === 1, `应删除 1 个文件，实际 ${del.trashed}`)
      const trash = await invokeLocal('trash:list', { kind: 'file' })
      assertTrue(trash.length >= 1, '回收站列表为空')
      const restored = await invokeLocal('trash:restore', { ids: [trash[0].id] })
      assertTrue(restored.restored >= 1, '还原失败')
      const absFile = join(projectRoot, projectRelDir, fileRelPath)
      assertTrue(existsSync(absFile), `还原后物理文件不存在：${absFile}`)
      const files = await invokeLocal('file:list', { projectId, pageSize: 200 })
      assertTrue(
        files.rows.some((row) => row.id === fileId),
        '还原后文件应重新出现在文档列表中（files.deleted_at 未清空）'
      )
      return `删除→回收站（${trash.length} 条）→还原成功（已回到文档列表）`
    })
    await step('数据库备份', async () => {
      const entry = await invokeLocal('backup:create', { reason: 'manual' })
      assertTrue(Boolean(entry.fileName), '备份文件名为空')
      const list = await invokeLocal('backup:list', {})
      assertTrue(list.length >= 1, '备份列表为空')
      assertTrue(existsSync(entry.path), `备份文件不存在：${entry.path}`)
      return `${entry.fileName}（${(entry.size / 1024).toFixed(1)} KB）`
    })

    await step('迁移包导出与导入', async () => {
      const exported = await invokeLocal('migration:export', { targetPath: join(workRoot, '迁移包.zip') })
      assertTrue(existsSync(exported.path), `迁移包不存在：${exported.path}`)
      assertTrue(exported.projects >= 1, '迁移包内项目数应 >= 1')
      const importRoot = join(workRoot, '导入目标')
      mkdirSync(importRoot, { recursive: true })
      const report = await invokeLocal('migration:import', {
        zipPath: exported.path,
        mode: 'new',
        newRoot: importRoot
      })
      assertTrue(report.projects >= 1, '导入后项目数应 >= 1')
      return `${(exported.size / 1024).toFixed(1)} KB，导入 ${report.projects} 个项目 / ${report.files} 个文件`
    })

    await step('每周复盘与导出', async () => {
      // 冒烟数据都产生在「今天」，因此显式传 weekStart 取本周；同时校验默认取「上一周」
      const review = await invokeLocal('report:weeklyReview', { weekStart: today() })
      const weekday = new Date(`${review.weekStart}T00:00:00`).getDay()
      assertTrue(weekday === 1, `周起始日应为周一，实际 ${review.weekStart}（周${weekday}）`)
      assertTrue(review.stats.completedCount >= 1, '本周完成数应 >= 1')
      assertTrue(review.stats.createdCount >= 1, '本周新增数应 >= 1')
      assertTrue(review.weekEnd > review.weekStart, '周结束日期应晚于起始日期')
      const previous = await invokeLocal('report:weeklyReview', {})
      assertTrue(
        diffDays(review.weekStart, previous.weekStart) === 7,
        `默认应取上一周：本周 ${review.weekStart}，默认 ${previous.weekStart}`
      )
      const out = await invokeLocal('report:exportWeeklyReview', {
        targetPath: join(workRoot, '每周复盘.xlsx')
      })
      assertTrue(existsSync(out.path), `周复盘导出文件不存在：${out.path}`)
      assertTrue(out.sheets.length >= 1, '周复盘导出缺少工作表')
      return `${review.weekStart}~${review.weekEnd}：新增 ${review.stats.createdCount} / 完成 ${review.stats.completedCount} / 逾期 ${review.stats.overdueCount}；导出 ${out.sheets.length} 个 Sheet`
    })


    await step('操作日志', async () => {
      const logs = await invokeLocal('log:list', { page: 1, pageSize: 100 })
      assertTrue(logs.total >= 5, `关键写操作应留有日志，实际 ${logs.total} 条`)
      const actions = new Set(logs.rows.map((r) => r.action))
      return `${logs.total} 条，动作：${Array.from(actions).slice(0, 8).join('、')}`
    })
  } catch {
    // 具体失败已打印，这里只决定退出码
  }

  const failed = results.filter((r) => !r.ok)
  const lines = results.map(
    (r) => `${r.ok ? 'PASS' : 'FAIL'}\t${r.name}\t${r.ms}ms\t${r.detail}`
  )
  const summary = [
    `ProjectM 冒烟测试  ${new Date().toISOString()}`,
    `数据目录：${paths.dataDir}`,
    `项目根目录：${projectRoot}`,
    `结果：${results.length - failed.length}/${results.length} 通过`,
    '',
    ...lines
  ].join('\n')
  console.log(`\n[smoke] ===== 冒烟结果 =====\n${summary}\n`)
  try {
    const reportPath = join(paths.dataDir, 'smoke-report.txt')
    writeFileSync(reportPath, summary, 'utf8')
    console.log(`[smoke] 报告已写入 ${reportPath}`)
  } catch (e) {
    console.warn('[smoke] 报告写入失败', e)
  }
  return failed.length === 0
}
