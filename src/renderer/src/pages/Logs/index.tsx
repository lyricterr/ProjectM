/**
 * 操作日志（05 U-14 / T6-05）：筛选、分页、详情抽屉、导出 CSV。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Drawer,
  Empty,
  Input,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  message
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { DownloadOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import type { Dayjs } from 'dayjs'
import PageContainer from '@renderer/components/PageContainer'
import { call } from '@renderer/lib/ipc'
import { LogEntityType } from '@shared/enums'
import type { OperationLogItem } from '@shared/types/settings'
import { formatDateTime } from '@shared/utils/date'

const { RangePicker } = DatePicker
const { Text, Paragraph } = Typography

const ENTITY_OPTIONS = [
  { label: '全部类型', value: '' },
  ...Object.entries(LogEntityType).map(([value, label]) => ({ label, value }))
]

const ACTION_LABEL: Record<string, string> = {
  'file.archive': '归档文件',
  'file.move': '移动文件',
  'file.rename': '重命名文件',
  'file.delete': '删除文件',
  'file.restore': '还原文件',
  'file.relocate': '重新定位文件',
  'file.tag': '文件标签变更',
  'project.create': '新建项目',
  'project.update': '修改项目',
  'project.archive': '归档项目',
  'project.delete': '删除项目',
  'project.restore': '还原项目',
  'project.status': '项目状态变更',
  'project.open': '打开项目',
  'payment.create': '新建收款节点',
  'payment.update': '修改收款节点',
  'payment.delete': '删除收款节点',
  'payment.receive': '登记回款',
  'payment.restore': '还原收款节点',
  'maintenance.create': '新建维保周期',
  'maintenance.update': '修改维保周期',
  'maintenance.renew': '续保',
  'maintenance.delete': '删除维保周期',
  'todo.create': '新建待办',
  'todo.update': '修改待办',
  'todo.done': '完成待办',
  'todo.status': '待办状态变更',
  'todo.delete': '删除待办',
  'todo.restore': '还原待办',
  'stage.create': '新增里程碑',
  'stage.update': '更新里程碑',
  'stage.delete': '删除里程碑',
  'template.create': '新建模板',
  'template.update': '修改模板',
  'template.delete': '删除模板',
  'settings.update': '修改设置',
  'backup.create': '创建备份',
  'backup.restore': '还原备份',
  'backup.delete': '删除备份',
  'migration.export': '导出迁移包',
  'migration.import': '导入迁移包',
  'report.export': '导出报表',
  'log.export': '导出操作日志',
  'trash.restore': '还原回收站',
  'trash.purge': '彻底删除回收站',
  'trash.empty': '清空回收站'
}

function actionLabel(action: string): string {
  return ACTION_LABEL[action] ?? action
}

function entityLabel(entityType: string): string {
  return LogEntityType[entityType as keyof typeof LogEntityType] ?? entityType
}

function prettyJson(raw: string | null): string {
  if (!raw) return '（无详情）'
  try {
    const parsed: unknown = JSON.parse(raw)
    return JSON.stringify(parsed, null, 2)
  } catch {
    return raw
  }
}

export default function LogsPage(): JSX.Element {
  const [range, setRange] = useState<[Dayjs, Dayjs]>([dayjs().subtract(6, 'day'), dayjs()])
  const [entityType, setEntityType] = useState('')
  const [keyword, setKeyword] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const [rows, setRows] = useState<OperationLogItem[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [current, setCurrent] = useState<OperationLogItem | null>(null)

  const from = range[0].format('YYYY-MM-DD')
  const to = range[1].format('YYYY-MM-DD')

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const result = await call('log:list', {
        from,
        to,
        actions: entityType ? [entityType] : undefined,
        keyword: keyword.trim() || undefined,
        page,
        pageSize
      })
      setRows(result.rows)
      setTotal(result.total)
    } catch (e) {
      setError(e instanceof Error ? e.message : '日志加载失败，请稍后重试')
    } finally {
      setLoading(false)
    }
  }, [from, to, entityType, keyword, page, pageSize])

  useEffect(() => {
    void load()
  }, [load])

  const exportCsv = async (): Promise<void> => {
    setExporting(true)
    try {
      const result = await call('log:exportCsv', { from, to })
      message.success(`已导出到 ${result.path}`)
    } catch {
      /* call 已提示错误；取消不提示 */
    } finally {
      setExporting(false)
    }
  }

  const columns: ColumnsType<OperationLogItem> = useMemo(
    () => [
      {
        title: '时间',
        dataIndex: 'ts',
        width: 170,
        render: (value: string) => formatDateTime(value)
      },
      {
        title: '类型',
        dataIndex: 'entityType',
        width: 100,
        render: (value: string) => <Tag>{entityLabel(value)}</Tag>
      },
      {
        title: '操作',
        dataIndex: 'action',
        width: 160,
        ellipsis: true,
        render: (value: string) => actionLabel(value)
      },
      {
        title: '摘要',
        dataIndex: 'summary',
        ellipsis: true,
        render: (value: string) => value || '—'
      },
      {
        title: '项目',
        dataIndex: 'projectName',
        width: 180,
        ellipsis: true,
        render: (value: string | null) => value ?? '—'
      },
      {
        title: '详情',
        key: 'detail',
        width: 80,
        render: (_value, record) => (
          <Button type="link" size="small" onClick={() => setCurrent(record)}>
            查看
          </Button>
        )
      }
    ],
    []
  )

  return (
    <PageContainer
      title="操作日志"
      subtitle="记录关键写操作，便于追溯；日志默认保留 90 天，可在设置中调整。"
      extra={
        <Space>
          <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
            刷新
          </Button>
          <Button icon={<DownloadOutlined />} loading={exporting} onClick={() => void exportCsv()}>
            导出 CSV
          </Button>
        </Space>
      }
    >
      <Card size="small" style={{ marginBottom: 16 }}>
        <Space wrap>
          <RangePicker
            value={range}
            allowClear={false}
            onChange={(dates) => {
              if (dates && dates[0] && dates[1]) {
                setRange([dates[0], dates[1]])
                setPage(1)
              }
            }}
          />
          <Select
            style={{ width: 150 }}
            value={entityType}
            options={ENTITY_OPTIONS}
            onChange={(value: string) => {
              setEntityType(value)
              setPage(1)
            }}
          />
          <Input
            allowClear
            style={{ width: 240 }}
            placeholder="搜索摘要 / 操作 / 详情"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            onPressEnter={() => {
              setPage(1)
              void load()
            }}
            suffix={<SearchOutlined style={{ color: '#bfbfbf' }} />}
          />
          <Button
            type="primary"
            onClick={() => {
              setPage(1)
              void load()
            }}
          >
            查询
          </Button>
        </Space>
      </Card>

      {error !== null ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          message="日志加载失败"
          description={error}
          action={
            <Button size="small" onClick={() => void load()}>
              重试
            </Button>
          }
        />
      ) : null}

      <Table<OperationLogItem>
        rowKey="id"
        size="small"
        loading={loading}
        columns={columns}
        dataSource={rows}
        locale={{
          emptyText: (
            <Empty
              style={{ padding: '48px 0', minHeight: 320 }}
              description={
                <div>
                  <div>所选时间段没有操作记录</div>
                  <div style={{ color: '#8c8c8c', marginTop: 4 }}>调整日期范围或筛选条件后再试</div>
                </div>
              }
            />
          )
        }}
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: true,
          pageSizeOptions: [20, 50, 100, 200],
          showTotal: (count) => `共 ${count} 条`,
          onChange: (nextPage, nextSize) => {
            setPage(nextPage)
            setPageSize(nextSize)
          }
        }}
      />

      <Drawer title="日志详情" width={480} open={current !== null} onClose={() => setCurrent(null)} destroyOnClose>
        {current ? (
          <div>
            <Paragraph>
              <Text strong>时间：</Text>
              {formatDateTime(current.ts)}
            </Paragraph>
            <Paragraph>
              <Text strong>类型：</Text>
              <Tag>{entityLabel(current.entityType)}</Tag>
            </Paragraph>
            <Paragraph>
              <Text strong>操作：</Text>
              {actionLabel(current.action)}
            </Paragraph>
            <Paragraph>
              <Text strong>项目：</Text>
              {current.projectName ?? '—'}
            </Paragraph>
            <Paragraph>
              <Text strong>对象 ID：</Text>
              {current.entityId ?? '—'}
            </Paragraph>
            <Paragraph>
              <Text strong>摘要：</Text>
              {current.summary || '—'}
            </Paragraph>
            <Paragraph strong style={{ marginBottom: 4 }}>
              详情
            </Paragraph>
            <pre
              style={{
                background: '#fafafa',
                border: '1px solid #f0f0f0',
                borderRadius: 6,
                padding: 12,
                maxHeight: 360,
                overflow: 'auto',
                fontSize: 12,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-all'
              }}
            >
              {prettyJson(current.detailJson)}
            </pre>
          </div>
        ) : null}
      </Drawer>
    </PageContainer>
  )
}
