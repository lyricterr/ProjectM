/**
 * IPC 通道与 ApiMap（04-技术方案 §4.1/§4.2）
 * 三端（main / preload / renderer）共用；新增通道只改这里 + 对应 domain ipc 文件。
 */
import type { ArchiveInput, ArchiveResult, CompletenessResult, CreateDirInput, DeleteFilesInput, DeleteFilesResult, DirNode, FileListItem, FileListQuery, FileVersionGroup, RegisterSourcesResult, RenameDirInput, ScanInput, ScanResult, TagUsageItem, UnindexedEntry, UpdateFileMetaInput } from './types/file'
import type { CreateMaintenanceInput, AddTicketInput, MaintenanceItem, MaintenanceListQuery, MaintenanceOverview, MaintenanceTicket, RenewMaintenanceInput, UpdateMaintenanceInput, UpdateTicketInput } from './types/maintenance'
import type { CreatePaymentInput, PaymentGlobalView, PaymentItem, PaymentListQuery, PaymentSummary, QuickPlanInput, ReceivePaymentInput, UpdatePaymentInput } from './types/payment'
import type { CreateProjectInput, CreateProjectResult, ProjectDetail, ProjectListItem, ProjectListQuery, ProjectRelocateResult, SetProjectStatusInput, UpdateProjectInput } from './types/project'
import type { CreateStageInput, SetStageStatusInput, SetStageStatusResult, StageItem, StageListResult, UpdateStageInput } from './types/stage'
import type { CreateTemplateNodeInput, CreateTypeInput, FillMissingResult, ProjectTypeItem, ReorderInput, TemplateListQuery, TemplateNode, TemplateSkeleton, UpdateTemplateNodeInput } from './types/template'
import type { CreateTodoInput, SetTodoStatusResult, TodoItem, TodoListQuery, TodoTodayGroups, UpdateTodoInput } from './types/todo'
import type { ReminderInboxQuery, ReminderInboxResult, ReminderTickResult } from './types/reminder'
import type { DashboardData, ExportReportResult, ExportReportsInput, SearchResultGroups } from './types/dashboard'
import type { AppInfo, AppSettings, BackupCreateInput, BackupEntry, BackupRestoreResult, CheckRootResult, CompleteWizardInput, ImportReport, LogQuery, MigrationExportInput, MigrationExportResult, MigrationImportInput, OperationLogItem, PurgeTrashResult, RestoreTrashResult, SettingsPatch, TrashEntry, TrashListQuery } from './types/settings'
import type { ReadinessMatrix, ReadinessMatrixQuery } from './types/readiness'
import type { ExportWeeklyReviewInput, WeeklyReviewData, WeeklyReviewQuery } from './types/weekly'
import type { IdName, PageResult, TagItem } from './types/common'

export const IPC_CHANNELS = {
  // 项目
  projectList: 'project:list',
  projectGet: 'project:get',
  projectCreate: 'project:create',
  projectUpdate: 'project:update',
  projectSetStatus: 'project:setStatus',
  projectArchive: 'project:archive',
  projectDelete: 'project:delete',
  projectRestore: 'project:restore',
  projectRelocate: 'project:relocate',
  // 文件
  fileList: 'file:list',
  fileListVersions: 'file:listVersions',
  fileRegisterSources: 'file:registerSources',
  fileArchive: 'file:archive',
  fileOpen: 'file:open',
  fileReveal: 'file:reveal',
  fileOpenTempDir: 'file:openTempDir',
  fileUpdateMeta: 'file:updateMeta',
  fileSetCurrent: 'file:setCurrent',
  fileDelete: 'file:delete',
  fileRelocate: 'file:relocate',
  fileIgnoreMissing: 'file:ignoreMissing',
  fileScan: 'file:scan',
  fileListUnindexed: 'file:listUnindexed',
  fileAcceptUnindexed: 'file:acceptUnindexed',
  fileCompleteness: 'file:completeness',
  // 标签库
  tagList: 'tag:list',
  tagCreate: 'tag:create',
  tagUpdate: 'tag:update',
  tagDelete: 'tag:delete',
  // 目录
  dirCreate: 'dir:create',
  dirRename: 'dir:rename',
  dirDelete: 'dir:delete',
  dirReorder: 'dir:reorder',
  dirTree: 'dir:tree',
  dirOpen: 'dir:open',
  // 里程碑
  stageList: 'stage:list',
  stageUpdate: 'stage:update',
  stageCreate: 'stage:create',
  stageDelete: 'stage:delete',
  stageReorder: 'stage:reorder',
  stageSetStatus: 'stage:setStatus',
  // 收款
  paymentList: 'payment:list',
  paymentSummary: 'payment:summary',
  paymentCreate: 'payment:create',
  paymentUpdate: 'payment:update',
  paymentDelete: 'payment:delete',
  paymentQuickNodes: 'payment:quickNodes',
  paymentReceive: 'payment:receive',
  paymentOverdue: 'payment:overdue',
  paymentUpcoming: 'payment:upcoming',
  paymentGlobalView: 'payment:globalView',
  // 维保
  maintenanceList: 'maintenance:list',
  maintenanceCurrent: 'maintenance:current',
  maintenanceCreate: 'maintenance:create',
  maintenanceUpdate: 'maintenance:update',
  maintenanceRenew: 'maintenance:renew',
  maintenanceDelete: 'maintenance:delete',
  maintenanceOverview: 'maintenance:overview',
  maintenanceUpcoming: 'maintenance:upcoming',
  maintenanceAddTicket: 'maintenance:addTicket',
  maintenanceListTickets: 'maintenance:listTickets',
  maintenanceUpdateTicket: 'maintenance:updateTicket',
  maintenanceDeleteTicket: 'maintenance:deleteTicket',
  // 待办
  todoToday: 'todo:today',
  todoList: 'todo:list',
  todoCreate: 'todo:create',
  todoUpdate: 'todo:update',
  todoSetStatus: 'todo:setStatus',
  todoPin: 'todo:pin',
  todoDelete: 'todo:delete',
  todoReorder: 'todo:reorder',
  // 模板
  templateList: 'template:list',
  templatePreviewSkeleton: 'template:previewSkeleton',
  templateCreate: 'template:create',
  templateUpdate: 'template:update',
  templateDelete: 'template:delete',
  templateClone: 'template:clone',
  templateFillMissing: 'template:fillMissing',
  templateReorder: 'template:reorder',
  templateListTypes: 'template:listTypes',
  templateCreateType: 'template:createType',
  templateUpdateType: 'template:updateType',
  templateDeleteType: 'template:deleteType',
  // 搜索
  searchQuery: 'search:query',
  // 仪表盘与报表
  dashboardGet: 'dashboard:get',
  reportExportExcel: 'report:exportExcel',
  reportOpenFolder: 'report:openFolder',
  reportReadinessMatrix: 'report:readinessMatrix',
  reportExportReadiness: 'report:exportReadiness',
  reportWeeklyReview: 'report:weeklyReview',
  reportExportWeeklyReview: 'report:exportWeeklyReview',
  // 提醒
  reminderList: 'reminder:list',
  reminderMarkRead: 'reminder:markRead',
  reminderMarkAllRead: 'reminder:markAllRead',
  reminderDismiss: 'reminder:dismiss',
  reminderUnreadCount: 'reminder:unreadCount',
  reminderTick: 'reminder:tick',
  // 备份与迁移
  backupList: 'backup:list',
  backupCreate: 'backup:create',
  backupRestore: 'backup:restore',
  backupOpenDir: 'backup:openDir',
  backupDelete: 'backup:delete',
  migrationExport: 'migration:export',
  migrationImport: 'migration:import',
  // 设置
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  settingsCheckRoot: 'settings:checkRoot',
  settingsCompleteWizard: 'settings:completeWizard',
  settingsSetProjectRoot: 'settings:setProjectRoot',
  // 日志
  logList: 'log:list',
  logExportCsv: 'log:exportCsv',
  logRenderer: 'log:renderer',
  // 回收站
  trashList: 'trash:list',
  trashRestore: 'trash:restore',
  trashPurge: 'trash:purge',
  trashEmpty: 'trash:empty',
  // 对话框与系统
  dialogPickFiles: 'dialog:pickFiles',
  dialogPickFolder: 'dialog:pickFolder',
  dialogPickSave: 'dialog:pickSave',
  appInfo: 'app:info',
  appQuit: 'app:quit',
  appMinimizeToTray: 'app:minimizeToTray',
  appWindowState: 'app:windowState',
  appMinimize: 'app:minimize',
  appToggleMaximize: 'app:toggleMaximize'
} as const

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS]

/** 每个通道的入参 / 返回类型（返回即 Result<T> 的 T） */
export interface ApiMap {
  'project:list': { req: ProjectListQuery; res: ProjectListItem[] }
  'project:get': { req: { id: number }; res: ProjectDetail }
  'project:create': { req: CreateProjectInput; res: CreateProjectResult }
  'project:update': { req: UpdateProjectInput; res: ProjectDetail }
  'project:setStatus': { req: SetProjectStatusInput; res: ProjectDetail }
  'project:archive': { req: { id: number; archived: boolean }; res: void }
  'project:delete': { req: { id: number }; res: void }
  'project:restore': { req: { id: number }; res: void }
  'project:relocate': { req: { id: number; newRelDir: string }; res: ProjectRelocateResult }

  'file:list': { req: FileListQuery; res: PageResult<FileListItem> }
  'file:listVersions': { req: { projectId: number; relDir: string; baseName: string }; res: FileVersionGroup }
  'file:registerSources': { req: { absPaths: string[] }; res: RegisterSourcesResult }
  'file:archive': { req: ArchiveInput; res: ArchiveResult }
  'file:open': { req: { projectId: number; fileId: number }; res: void }
  'file:reveal': { req: { projectId: number; fileId: number }; res: void }
  'file:openTempDir': { req: { projectId: number; fileId: number }; res: void }
  'file:updateMeta': { req: UpdateFileMetaInput; res: FileListItem }
  'file:setCurrent': { req: { projectId: number; fileId: number }; res: void }
  'file:delete': { req: DeleteFilesInput; res: DeleteFilesResult }
  'file:relocate': { req: { projectId: number; fileId: number; dirId: number | null }; res: FileListItem }
  'file:ignoreMissing': { req: { projectId: number; fileIds: number[] }; res: void }
  'file:scan': { req: ScanInput; res: ScanResult }
  'file:listUnindexed': { req: { projectId: number }; res: UnindexedEntry[] }
  'file:acceptUnindexed': { req: { projectId: number; relPaths: string[]; dirId: number | null }; res: { indexed: number } }
  'file:completeness': { req: { projectId: number }; res: CompletenessResult }

  'tag:list': { req: { keyword?: string }; res: TagUsageItem[] }
  'tag:create': { req: { name: string; color?: string | null }; res: TagItem }
  'tag:update': { req: { id: number; name?: string; color?: string | null }; res: TagItem }
  'tag:delete': { req: { id: number }; res: void }

  'dir:tree': { req: { projectId: number }; res: DirNode[] }
  'dir:create': { req: CreateDirInput; res: DirNode }
  'dir:rename': { req: RenameDirInput; res: DirNode }
  'dir:delete': { req: { projectId: number; dirId: number }; res: void }
  'dir:reorder': { req: { projectId: number; orderedIds: number[] }; res: void }
  'dir:open': { req: { projectId: number; dirId: number | null }; res: void }

  'stage:list': { req: { projectId: number }; res: StageListResult }
  'stage:update': { req: UpdateStageInput; res: StageItem }
  'stage:create': { req: CreateStageInput; res: StageItem }
  'stage:delete': { req: { projectId: number; stageId: number }; res: { progress: StageListResult['progress'] } }
  'stage:reorder': { req: { projectId: number; orderedIds: number[] }; res: StageItem[] }
  'stage:setStatus': { req: SetStageStatusInput; res: SetStageStatusResult }

  'payment:list': { req: PaymentListQuery; res: PageResult<PaymentItem> }
  'payment:summary': { req: { projectId?: number }; res: PaymentSummary }
  'payment:create': { req: CreatePaymentInput; res: PaymentItem }
  'payment:update': { req: UpdatePaymentInput; res: PaymentItem }
  'payment:delete': { req: { id: number }; res: void }
  'payment:quickNodes': { req: QuickPlanInput; res: PaymentItem[] }
  'payment:receive': { req: ReceivePaymentInput; res: PaymentItem }
  'payment:overdue': { req: Record<string, never>; res: PaymentItem[] }
  'payment:upcoming': { req: { days: number; projectId?: number }; res: PaymentItem[] }
  'payment:globalView': { req: { range: 30 | 60 | 90 }; res: PaymentGlobalView }

  'maintenance:list': { req: MaintenanceListQuery; res: MaintenanceItem[] }
  'maintenance:current': { req: { projectId: number }; res: MaintenanceItem | null }
  'maintenance:create': { req: CreateMaintenanceInput; res: MaintenanceItem }
  'maintenance:update': { req: UpdateMaintenanceInput; res: MaintenanceItem }
  'maintenance:renew': { req: RenewMaintenanceInput; res: MaintenanceItem }
  'maintenance:delete': { req: { id: number }; res: void }
  'maintenance:overview': { req: Record<string, never>; res: MaintenanceOverview }
  'maintenance:upcoming': { req: { days: number }; res: MaintenanceItem[] }
  'maintenance:addTicket': { req: AddTicketInput; res: MaintenanceTicket }
  'maintenance:listTickets': { req: { projectId: number; maintenanceId?: number }; res: MaintenanceTicket[] }
  'maintenance:updateTicket': { req: UpdateTicketInput; res: MaintenanceTicket }
  'maintenance:deleteTicket': { req: { id: number }; res: void }

  'todo:today': { req: Record<string, never>; res: TodoTodayGroups }
  'todo:list': { req: TodoListQuery; res: PageResult<TodoItem> }
  'todo:create': { req: CreateTodoInput; res: TodoItem }
  'todo:update': { req: UpdateTodoInput; res: TodoItem }
  'todo:setStatus': { req: { id: number; status: 'pending' | 'in_progress' | 'done' | 'cancelled' }; res: SetTodoStatusResult }
  'todo:pin': { req: { id: number; pinned: boolean }; res: TodoItem }
  'todo:delete': { req: { id: number }; res: void }
  'todo:reorder': { req: { projectId?: number | null; ids: number[] }; res: { updated: number } }

  'template:list': { req: TemplateListQuery; res: TemplateNode[] }
  'template:previewSkeleton': { req: { typeCode: string }; res: TemplateSkeleton }
  'template:create': { req: CreateTemplateNodeInput; res: TemplateNode }
  'template:update': { req: UpdateTemplateNodeInput; res: TemplateNode }
  'template:delete': { req: { id: number; kind: 'dir' | 'stage' }; res: void }
  'template:clone': { req: { typeCode: string; name: string }; res: ProjectTypeItem }
  'template:fillMissing': { req: { projectId: number }; res: FillMissingResult }
  'template:reorder': { req: ReorderInput; res: void }
  'template:listTypes': { req: Record<string, never>; res: ProjectTypeItem[] }
  'template:createType': { req: CreateTypeInput; res: ProjectTypeItem }
  'template:updateType': { req: { id: number; patch: Partial<{ name: string; description: string | null; seq: number }> }; res: ProjectTypeItem }
  'template:deleteType': { req: { id: number; fallbackToGeneric?: boolean }; res: void }

  'search:query': { req: { keyword: string; groups?: string[]; limit?: number }; res: SearchResultGroups }

  'dashboard:get': { req: Record<string, never>; res: DashboardData }
  'report:exportExcel': { req: ExportReportsInput; res: ExportReportResult }
  'report:openFolder': { req: { path?: string }; res: void }
  'report:readinessMatrix': { req: ReadinessMatrixQuery; res: ReadinessMatrix }
  'report:exportReadiness': { req: ReadinessMatrixQuery & { targetPath?: string }; res: ExportReportResult }
  'report:weeklyReview': { req: WeeklyReviewQuery; res: WeeklyReviewData }
  'report:exportWeeklyReview': { req: ExportWeeklyReviewInput; res: ExportReportResult }

  'reminder:list': { req: ReminderInboxQuery; res: ReminderInboxResult }
  'reminder:markRead': { req: { ids: number[] }; res: { updated: number } }
  'reminder:markAllRead': { req: Record<string, never>; res: { updated: number } }
  'reminder:dismiss': { req: { ids: number[] }; res: { updated: number } }
  'reminder:unreadCount': { req: Record<string, never>; res: { unread: number } }
  'reminder:tick': { req: { force?: boolean }; res: ReminderTickResult }

  'backup:list': { req: Record<string, never>; res: BackupEntry[] }
  'backup:create': { req: BackupCreateInput; res: BackupEntry }
  'backup:restore': { req: { fileName: string }; res: BackupRestoreResult }
  'backup:openDir': { req: Record<string, never>; res: void }
  'backup:delete': { req: { fileName: string }; res: void }
  'migration:export': { req: MigrationExportInput; res: MigrationExportResult }
  'migration:import': { req: MigrationImportInput; res: ImportReport }

  'settings:get': { req: Record<string, never>; res: AppSettings }
  'settings:update': { req: { patch: SettingsPatch }; res: AppSettings }
  'settings:checkRoot': { req: { path: string }; res: CheckRootResult }
  'settings:completeWizard': { req: CompleteWizardInput; res: AppSettings }
  'settings:setProjectRoot': { req: { path: string }; res: AppSettings }

  'log:list': { req: LogQuery; res: PageResult<OperationLogItem> }
  'log:exportCsv': { req: { from?: string; to?: string }; res: { path: string } }
  'log:renderer': { req: { level: 'error' | 'warn' | 'info'; message: string; stack?: string }; res: void }

  'trash:list': { req: TrashListQuery; res: TrashEntry[] }
  'trash:restore': { req: { ids: number[] }; res: RestoreTrashResult }
  'trash:purge': { req: { ids: number[] }; res: PurgeTrashResult }
  'trash:empty': { req: { olderThanDays?: number }; res: PurgeTrashResult }

  'dialog:pickFiles': { req: { filters?: Array<{ name: string; extensions: string[] }> }; res: RegisterSourcesResult }
  'dialog:pickFolder': { req: { title?: string }; res: { path: string } }
  'dialog:pickSave': { req: { title?: string; defaultName?: string; filters?: Array<{ name: string; extensions: string[] }> }; res: { path: string } }
  'app:info': { req: Record<string, never>; res: AppInfo }
  'app:quit': { req: Record<string, never>; res: void }
  'app:minimizeToTray': { req: Record<string, never>; res: void }
  'app:windowState': { req: Record<string, never>; res: { maximized: boolean } }
  'app:minimize': { req: Record<string, never>; res: void }
  'app:toggleMaximize': { req: Record<string, never>; res: { maximized: boolean } }
}

export type ApiChannel = keyof ApiMap
export type ApiReq<C extends ApiChannel> = ApiMap[C]['req']
export type ApiRes<C extends ApiChannel> = ApiMap[C]['res']

/** 主进程 → 渲染层事件通道 */
export const EVENT_CHANNELS = {
  archiveProgress: 'evt:file:archive-progress',
  scanProgress: 'evt:scan:progress',
  jobDone: 'evt:job:done',
  reminderNew: 'evt:reminder:new',
  trayUpdate: 'evt:tray:update',
  navGoto: 'evt:nav:goto',
  dataChanged: 'evt:data:changed',
  beforeQuit: 'evt:app:before-quit',
  windowState: 'evt:app:window-state'
} as const

export type EventChannel = (typeof EVENT_CHANNELS)[keyof typeof EVENT_CHANNELS]

export interface EventMap {
  'evt:file:archive-progress': { jobId: string; index: number; total: number; fileName: string; percent: number }
  'evt:scan:progress': { jobId: string; projectId: number; phase: 'walk' | 'hash' | 'diff'; scanned: number; total: number }
  'evt:job:done': { jobId: string; ok: boolean; result?: unknown; code?: string }
  'evt:reminder:new': { count: number; unread: number }
  'evt:tray:update': { todayCount: number; overdueCount: number; unread: number }
  'evt:nav:goto': { route: string; params?: Record<string, string | number> }
  'evt:data:changed': { domain: string; ids?: number[] }
  'evt:app:before-quit': { reason: string }
  'evt:app:window-state': { maximized: boolean; focused: boolean }
}

/** 所有允许的请求通道（preload 白名单） */
export const ALL_API_CHANNELS: string[] = Object.values(IPC_CHANNELS)
/** 所有允许的推送通道（preload 白名单） */
export const ALL_EVENT_CHANNELS: string[] = Object.values(EVENT_CHANNELS)

export type EventListener = <C extends EventChannel>(channel: C, cb: (payload: EventMap[C]) => void) => () => void
export type Unsubscribe = () => void

/** 渲染层使用的桥接接口（window.projectm） */
export interface ProjectmBridge {
  invoke<C extends ApiChannel>(channel: C, payload: ApiReq<C>): Promise<import('./types/result').Result<ApiRes<C>>>
  on<C extends EventChannel>(channel: C, cb: (payload: EventMap[C]) => void): Unsubscribe
  /** 由 preload 用 webUtils.getPathForFile 换取绝对路径（仅在拖拽落盘时使用） */
  getPathForFile(file: File): string
  platform: string
  versions: { app: string; electron: string; chrome: string; node: string }
}
