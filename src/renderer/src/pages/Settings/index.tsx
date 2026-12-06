/**
 * 设置（05 U-12 / T6-06）：分组表单 + 备份还原 + 迁移包 + 关于。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Empty,
  Input,
  InputNumber,
  Modal,
  Radio,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  TimePicker,
  Typography,
  message
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { FolderOpenOutlined, ReloadOutlined, SaveOutlined, UploadOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import { useSearchParams } from 'react-router-dom'
import PageContainer from '@renderer/components/PageContainer'
import { call, callOr } from '@renderer/lib/ipc'
import type { AppInfo, AppSettings, BackupEntry, ImportReport, SettingsPatch } from '@shared/types/settings'
import { formatDateTime } from '@shared/utils/date'
import type { Dayjs } from 'dayjs'

const { Text, Paragraph } = Typography

const ARCHIVE_OPTIONS = [
  { label: '移动进项目目录', value: 'move' },
  { label: '复制进项目目录', value: 'copy' }
]
const CONFLICT_OPTIONS = [
  { label: '保留两者（自动重命名）', value: 'keep_both' },
  { label: '覆盖同名文件', value: 'overwrite' },
  { label: '跳过同名文件', value: 'skip' }
]
const DELETE_OPTIONS = [
  { label: '删除到软件回收站', value: 'app_trash' },
  { label: '直接删除（不可恢复）', value: 'hard' }
]
const DENSITY_OPTIONS = [
  { label: '标准', value: 'default' },
  { label: '紧凑', value: 'middle' },
  { label: '更紧凑', value: 'small' }
]
const THEME_OPTIONS = [
  { label: '浅色', value: 'light' },
  { label: '深色（暂未开放）', value: 'dark', disabled: true }
]
const BACKUP_KEEP_OPTIONS = [
  { label: '7 份', value: 7 },
  { label: '14 份（推荐）', value: 14 },
  { label: '30 份', value: 30 },
  { label: '365 份', value: 365 }
]

const EDITABLE_KEYS = [
  'backupDir',
  'backupKeep',
  'remindEnabled',
  'dndStart',
  'dndEnd',
  'toastEnabled',
  'archiveMode',
  'conflictPolicy',
  'deleteMode',
  'scanOnOpen',
  'operationLogKeepDays',
  'theme',
  'listDensity'
] as const

function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return '0 B'
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  if (size < 1024 * 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`
  return `${(size / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function toTimeValue(value: string): Dayjs | null {
  if (!value) return null
  const parts = value.split(':')
  const hour = Number(parts[0])
  const minute = Number(parts[1])
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null
  return dayjs().hour(hour).minute(minute).second(0)
}

export default function SettingsPage(): JSX.Element {
  const [searchParams] = useSearchParams()
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [draft, setDraft] = useState<AppSettings | null>(null)
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [backups, setBackups] = useState<BackupEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [backupBusy, setBackupBusy] = useState(false)
  const [importing, setImporting] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [importMode, setImportMode] = useState<'overwrite' | 'new'>('overwrite')
  const [newRoot, setNewRoot] = useState('')
  const [importReport, setImportReport] = useState<ImportReport | null>(null)
  const [migrationPath, setMigrationPath] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const activeTab = searchParams.get('tab') === 'migrate' ? 'migrate' : searchParams.get('tab') === 'backup' ? 'backup' : 'general'
  const [tab, setTab] = useState(activeTab)

  useEffect(() => {
    setTab(activeTab)
  }, [activeTab])

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const config = await call('settings:get', {})
      setSettings(config)
      setDraft(config)
      let info: AppInfo | null = null
      try {
        info = await call('app:info', {}, { silent: true })
      } catch {
        info = null
      }
      setAppInfo(info)
      setBackups(await callOr('backup:list', {}, []))
    } catch (e) {
      setError(e instanceof Error ? e.message : '设置加载失败，请稍后重试')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const dirty = useMemo(() => {
    if (!settings || !draft) return false
    return EDITABLE_KEYS.some((key) => settings[key] !== draft[key])
  }, [settings, draft])

  const update = useCallback((patch: Partial<AppSettings>): void => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev))
  }, [])

  const save = useCallback(async (): Promise<void> => {
    if (!draft) return
    setSaving(true)
    try {
      const patch: SettingsPatch = {
        backupDir: draft.backupDir,
        backupKeep: draft.backupKeep,
        remindEnabled: draft.remindEnabled,
        dndStart: draft.dndStart,
        dndEnd: draft.dndEnd,
        toastEnabled: draft.toastEnabled,
        archiveMode: draft.archiveMode,
        conflictPolicy: draft.conflictPolicy,
        deleteMode: draft.deleteMode,
        scanOnOpen: draft.scanOnOpen,
        operationLogKeepDays: draft.operationLogKeepDays,
        theme: draft.theme,
        listDensity: draft.listDensity
      }
      const saved = await call('settings:update', { patch })
      setSettings(saved)
      setDraft(saved)
      message.success('设置已保存')
    } catch {
      /* call 已提示错误 */
    } finally {
      setSaving(false)
    }
  }, [draft])

  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        if (dirty) void save()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [dirty, save])

  const reloadBackups = useCallback(async (): Promise<void> => {
    setBackups(await callOr('backup:list', {}, []))
  }, [])

  const changeRoot = async (): Promise<void> => {
    try {
      const picked = await call('dialog:pickFolder', { title: '选择项目根目录' })
      if (!picked.path) return
      const check = await call('settings:checkRoot', { path: picked.path })
      const warnings = check.warnings ?? []
      Modal.confirm({
        title: '确认更改项目根目录？',
        content: (
          <div>
            <Paragraph style={{ marginBottom: 8 }}>
              新的项目根目录：<Text code>{picked.path}</Text>
            </Paragraph>
            {warnings.length > 0 ? (
              <Alert
                type="warning"
                showIcon
                message="注意事项"
                description={
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                }
              />
            ) : (
              <Paragraph type="secondary" style={{ marginBottom: 0 }}>
                更改后，全部项目的路径会按新根目录重算；请确保旧目录中的项目文件夹已手动迁移。
              </Paragraph>
            )}
          </div>
        ),
        okText: '确认更改',
        cancelText: '取消',
        onOk: async () => {
          const saved = await call('settings:setProjectRoot', { path: picked.path })
          setSettings(saved)
          setDraft(saved)
          message.success('项目根目录已更新')
        }
      })
      if (!check.ok) {
        message.warning(check.suggestion ?? '该目录存在问题，请谨慎使用')
      }
    } catch {
      /* call 已提示错误 */
    }
  }

  const changeBackupDir = async (): Promise<void> => {
    try {
      const picked = await call('dialog:pickFolder', { title: '选择备份目录' })
      if (!picked.path) return
      update({ backupDir: picked.path })
    } catch {
      /* call 已提示错误 */
    }
  }

  const createBackup = async (): Promise<void> => {
    setBackupBusy(true)
    try {
      const entry = await call('backup:create', { reason: 'manual' })
      message.success(`已创建备份：${entry.fileName}`)
      await reloadBackups()
    } catch {
      /* call 已提示错误 */
    } finally {
      setBackupBusy(false)
    }
  }

  const restoreBackup = (entry: BackupEntry): void => {
    Modal.confirm({
      title: '确认还原备份？',
      content: (
        <div>
          <Paragraph style={{ marginBottom: 8 }}>
            将使用 <Text code>{entry.fileName}</Text> 覆盖当前数据库。
          </Paragraph>
          <Paragraph type="warning" style={{ marginBottom: 0 }}>
            还原前会自动备份当前数据；还原完成后需要重启应用才能完全生效。
          </Paragraph>
        </div>
      ),
      okText: '确认还原',
      cancelText: '取消',
      onOk: async () => {
        try {
          const result = await call('backup:restore', { fileName: entry.fileName })
          await reloadBackups()
          Modal.success({
            title: '备份已还原',
            content: (
              <div>
                <Paragraph>已从 {entry.fileName} 还原，请尽快重启应用。</Paragraph>
                {result.preRestoreBackup ? (
                  <Paragraph type="secondary" style={{ marginBottom: 0 }}>
                    还原前的自动备份：{result.preRestoreBackup}
                  </Paragraph>
                ) : null}
              </div>
            )
          })
        } catch {
          /* call 已提示错误 */
        }
      }
    })
  }

  const deleteBackup = (entry: BackupEntry): void => {
    Modal.confirm({
      title: '确认删除备份？',
      content: `将删除备份文件 ${entry.fileName}，删除后无法恢复。`,
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        try {
          await call('backup:delete', { fileName: entry.fileName })
          message.success('备份已删除')
          await reloadBackups()
        } catch {
          /* call 已提示错误 */
        }
      }
    })
  }

  const openBackupDir = async (): Promise<void> => {
    try {
      await call('backup:openDir', {})
    } catch {
      /* call 已提示错误 */
    }
  }

  const exportMigration = async (): Promise<void> => {
    setExporting(true)
    try {
      const result = await call('migration:export', {})
      setMigrationPath(result.path)
      message.success(`迁移包已导出：${result.path}`)
    } catch {
      /* call 已提示错误；取消不提示 */
    } finally {
      setExporting(false)
    }
  }

  const pickNewRoot = async (): Promise<void> => {
    try {
      const picked = await call('dialog:pickFolder', { title: '选择迁移后的项目根目录' })
      if (picked.path) setNewRoot(picked.path)
    } catch {
      /* call 已提示错误 */
    }
  }

  const importMigration = async (): Promise<void> => {
    if (importMode === 'new' && !newRoot.trim()) {
      message.warning('请先选择新的项目根目录')
      return
    }
    Modal.confirm({
      title: '确认导入迁移包？',
      content: (
        <div>
          <Paragraph>导入会覆盖当前数据库，导入前会自动备份当前数据。</Paragraph>
          <Paragraph type="secondary" style={{ marginBottom: 0 }}>
            导入模式：{importMode === 'overwrite' ? '覆盖式导入' : '导入为新库'}
            {importMode === 'new' ? `（新根目录：${newRoot}）` : ''}
          </Paragraph>
        </div>
      ),
      okText: '选择迁移包并导入',
      cancelText: '取消',
      onOk: async () => {
        setImporting(true)
        try {
          const report = await call('migration:import', {
            zipPath: '',
            mode: importMode,
            newRoot: importMode === 'new' ? newRoot : undefined
          })
          setImportReport(report)
          message.success(`迁移包已导入：项目 ${report.projects} 个，文件 ${report.files} 个`)
          const [config] = await Promise.all([call('settings:get', {}), reloadBackups()])
          setSettings(config)
          setDraft(config)
        } catch {
          /* call 已提示错误 */
        } finally {
          setImporting(false)
        }
      }
    })
  }

  if (loading && !settings) {
    return (
      <PageContainer title="设置">
        <Card loading />
      </PageContainer>
    )
  }

  const backupColumns: ColumnsType<BackupEntry> = [
    {
      title: '备份时间',
      dataIndex: 'createdAt',
      width: 170,
      render: (value: string) => formatDateTime(value)
    },
    {
      title: '文件名',
      dataIndex: 'fileName',
      ellipsis: true
    },
    {
      title: '大小',
      dataIndex: 'size',
      width: 110,
      render: (value: number) => formatBytes(value)
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (value: string) =>
        value === 'success' ? <Tag color="green">成功</Tag> : <Tag color="red">失败</Tag>
    },
    {
      title: '备注',
      dataIndex: 'note',
      width: 140,
      ellipsis: true,
      render: (value: string | null) => value ?? '—'
    },
    {
      title: '操作',
      key: 'actions',
      width: 150,
      render: (_value, entry) => (
        <Space size={4}>
          <Button
            type="link"
            size="small"
            disabled={entry.status !== 'success'}
            onClick={() => restoreBackup(entry)}
          >
            还原
          </Button>
          <Button type="link" size="small" danger onClick={() => deleteBackup(entry)}>
            删除
          </Button>
        </Space>
      )
    }
  ]

  const latestBackup = backups.length > 0 ? backups[0] : null

  const generalPanel: ReactNode = draft ? (
    <Card title="常规">
      <Descriptions column={1} labelStyle={{ width: 140 }} contentStyle={{ maxWidth: 620 }}>
        <Descriptions.Item label="项目根目录">
          <Space direction="vertical" style={{ width: '100%' }} size={6}>
            <Text code>{draft.projectRoot || '（未设置）'}</Text>
            <Button size="small" onClick={() => void changeRoot()}>
              更改项目根目录
            </Button>
          </Space>
        </Descriptions.Item>
        <Descriptions.Item label="列表密度">
          <Select
            style={{ width: 220 }}
            value={draft.listDensity}
            options={DENSITY_OPTIONS}
            onChange={(value: string) => update({ listDensity: value as AppSettings['listDensity'] })}
          />
        </Descriptions.Item>
        <Descriptions.Item label="主题">
          <Select
            style={{ width: 220 }}
            value={draft.theme}
            options={THEME_OPTIONS}
            onChange={(value: string) => update({ theme: value as AppSettings['theme'] })}
          />
        </Descriptions.Item>
        <Descriptions.Item label="语言">
          <Select style={{ width: 220 }} value="zh-CN" disabled options={[{ label: '简体中文', value: 'zh-CN' }]} />
        </Descriptions.Item>
      </Descriptions>
    </Card>
  ) : null

  const archivePanel: ReactNode = draft ? (
    <Card title="文件与归档">
      <Descriptions column={1} labelStyle={{ width: 140 }}>
        <Descriptions.Item label="归档方式">
          <Radio.Group
            value={draft.archiveMode}
            options={ARCHIVE_OPTIONS}
            onChange={(event) => update({ archiveMode: event.target.value as AppSettings['archiveMode'] })}
          />
        </Descriptions.Item>
        <Descriptions.Item label="同名冲突">
          <Radio.Group
            value={draft.conflictPolicy}
            options={CONFLICT_OPTIONS}
            onChange={(event) => update({ conflictPolicy: event.target.value as AppSettings['conflictPolicy'] })}
          />
        </Descriptions.Item>
        <Descriptions.Item label="删除方式">
          <Radio.Group
            value={draft.deleteMode}
            options={DELETE_OPTIONS}
            onChange={(event) => update({ deleteMode: event.target.value as AppSettings['deleteMode'] })}
          />
        </Descriptions.Item>
        <Descriptions.Item label="打开项目时扫描缺失">
          <Switch checked={draft.scanOnOpen} onChange={(checked) => update({ scanOnOpen: checked })} />
        </Descriptions.Item>
      </Descriptions>
    </Card>
  ) : null

  const remindPanel: ReactNode = draft ? (
    <Card title="提醒">
      <Descriptions column={1} labelStyle={{ width: 140 }}>
        <Descriptions.Item label="提醒总开关">
          <Space>
            <Switch checked={draft.remindEnabled} onChange={(checked) => update({ remindEnabled: checked })} />
            <Text type="secondary">关闭后不再生成桌面提醒，已有提醒仍可在提醒中心查看</Text>
          </Space>
        </Descriptions.Item>
        <Descriptions.Item label="免打扰时段">
          <Space>
            <TimePicker
              value={toTimeValue(draft.dndStart)}
              format="HH:mm"
              minuteStep={5}
              allowClear={false}
              onChange={(time) => update({ dndStart: time ? time.format('HH:mm') : draft.dndStart })}
            />
            <Text>至</Text>
            <TimePicker
              value={toTimeValue(draft.dndEnd)}
              format="HH:mm"
              minuteStep={5}
              allowClear={false}
              onChange={(time) => update({ dndEnd: time ? time.format('HH:mm') : draft.dndEnd })}
            />
          </Space>
        </Descriptions.Item>
        <Descriptions.Item label="桌面通知">
          <Space>
            <Switch checked={draft.toastEnabled} onChange={(checked) => update({ toastEnabled: checked })} />
            <Text type="secondary">Windows 桌面通知与应用内 Toast</Text>
          </Space>
        </Descriptions.Item>
        <Descriptions.Item label="日志保留天数">
          <InputNumber
            min={1}
            max={3650}
            value={draft.operationLogKeepDays}
            onChange={(value) => update({ operationLogKeepDays: typeof value === 'number' ? value : 90 })}
          />
          <Text type="secondary" style={{ marginLeft: 8 }}>
            超过天数的操作日志会在启动时自动清理
          </Text>
        </Descriptions.Item>
      </Descriptions>
    </Card>
  ) : null

  const backupPanel: ReactNode = (
    <Card
      title="备份与还原"
      extra={
        <Space>
          <Button icon={<FolderOpenOutlined />} onClick={() => void openBackupDir()}>
            打开备份目录
          </Button>
          <Button type="primary" loading={backupBusy} onClick={() => void createBackup()}>
            立即备份
          </Button>
        </Space>
      }
    >
      <Descriptions column={1} labelStyle={{ width: 140 }} style={{ marginBottom: 12 }}>
        <Descriptions.Item label="备份目录">
          <Space>
            <Text code>{draft?.backupDir || '（默认数据目录/backups）'}</Text>
            <Button size="small" onClick={() => void changeBackupDir()}>
              更改
            </Button>
          </Space>
        </Descriptions.Item>
        <Descriptions.Item label="保留份数">
          <Select
            style={{ width: 200 }}
            value={draft?.backupKeep ?? 14}
            options={BACKUP_KEEP_OPTIONS}
            onChange={(value: number) => update({ backupKeep: value })}
          />
          <Text type="secondary" style={{ marginLeft: 8 }}>
            超出后自动删除最旧的备份
          </Text>
        </Descriptions.Item>
        <Descriptions.Item label="上次备份">
          {latestBackup ? (
            <Text>
              {formatDateTime(latestBackup.createdAt)} · {formatBytes(latestBackup.size)}（{latestBackup.fileName}）
            </Text>
          ) : (
            <Text type="secondary">还没有备份，建议立即创建一份</Text>
          )}
        </Descriptions.Item>
      </Descriptions>

      {backups.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有备份，点击右上角「立即备份」创建第一份">
          <Button type="primary" loading={backupBusy} onClick={() => void createBackup()}>
            立即备份
          </Button>
        </Empty>
      ) : (
        <Table<BackupEntry>
          rowKey="id"
          size="small"
          columns={backupColumns}
          dataSource={backups}
          pagination={false}
          scroll={{ y: 320 }}
        />
      )}
    </Card>
  )

  const migratePanel: ReactNode = (
    <Card title="迁移">
      <Paragraph type="secondary">
        迁移包包含数据库快照、设置与 manifest 清单，可在另一台电脑上整包恢复。导入前会自动备份当前数据。
      </Paragraph>
      <Space direction="vertical" style={{ width: '100%' }} size={16}>
        <Card size="small" title="导出迁移包">
          <Space>
            <Button type="primary" loading={exporting} onClick={() => void exportMigration()}>
              导出迁移包
            </Button>
            <Text type="secondary">导出为 zip，文件名带时间戳</Text>
          </Space>
          {migrationPath ? (
            <Alert
              style={{ marginTop: 12 }}
              type="success"
              showIcon
              message="迁移包已导出"
              description={<Text copyable>{migrationPath}</Text>}
              closable
              onClose={() => setMigrationPath(null)}
            />
          ) : null}
        </Card>

        <Card size="small" title="导入迁移包">
          <Space direction="vertical" style={{ width: '100%' }} size={12}>
            <Radio.Group
              value={importMode}
              onChange={(event) => setImportMode(event.target.value as 'overwrite' | 'new')}
            >
              <Radio value="overwrite">覆盖式导入（沿用迁移包中的项目根目录）</Radio>
              <Radio value="new">导入为新库（选择新的项目根目录）</Radio>
            </Radio.Group>
            {importMode === 'new' ? (
              <Space>
                <Input
                  style={{ width: 420 }}
                  value={newRoot}
                  placeholder="请选择新的项目根目录"
                  readOnly
                  onClick={() => void pickNewRoot()}
                />
                <Button icon={<FolderOpenOutlined />} onClick={() => void pickNewRoot()}>
                  选择目录
                </Button>
              </Space>
            ) : null}
            <Space>
              <Button
                type="primary"
                icon={<UploadOutlined />}
                loading={importing}
                disabled={importMode === 'new' && !newRoot.trim()}
                onClick={() => void importMigration()}
              >
                选择 zip 并导入
              </Button>
              <Text type="secondary">导入完成后建议重启应用</Text>
            </Space>
          </Space>
        </Card>

        {importReport ? (
          <Alert
            type={importReport.missing > 0 ? 'warning' : 'success'}
            showIcon
            message="导入结果"
            description={
              <div>
                <div>
                  项目 {importReport.projects} 个 · 文件 {importReport.files} 个 · 缺失 {importReport.missing} 个 ·
                  跳过 {importReport.skipped} 个
                </div>
                {importReport.warnings.length > 0 ? (
                  <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
                    {importReport.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            }
            closable
            onClose={() => setImportReport(null)}
          />
        ) : null}
      </Space>
    </Card>
  )

  const aboutPanel: ReactNode = (
    <Card title="关于">
      <Descriptions column={1} labelStyle={{ width: 140 }}>
        <Descriptions.Item label="软件版本">{appInfo?.version ?? '—'}</Descriptions.Item>
        <Descriptions.Item label="Electron 版本">{appInfo?.electronVersion ?? '—'}</Descriptions.Item>
        <Descriptions.Item label="数据版本">{appInfo?.schemaVersion ?? '—'}</Descriptions.Item>
        <Descriptions.Item label="数据目录">
          <Text copyable>{appInfo?.dataDir ?? '—'}</Text>
        </Descriptions.Item>
        <Descriptions.Item label="数据库文件">
          <Text copyable>{appInfo?.dbPath ?? '—'}</Text>
        </Descriptions.Item>
        <Descriptions.Item label="日志目录">
          <Text copyable>{appInfo?.logDir ?? '—'}</Text>
        </Descriptions.Item>
        <Descriptions.Item label="备份目录">
          <Text copyable>{settings?.backupDir ?? '—'}</Text>
        </Descriptions.Item>
        <Descriptions.Item label="运行模式">
          {appInfo ? <Tag color={appInfo.isGreen ? 'green' : 'blue'}>{appInfo.isGreen ? '绿色版' : '安装版'}</Tag> : '—'}
        </Descriptions.Item>
        <Descriptions.Item label="系统">{appInfo?.platform ?? '—'}</Descriptions.Item>
      </Descriptions>
      <Button icon={<ReloadOutlined />} onClick={() => void load()}>
        重新读取
      </Button>
    </Card>
  )

  return (
    <PageContainer
      title="设置"
      subtitle="所有设置保存在本机数据库；修改后点击底部「保存」生效。"
      extra={
        <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
          重新读取
        </Button>
      }
    >
      {error !== null ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          message="设置加载失败"
          description={error}
          action={
            <Button size="small" onClick={() => void load()}>
              重试
            </Button>
          }
        />
      ) : null}

      <Card>
        <Tabs
          activeKey={tab}
          onChange={(key) => setTab(key)}
          items={[
            { key: 'general', label: '常规', children: generalPanel },
            { key: 'archive', label: '文件与归档', children: archivePanel },
            { key: 'remind', label: '提醒', children: remindPanel },
            { key: 'backup', label: '备份与还原', children: backupPanel },
            { key: 'migrate', label: '迁移', children: migratePanel },
            { key: 'about', label: '关于', children: aboutPanel }
          ]}
        />
      </Card>

      {dirty ? (
        <div
          style={{
            position: 'sticky',
            bottom: 0,
            marginTop: 16,
            padding: '10px 16px',
            background: '#fff',
            borderTop: '1px solid #f0f0f0',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            boxShadow: '0 -2px 8px rgba(0,0,0,0.06)'
          }}
        >
          <Text type="warning">有未保存修改</Text>
          <Space>
            <Button onClick={() => setDraft(settings)} disabled={saving}>
              放弃
            </Button>
            <Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={() => void save()}>
              保存
            </Button>
          </Space>
        </div>
      ) : null}
    </PageContainer>
  )
}
