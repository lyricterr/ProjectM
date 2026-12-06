/**
 * 待办中心（05 U-06）：今日 / 四象限 / 全部 / 已完成。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Button,
  Card,
  Checkbox,
  Col,
  Empty,
  Input,
  Pagination,
  Row,
  Segmented,
  Select,
  Space,
  Spin,
  Tag,
  message
} from 'antd'
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import { useSearchParams } from 'react-router-dom'
import PageContainer from '@renderer/components/PageContainer'
import { call, callOr, onEvent } from '@renderer/lib/ipc'
import { TodoPriority, toOptions } from '@shared/enums'
import type { TodoItem, TodoListQuery, TodoTodayGroups } from '@shared/types/todo'
import { DATE_FMT, today as todayStr } from '@shared/utils/date'
import { TodoFormModal } from './TodoFormModal'
import { TodoItemRow, type SnoozeOption } from './TodoItemRow'
import { useDragReorder } from './useDragReorder'
import { useProjectOptions } from './useProjectOptions'

type ViewKey = 'today' | 'quadrant' | 'all' | 'done'

const PRIORITY_META: Array<{ key: TodoPriority; color: string; background: string }> = [
  { key: 'P0', color: '#cf1322', background: '#fff1f0' },
  { key: 'P1', color: '#d46b08', background: '#fff7e6' },
  { key: 'P2', color: '#0958d9', background: '#e6f4ff' },
  { key: 'P3', color: '#595959', background: '#fafafa' }
]

const VIEW_OPTIONS = [
  { label: '今日', value: 'today' },
  { label: '四象限', value: 'quadrant' },
  { label: '全部', value: 'all' },
  { label: '已完成', value: 'done' }
]

interface GroupSectionProps {
  title: string
  count: number
  danger?: boolean
  children: ReactNode
}

function GroupSection({ title, count, danger, children }: GroupSectionProps): JSX.Element {
  return (
    <div style={{ marginBottom: 18 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
        <span
          style={{
            width: 6,
            height: 14,
            borderRadius: 3,
            background: danger ? '#cf1322' : '#1677ff'
          }}
        />
        <span style={{ fontWeight: 600, color: danger ? '#cf1322' : undefined }}>{title}</span>
        <Tag color={danger ? 'red' : 'default'}>{count}</Tag>
      </div>
      {count === 0 ? <div style={{ color: '#bfbfbf', fontSize: 13 }}>暂无</div> : children}
    </div>
  )
}

export default function TodosPage(): JSX.Element {
  const [view, setView] = useState<ViewKey>('today')
  const [projectId, setProjectId] = useState<number | undefined>(undefined)
  const [priority, setPriority] = useState<TodoPriority | undefined>(undefined)
  const [keywordInput, setKeywordInput] = useState('')
  const [keyword, setKeyword] = useState('')
  const [overdueOnly, setOverdueOnly] = useState(false)
  const [sort, setSort] = useState<'default' | 'due' | 'priority' | 'created'>('default')
  const [page, setPage] = useState(1)
  const pageSize = 50

  const [todayGroups, setTodayGroups] = useState<TodoTodayGroups | null>(null)
  const [rows, setRows] = useState<TodoItem[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<TodoItem | null>(null)

  const { options: projectOptions } = useProjectOptions(true)
  const [searchParams, setSearchParams] = useSearchParams()

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true)
      try {
        if (view === 'today') {
          const data = await call('todo:today', {})
          setTodayGroups(data)
        } else {
          const query: TodoListQuery = {
            status: view === 'quadrant' ? 'open' : view === 'done' ? 'done' : 'all',
            projectId,
            priority,
            keyword: keyword || undefined,
            overdueOnly: overdueOnly || undefined,
            sort: sort === 'default' ? undefined : sort,
            page,
            pageSize: view === 'quadrant' ? 500 : pageSize
          }
          const data = await call('todo:list', query)
          setRows(data.rows)
          setTotal(data.total)
        }
      } catch {
        // call 已提示中文错误
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [view, projectId, priority, keyword, overdueOnly, sort, page]
  )

  useEffect(() => {
    void load()
  }, [load])

  useEffect(
    () =>
      onEvent('evt:data:changed', (payload) => {
        if (payload.domain === 'todo') void load(true)
      }),
    [load]
  )

  // 支持 /todos?new=1 与 /todos?todo=12 跳转
  useEffect(() => {
    const isNew = searchParams.get('new')
    const todoId = searchParams.get('todo')
    if (!isNew && !todoId) return
    setSearchParams({}, { replace: true })
    if (isNew === '1') {
      setEditing(null)
      setModalOpen(true)
    }
    if (todoId) {
      void (async () => {
        const data = await callOr(
          'todo:list',
          { status: 'all', page: 1, pageSize: 500 },
          { rows: [] as TodoItem[], total: 0, page: 1, pageSize: 500 }
        )
        const found = data.rows.find((item) => item.id === Number(todoId))
        if (found) {
          setEditing(found)
          setModalOpen(true)
        }
      })()
    }
  }, [searchParams, setSearchParams])

  const refresh = useCallback(() => {
    void load(true)
  }, [load])

  const handleToggle = async (todo: TodoItem): Promise<void> => {
    const nextStatus = todo.status === 'done' ? 'pending' : 'done'
    try {
      const result = await call('todo:setStatus', { id: todo.id, status: nextStatus })
      if (nextStatus === 'done') {
        if (result.nextTodo?.dueDate) {
          message.success(`已完成，已生成下一次：${result.nextTodo.dueDate}`)
        } else {
          message.success('已完成')
        }
      } else {
        message.success('已恢复为待办')
      }
      refresh()
    } catch {
      // call 已提示
    }
  }

  const handlePin = async (todo: TodoItem): Promise<void> => {
    try {
      await call('todo:pin', { id: todo.id, pinned: !todo.pinned })
      refresh()
    } catch {
      // call 已提示
    }
  }

  const handleSnooze = async (todo: TodoItem, option: SnoozeOption): Promise<void> => {
    const base = todo.dueDate && todo.dueDate >= todayStr() ? dayjs(todo.dueDate, DATE_FMT) : dayjs()
    const target =
      option === 'week'
        ? dayjs().add(1, 'week').startOf('week').add(1, 'day')
        : base.add(Number(option), 'day')
    try {
      await call('todo:update', { id: todo.id, patch: { dueDate: target.format(DATE_FMT) } })
      message.success(`已延期到 ${target.format(DATE_FMT)}`)
      refresh()
    } catch {
      // call 已提示
    }
  }

  const handleDelete = async (todo: TodoItem): Promise<void> => {
    try {
      await call('todo:delete', { id: todo.id })
      message.success('已删除到回收站')
      refresh()
    } catch {
      // call 已提示
    }
  }

  const openCreate = (): void => {
    setEditing(null)
    setModalOpen(true)
  }

  const openEdit = (todo: TodoItem): void => {
    setEditing(todo)
    setModalOpen(true)
  }

  const filterToday = useCallback(
    (items: TodoItem[]): TodoItem[] =>
      items.filter((item) => {
        if (projectId && item.projectId !== projectId) return false
        if (priority && item.priority !== priority) return false
        if (overdueOnly && !item.overdue) return false
        if (keyword) {
          const text = `${item.title}${item.detail ?? ''}`
          if (!text.includes(keyword)) return false
        }
        return true
      }),
    [projectId, priority, overdueOnly, keyword]
  )

  const todayView = useMemo(() => {
    if (!todayGroups) return null
    const overdue = filterToday(todayGroups.overdue)
    const today = filterToday(todayGroups.today)
    const upcoming = filterToday(todayGroups.upcoming)
    const used = new Set<number>([...overdue, ...today, ...upcoming].map((item) => item.id))
    const other = filterToday(todayGroups.pinned).filter((item) => !used.has(item.id))
    const all = [...overdue, ...today, ...upcoming, ...other]
    return { overdue, today, upcoming, other, total: all.length }
  }, [todayGroups, filterToday])

  const quadrant = useMemo(() => {
    const map = new Map<TodoPriority, TodoItem[]>([
      ['P0', []],
      ['P1', []],
      ['P2', []],
      ['P3', []]
    ])
    for (const item of rows) {
      map.get(item.priority)?.push(item)
    }
    return map
  }, [rows])

  // 手工拖拽排序（v2）：仅在「全部」+「默认排序」下有意义（其余排序由业务规则决定）
  const dragEnabled = view === 'all' && sort === 'default' && rows.length > 1

  const saveOrder = async (ids: number[]): Promise<void> => {
    try {
      await call('todo:reorder', { projectId, ids })
      message.success('顺序已保存')
      refresh()
    } catch {
      // call 已提示
    }
  }

  const drag = useDragReorder(rows, (ids) => void saveOrder(ids))

  const renderRow = (todo: TodoItem): JSX.Element => (
    <TodoItemRow
      key={todo.id}
      todo={todo}
      onToggle={(item) => void handleToggle(item)}
      onEdit={openEdit}
      onPin={(item) => void handlePin(item)}
      onSnooze={(item, option) => void handleSnooze(item, option)}
      onDelete={(item) => void handleDelete(item)}
      drag={dragEnabled ? drag.propsOf(todo.id) : undefined}
    />
  )

  const emptyText =
    view === 'done' ? '还没有完成记录' : view === 'today' ? '今天没有待办，享受一下' : '还没有待办'

  return (
    <PageContainer
      title="待办中心"
      subtitle={
        todayGroups
          ? `今日 ${todayGroups.total} 项待办，${todayGroups.overdue.length} 项逾期`
          : '按四象限与日期管理所有待办'
      }
      extra={
        <Space>
          <Button icon={<ReloadOutlined />} onClick={refresh}>
            刷新
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            新建待办
          </Button>
        </Space>
      }
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
        <Segmented
          value={view}
          options={VIEW_OPTIONS}
          onChange={(value) => {
            setView(value as ViewKey)
            setPage(1)
          }}
        />
        <Select
          allowClear
          showSearch
          optionFilterProp="label"
          placeholder="全部项目"
          style={{ width: 220 }}
          value={projectId}
          options={projectOptions.map((item) => ({ value: item.value, label: item.label }))}
          onChange={(value) => {
            setProjectId(value)
            setPage(1)
          }}
        />
        <Select
          allowClear
          placeholder="全部优先级"
          style={{ width: 150 }}
          value={priority}
          options={toOptions(TodoPriority)}
          onChange={(value) => {
            setPriority(value)
            setPage(1)
          }}
        />
        {view !== 'today' ? (
          <Select
            style={{ width: 150 }}
            value={sort}
            options={[
              { value: 'default', label: '默认排序' },
              { value: 'due', label: '按计划日期' },
              { value: 'priority', label: '按优先级' },
              { value: 'created', label: '按创建时间' }
            ]}
            onChange={(value) => {
              setSort(value)
              setPage(1)
            }}
          />
        ) : null}
        <Checkbox
          checked={overdueOnly}
          onChange={(event) => {
            setOverdueOnly(event.target.checked)
            setPage(1)
          }}
        >
          仅看逾期
        </Checkbox>
        <Input.Search
          allowClear
          placeholder="搜索标题或备注"
          style={{ width: 220 }}
          value={keywordInput}
          onChange={(event) => setKeywordInput(event.target.value)}
          onSearch={(value) => {
            setKeyword(value.trim())
            setPage(1)
          }}
        />
      </div>

      <Spin spinning={loading}>
        {view === 'today' ? (
          !todayView || todayView.total === 0 ? (
            <Empty description={emptyText}>
              <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
                新建待办
              </Button>
            </Empty>
          ) : (
            <Card size="small">
              <GroupSection title="逾期" count={todayView.overdue.length} danger>
                {todayView.overdue.map(renderRow)}
              </GroupSection>
              <GroupSection title="今日到期" count={todayView.today.length}>
                {todayView.today.map(renderRow)}
              </GroupSection>
              <GroupSection title="高优先级（3 天内）" count={todayView.upcoming.length}>
                {todayView.upcoming.map(renderRow)}
              </GroupSection>
              <GroupSection title="置顶 / 其他" count={todayView.other.length}>
                {todayView.other.map(renderRow)}
              </GroupSection>
            </Card>
          )
        ) : null}

        {view === 'quadrant' ? (
          rows.length === 0 ? (
            <Empty description={emptyText}>
              <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
                新建待办
              </Button>
            </Empty>
          ) : (
            <Row gutter={[16, 16]}>
              {PRIORITY_META.map((meta) => {
                const items = quadrant.get(meta.key) ?? []
                return (
                  <Col span={12} key={meta.key}>
                    <Card
                      size="small"
                      style={{ background: meta.background, borderColor: meta.color }}
                      title={
                        <Space>
                          <Tag color={meta.color}>{meta.key}</Tag>
                          <span>{TodoPriority[meta.key]}</span>
                          <Tag>{items.length}</Tag>
                        </Space>
                      }
                    >
                      {items.length === 0 ? (
                        <div style={{ color: '#bfbfbf' }}>暂无待办</div>
                      ) : (
                        <div style={{ maxHeight: 320, overflowY: 'auto' }}>{items.map(renderRow)}</div>
                      )}
                    </Card>
                  </Col>
                )
              })}
            </Row>
          )
        ) : null}

        {view === 'all' || view === 'done' ? (
          rows.length === 0 ? (
            <Empty description={emptyText}>
              {view === 'all' ? (
                <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
                  新建待办
                </Button>
              ) : null}
            </Empty>
          ) : (
            <Card size="small">
              {dragEnabled ? (
                <div style={{ fontSize: 12, color: '#8c8c8c', marginBottom: 4 }}>
                  拖动左侧手柄可调整顺序，松开后自动保存
                </div>
              ) : null}
              {rows.map(renderRow)}
              {total > pageSize ? (
                <div style={{ textAlign: 'right', marginTop: 12 }}>
                  <Pagination
                    current={page}
                    pageSize={pageSize}
                    total={total}
                    showSizeChanger={false}
                    showTotal={(count) => `共 ${count} 条`}
                    onChange={(next) => setPage(next)}
                  />
                </div>
              ) : null}
            </Card>
          )
        ) : null}
      </Spin>

      <TodoFormModal
        open={modalOpen}
        todo={editing}
        projects={projectOptions}
        onCancel={() => setModalOpen(false)}
        onSaved={() => {
          setModalOpen(false)
          refresh()
        }}
      />
    </PageContainer>
  )
}
