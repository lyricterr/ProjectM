/**
 * 回收站（05 U-13 / T6-07）：文件与记录统一列表、还原、彻底删除、清空。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Alert, Button, Empty, Modal, Space, Table, Tabs, Tag, Typography, message } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { DeleteOutlined, ReloadOutlined, UndoOutlined } from '@ant-design/icons'
import PageContainer from '@renderer/components/PageContainer'
import { call } from '@renderer/lib/ipc'
import type { TrashEntry } from '@shared/types/settings'
import { formatDateTime } from '@shared/utils/date'

const { Text } = Typography

const TABLE_LABELS: Record<string, string> = {
  projects: '项目',
  files: '文件',
  payments: '收款',
  todos: '待办',
  maintenances: '维保'
}

function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return '0 B'
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  if (size < 1024 * 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`
  return `${(size / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function recordType(entry: TrashEntry): string {
  if (!entry.payloadJson) return '记录'
  try {
    const parsed: unknown = JSON.parse(entry.payloadJson)
    if (parsed && typeof parsed === 'object' && 'table' in parsed) {
      const table = (parsed as { table?: unknown }).table
      if (typeof table === 'string') return TABLE_LABELS[table] ?? table
    }
  } catch {
    /* 忽略解析失败 */
  }
  return '记录'
}

export default function TrashPage(): JSX.Element {
  const [kind, setKind] = useState<'file' | 'record'>('file')
  const [entries, setEntries] = useState<TrashEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selectedKeys, setSelectedKeys] = useState<number[]>([])
  const [busy, setBusy] = useState(false)

  const load = useCallback(async (target: 'file' | 'record'): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const list = await call('trash:list', { kind: target })
      setEntries(list)
      setSelectedKeys([])
    } catch (e) {
      setError(e instanceof Error ? e.message : '回收站加载失败，请稍后重试')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(kind)
  }, [kind, load])

  const totalSize = useMemo(() => entries.reduce((sum, entry) => sum + (entry.size ?? 0), 0), [entries])

  const doRestore = (ids: number[]): void => {
    if (ids.length === 0) return
    Modal.confirm({
      title: '确认还原？',
      content: `将还原 ${ids.length} 项。若原位置存在同名文件，会自动重命名，不会覆盖现有文件。`,
      okText: '还原',
      cancelText: '取消',
      onOk: async () => {
        setBusy(true)
        try {
          const result = await call('trash:restore', { ids })
          if (result.failed.length > 0) {
            message.warning(`还原 ${result.restored} 项，失败 ${result.failed.length} 项：${result.failed[0]?.reason ?? ''}`)
          } else {
            message.success(`已还原 ${result.restored} 项`)
          }
          await load(kind)
        } catch {
          /* call 已提示错误 */
        } finally {
          setBusy(false)
        }
      }
    })
  }

  const doPurge = (ids: number[]): void => {
    if (ids.length === 0) return
    Modal.confirm({
      title: '确认彻底删除？',
      content: `将彻底删除 ${ids.length} 项，删除后无法恢复。`,
      okText: '彻底删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        setBusy(true)
        try {
          const result = await call('trash:purge', { ids })
          message.success(`已彻底删除 ${result.purged} 项，释放 ${formatBytes(result.freedBytes)}`)
          await load(kind)
        } catch {
          /* call 已提示错误 */
        } finally {
          setBusy(false)
        }
      }
    })
  }

  const doEmpty = (olderThanDays?: number): void => {
    const countText = olderThanDays ? `超过 ${olderThanDays} 天` : '全部'
    Modal.confirm({
      title: olderThanDays ? '清空过期回收站？' : '确认清空回收站？',
      content: `将彻底删除${countText}的回收站项目（当前列表 ${entries.length} 项），删除后无法恢复。`,
      okText: '清空',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        setBusy(true)
        try {
          const result = await call('trash:empty', olderThanDays ? { olderThanDays } : {})
          message.success(`已清空 ${result.purged} 项，释放 ${formatBytes(result.freedBytes)}`)
          await load(kind)
        } catch {
          /* call 已提示错误 */
        } finally {
          setBusy(false)
        }
      }
    })
  }

  const fileColumns: ColumnsType<TrashEntry> = [
    {
      title: '文件名',
      dataIndex: 'name',
      ellipsis: true,
      render: (value: string) => value || '—'
    },
    {
      title: '原路径',
      dataIndex: 'originalRelPath',
      ellipsis: true,
      render: (value: string | null) => <Text type="secondary">{value ?? '—'}</Text>
    },
    {
      title: '所属项目',
      dataIndex: 'projectName',
      width: 180,
      ellipsis: true,
      render: (value: string | null) => value ?? '—'
    },
    {
      title: '大小',
      dataIndex: 'size',
      width: 110,
      align: 'right',
      render: (value: number) => formatBytes(value)
    },
    {
      title: '删除时间',
      dataIndex: 'deletedAt',
      width: 170,
      render: (value: string) => formatDateTime(value)
    },
    {
      title: '操作',
      key: 'actions',
      width: 170,
      render: (_value, entry) => (
        <Space size={4}>
          <Button type="link" size="small" icon={<UndoOutlined />} disabled={busy} onClick={() => doRestore([entry.id])}>
            还原
          </Button>
          <Button type="link" size="small" danger icon={<DeleteOutlined />} disabled={busy} onClick={() => doPurge([entry.id])}>
            彻底删除
          </Button>
        </Space>
      )
    }
  ]

  const recordColumns: ColumnsType<TrashEntry> = [
    {
      title: '类型',
      key: 'recordType',
      width: 100,
      render: (_value, entry) => <Tag>{recordType(entry)}</Tag>
    },
    {
      title: '名称',
      dataIndex: 'name',
      ellipsis: true,
      render: (value: string) => value || '—'
    },
    {
      title: '所属项目',
      dataIndex: 'projectName',
      width: 200,
      ellipsis: true,
      render: (value: string | null) => value ?? '—'
    },
    {
      title: '删除时间',
      dataIndex: 'deletedAt',
      width: 170,
      render: (value: string) => formatDateTime(value)
    },
    {
      title: '操作',
      key: 'actions',
      width: 170,
      render: (_value, entry) => (
        <Space size={4}>
          <Button type="link" size="small" icon={<UndoOutlined />} disabled={busy} onClick={() => doRestore([entry.id])}>
            还原
          </Button>
          <Button type="link" size="small" danger icon={<DeleteOutlined />} disabled={busy} onClick={() => doPurge([entry.id])}>
            彻底删除
          </Button>
        </Space>
      )
    }
  ]

  return (
    <PageContainer
      title="回收站"
      subtitle={`当前回收站占用 ${formatBytes(totalSize)}，共 ${entries.length} 项（${kind === 'file' ? '文件' : '记录'}）`}
      extra={
        <Space>
          <Button icon={<ReloadOutlined />} onClick={() => void load(kind)} loading={loading}>
            刷新
          </Button>
          <Button onClick={() => doEmpty(90)} disabled={entries.length === 0 || busy}>
            清空超过 90 天
          </Button>
          <Button danger onClick={() => doEmpty()} disabled={entries.length === 0 || busy}>
            清空回收站
          </Button>
        </Space>
      }
    >
      {error !== null ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          message="回收站加载失败"
          description={error}
          action={
            <Button size="small" onClick={() => void load(kind)}>
              重试
            </Button>
          }
        />
      ) : null}

      <Tabs
        activeKey={kind}
        onChange={(key) => setKind(key as 'file' | 'record')}
        items={[
          { key: 'file', label: '文件' },
          { key: 'record', label: '记录' }
        ]}
      />

      {selectedKeys.length > 0 ? (
        <Alert
          style={{ marginBottom: 12 }}
          type="info"
          showIcon
          message={`已选择 ${selectedKeys.length} 项`}
          action={
            <Space>
              <Button size="small" disabled={busy} onClick={() => doRestore(selectedKeys)}>
                批量还原
              </Button>
              <Button size="small" danger disabled={busy} onClick={() => doPurge(selectedKeys)}>
                批量彻底删除
              </Button>
            </Space>
          }
        />
      ) : null}

      <Table<TrashEntry>
        rowKey="id"
        size="small"
        loading={loading}
        columns={kind === 'file' ? fileColumns : recordColumns}
        dataSource={entries}
        rowSelection={{
          selectedRowKeys: selectedKeys,
          onChange: (keys) => setSelectedKeys(keys as number[])
        }}
        locale={{
          emptyText: (
            <Empty
              style={{ padding: '48px 0', minHeight: 320 }}
              description={
                <div>
                  <div>回收站是空的</div>
                  <div style={{ color: '#8c8c8c', marginTop: 4 }}>删除的文件和记录会出现在这里，可随时还原</div>
                </div>
              }
            />
          )
        }}
        pagination={{
          defaultPageSize: 50,
          showSizeChanger: true,
          pageSizeOptions: [20, 50, 100, 200],
          showTotal: (total) => `共 ${total} 条`
        }}
      />
    </PageContainer>
  )
}
