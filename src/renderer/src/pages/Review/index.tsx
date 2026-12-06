/**
 * 每周复盘（T5-07）：上一周完成了什么、还欠什么。
 *
 * 数据来自 `report:weeklyReview`（服务端把所选日期归一化到所在周周一），
 * 导出走 `report:exportWeeklyReview`（3 个工作表），成功后可直接打开所在文件夹。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Col,
  DatePicker,
  Empty,
  Row,
  Skeleton,
  Space,
  Statistic,
  Tabs,
  Table,
  Tag,
  Tooltip,
  message
} from 'antd'
import { ExportOutlined, FolderOpenOutlined, ReloadOutlined } from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import dayjs, { type Dayjs } from 'dayjs'
import { useNavigate } from 'react-router-dom'
import PageContainer from '@renderer/components/PageContainer'
import { call } from '@renderer/lib/ipc'
import { TodoPriority, TodoStatus } from '@shared/enums'
import type { ExportReportResult } from '@shared/types/dashboard'
import type { WeeklyReviewData, WeeklyReviewProjectRow, WeeklyReviewTodo } from '@shared/types/weekly'
import { DATE_FMT, formatDateTime } from '@shared/utils/date'
import { formatMoney } from '@shared/utils/money'

const PRIORITY_COLOR: Record<TodoPriority, string> = {
  P0: 'red',
  P1: 'orange',
  P2: 'blue',
  P3: 'default'
}

function priorityTag(priority: TodoPriority): JSX.Element {
  return <Tag color={PRIORITY_COLOR[priority]}>{priority}</Tag>
}

type TodoTableMode = 'completed' | 'open'

function todoColumns(
  mode: TodoTableMode,
  onOpen: (todo: WeeklyReviewTodo) => void
): ColumnsType<WeeklyReviewTodo> {
  const lastColumn: ColumnsType<WeeklyReviewTodo>[number] =
    mode === 'completed'
      ? {
          title: '完成时间',
          dataIndex: 'doneAt',
          width: 170,
          render: (value: string | null) => formatDateTime(value)
        }
      : {
          title: '逾期天数',
          dataIndex: 'overdueDays',
          width: 110,
          render: (value: number) =>
            value > 0 ? <span style={{ color: '#cf1322' }}>{`逾期 ${value} 天`}</span> : <span>—</span>
        }

  return [
    {
      title: '待办标题',
      dataIndex: 'title',
      ellipsis: true,
      render: (_value, record) => (
        <Tooltip title={record.title}>
          <a onClick={() => onOpen(record)}>{record.title}</a>
        </Tooltip>
      )
    },
    {
      title: '项目',
      dataIndex: 'projectName',
      width: 180,
      ellipsis: true,
      render: (value: string | null) => value ?? '—'
    },
    {
      title: '优先级',
      dataIndex: 'priority',
      width: 90,
      render: (value: TodoPriority) => priorityTag(value)
    },
    {
      title: '截止日期',
      dataIndex: 'dueDate',
      width: 120,
      render: (value: string | null) => value ?? '—'
    },
    lastColumn
  ]
}

type StatCard = { key: string; title: string; value: string | number; color?: string; hint?: string }

export default function ReviewPage(): JSX.Element {
  const navigate = useNavigate()
  const [weekPicker, setWeekPicker] = useState<Dayjs>(dayjs().subtract(7, 'day'))
  const [data, setData] = useState<WeeklyReviewData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exported, setExported] = useState<ExportReportResult | null>(null)

  const weekStartText = weekPicker.format(DATE_FMT)

  const load = useCallback(async (weekStart: string) => {
    setLoading(true)
    setError(null)
    try {
      const result = await call('report:weeklyReview', { weekStart })
      setData(result)
    } catch (e) {
      setError(e instanceof Error ? e.message : '复盘数据加载失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(weekStartText)
  }, [load, weekStartText])

  const handleExport = async (): Promise<void> => {
    setExporting(true)
    try {
      const result = await call('report:exportWeeklyReview', { weekStart: weekStartText })
      setExported(result)
      message.success(`已导出到 ${result.path}`)
    } catch (e) {
      message.error(e instanceof Error ? e.message : '导出失败，请稍后重试')
    } finally {
      setExporting(false)
    }
  }

  const openFolder = async (path: string): Promise<void> => {
    try {
      await call('report:openFolder', { path })
    } catch (e) {
      message.error(e instanceof Error ? e.message : '打开所在文件夹失败')
    }
  }

  const openTodo = (todo: WeeklyReviewTodo): void => {
    navigate(`/todos?todo=${todo.id}`)
  }

  const completedColumns = useMemo(() => todoColumns('completed', openTodo), [])
  const openColumns = useMemo(() => todoColumns('open', openTodo), [])

  const projectColumns: ColumnsType<WeeklyReviewProjectRow> = [
    {
      title: '项目',
      dataIndex: 'projectName',
      ellipsis: true,
      render: (value: string, record) => (
        <a onClick={() => navigate(`/projects/${record.projectId}`)}>{value}</a>
      )
    },
    {
      title: '完成',
      dataIndex: 'completed',
      width: 110,
      align: 'right'
    },
    {
      title: '未完成',
      dataIndex: 'open',
      width: 110,
      align: 'right'
    }
  ]

  const stats = data?.stats
  const statCards: StatCard[] = [
    { key: 'created', title: '上周新增', value: stats?.createdCount ?? 0 },
    { key: 'completed', title: '上周完成', value: stats?.completedCount ?? 0, color: '#16A34A' },
    {
      key: 'overdue',
      title: '上周到期未完成',
      value: stats?.overdueCount ?? 0,
      color: stats && stats.overdueCount > 0 ? '#E5484D' : undefined
    },
    {
      key: 'stillOverdue',
      title: '当前仍逾期',
      value: stats?.stillOverdueCount ?? 0,
      color: stats && stats.stillOverdueCount > 0 ? '#E5484D' : undefined
    },
    { key: 'open', title: '未完成总数', value: stats?.openCount ?? 0 },
    { key: 'stages', title: '完成里程碑', value: stats?.doneStageCount ?? 0 },
    {
      key: 'received',
      title: '上周回款',
      value: formatMoney(stats?.receivedAmount ?? 0),
      hint: `共 ${stats?.receivedPaymentCount ?? 0} 笔`
    }
  ]

  const isEmpty =
    data !== null &&
    data.completed.length === 0 &&
    data.unfinished.length === 0 &&
    data.overdue.length === 0

  const tablePagination = { pageSize: 10, hideOnSinglePage: true, showSizeChanger: false }

  const pendingContent = (): JSX.Element => {
    if (isEmpty) {
      return (
        <Empty
          style={{ padding: '32px 0' }}
          description={
            <Space direction="vertical" size={4}>
              <span>这一周没有待办记录</span>
              <span style={{ color: '#8c8c8c', fontSize: 12 }}>
                可选其他周查看，或去待办中心新建待办
              </span>
            </Space>
          }
        >
          <Button onClick={() => setWeekPicker(weekPicker.subtract(7, 'day'))}>换一周看看</Button>
        </Empty>
      )
    }
    return (
      <Tabs
        items={[
          {
            key: 'completed',
            label: `上周完成（${data?.completed.length ?? 0}）`,
            children: (
              <Table<WeeklyReviewTodo>
                rowKey="id"
                size="small"
                loading={loading}
                columns={completedColumns}
                dataSource={data?.completed ?? []}
                pagination={tablePagination}
                scroll={{ x: 760 }}
              />
            )
          },
          {
            key: 'unfinished',
            label: `上周未完成（${data?.unfinished.length ?? 0}）`,
            children: (
              <Table<WeeklyReviewTodo>
                rowKey="id"
                size="small"
                loading={loading}
                columns={openColumns}
                dataSource={data?.unfinished ?? []}
                pagination={tablePagination}
                scroll={{ x: 760 }}
                locale={{ emptyText: '这一周到期的待办都完成了' }}
              />
            )
          },
          {
            key: 'overdue',
            label: `仍逾期（${data?.overdue.length ?? 0}）`,
            children: (
              <Table<WeeklyReviewTodo>
                rowKey="id"
                size="small"
                loading={loading}
                columns={openColumns}
                dataSource={data?.overdue ?? []}
                pagination={tablePagination}
                scroll={{ x: 760 }}
                locale={{ emptyText: '当前没有逾期待办' }}
              />
            )
          }
        ]}
      />
    )
  }

  return (
    <PageContainer
      title="每周复盘"
      subtitle="回顾上一周：完成了什么、还欠什么"
      extra={
        <Space wrap>
          <DatePicker
            allowClear={false}
            value={weekPicker}
            onChange={(value) => {
              if (value) setWeekPicker(value)
            }}
            placeholder="选择周内任意一天"
            format="YYYY-MM-DD"
            style={{ width: 160 }}
          />
          <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load(weekStartText)}>
            刷新
          </Button>
          <Button
            type="primary"
            icon={<ExportOutlined />}
            loading={exporting}
            onClick={() => void handleExport()}
          >
            导出 Excel
          </Button>
        </Space>
      }
    >
      {error ? (
        <Alert
          type="error"
          showIcon
          message="复盘数据加载失败"
          description={error}
          action={
            <Button size="small" onClick={() => void load(weekStartText)}>
              重试
            </Button>
          }
          style={{ marginBottom: 16 }}
        />
      ) : null}

      {exported ? (
        <Alert
          type="success"
          showIcon
          style={{ marginBottom: 16 }}
          message={`已导出 ${exported.sheets.length} 个工作表（${exported.rows} 行）`}
          description={exported.path}
          action={
            <Button
              size="small"
              icon={<FolderOpenOutlined />}
              onClick={() => void openFolder(exported.path)}
            >
              打开所在文件夹
            </Button>
          }
          closable
          onClose={() => setExported(null)}
        />
      ) : null}

      <Row gutter={[16, 16]}>
        {statCards.map((card) => (
          <Col key={card.key} xs={24} sm={12} md={8} xl={6}>
            <Card size="small">
              <Statistic title={card.title} value={card.value} valueStyle={{ color: card.color }} />
              {card.hint ? <div style={{ color: '#8c8c8c', fontSize: 12 }}>{card.hint}</div> : null}
            </Card>
          </Col>
        ))}
      </Row>

      <div style={{ margin: '8px 0 12px', color: '#8c8c8c', fontSize: 12 }}>
        {data ? `复盘周期：${data.weekStart} ~ ${data.weekEnd}` : '正在加载复盘周期…'}
        {data && data.reminderGenerated ? <Tag style={{ marginLeft: 8 }}>已生成提醒</Tag> : null}
      </div>

      <Card
        title="待办明细"
        size="small"
        style={{ marginBottom: 16 }}
        extra={
          data ? (
            <span style={{ color: '#8c8c8c', fontSize: 12 }}>
              完成 {data.stats.completedCount} · 未完成 {data.unfinished.length} · 逾期{' '}
              {data.overdue.length}
            </span>
          ) : null
        }
      >
        {loading && !data ? <Skeleton active paragraph={{ rows: 8 }} /> : pendingContent()}
      </Card>

      <Card title="按项目汇总" size="small">
        {loading && !data ? (
          <Skeleton active paragraph={{ rows: 4 }} />
        ) : (
          <Table<WeeklyReviewProjectRow>
            rowKey="projectId"
            size="small"
            loading={loading}
            columns={projectColumns}
            dataSource={data?.byProject ?? []}
            pagination={false}
            scroll={{ x: 560 }}
            locale={{ emptyText: '这一周没有项目维度的记录' }}
          />
        )}
      </Card>

      <div style={{ marginTop: 12, color: '#8c8c8c', fontSize: 12 }}>
        状态口径：{TodoStatus.pending} / {TodoStatus.in_progress} 均计入未完成；已取消不计入统计。
      </div>
    </PageContainer>
  )
}
