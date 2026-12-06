/**
 * 项目详情 → 待办页签（props: { projectId, onChanged? }）。
 */
import { useCallback, useEffect, useState } from 'react'
import { Button, Card, Checkbox, Empty, Space, Spin, message } from 'antd'
import { PlusOutlined } from '@ant-design/icons'
import { call, onEvent } from '@renderer/lib/ipc'
import type { TodoItem } from '@shared/types/todo'
import dayjs from 'dayjs'
import { DATE_FMT, today as todayStr } from '@shared/utils/date'
import { TodoFormModal } from './TodoFormModal'
import { TodoItemRow, type SnoozeOption } from './TodoItemRow'
import { useDragReorder } from './useDragReorder'

export interface ProjectTodosPanelProps {
  projectId: number
  onChanged?: () => void
}

export default function ProjectTodosPanel({ projectId, onChanged }: ProjectTodosPanelProps): JSX.Element {
  const [rows, setRows] = useState<TodoItem[]>([])
  const [loading, setLoading] = useState(true)
  const [showDone, setShowDone] = useState(false)
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<TodoItem | null>(null)

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true)
      try {
        const data = await call('todo:list', {
          projectId,
          status: showDone ? 'all' : 'open',
          page: 1,
          pageSize: 200
        })
        setRows(data.rows)
      } catch {
        // call 已提示
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [projectId, showDone]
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

  const notifyChanged = (): void => {
    onChanged?.()
  }

  const saveOrder = async (ids: number[]): Promise<void> => {
    try {
      await call('todo:reorder', { projectId, ids })
      message.success('顺序已保存')
      void load(true)
    } catch {
      // call 已提示
    }
  }

  const drag = useDragReorder(rows, (ids) => void saveOrder(ids))

  const handleToggle = async (todo: TodoItem): Promise<void> => {
    try {
      const result = await call('todo:setStatus', {
        id: todo.id,
        status: todo.status === 'done' ? 'pending' : 'done'
      })
      if (result.nextTodo?.dueDate) {
        message.success(`已完成，已生成下一次：${result.nextTodo.dueDate}`)
      } else {
        message.success(todo.status === 'done' ? '已恢复为待办' : '已完成')
      }
      void load(true)
      notifyChanged()
    } catch {
      // call 已提示
    }
  }

  const handlePin = async (todo: TodoItem): Promise<void> => {
    try {
      await call('todo:pin', { id: todo.id, pinned: !todo.pinned })
      void load(true)
      notifyChanged()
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
      void load(true)
      notifyChanged()
    } catch {
      // call 已提示
    }
  }

  const handleDelete = async (todo: TodoItem): Promise<void> => {
    try {
      await call('todo:delete', { id: todo.id })
      message.success('已删除到回收站')
      void load(true)
      notifyChanged()
    } catch {
      // call 已提示
    }
  }

  return (
    <Card
      size="small"
      title={`待办（${rows.length}）`}
      extra={
        <Space>
          <Checkbox checked={showDone} onChange={(event) => setShowDone(event.target.checked)}>
            显示已完成
          </Checkbox>
          <Button
            type="primary"
            size="small"
            icon={<PlusOutlined />}
            onClick={() => {
              setEditing(null)
              setModalOpen(true)
            }}
          >
            新建
          </Button>
        </Space>
      }
    >
      <Spin spinning={loading}>
        {rows.length === 0 && !loading ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={showDone ? '该项目还没有待办' : '该项目没有未完成的待办'}
          >
            <Button
              type="primary"
              size="small"
              icon={<PlusOutlined />}
              onClick={() => {
                setEditing(null)
                setModalOpen(true)
              }}
            >
              新建待办
            </Button>
          </Empty>
        ) : (
          rows.map((todo) => (
            <TodoItemRow
              key={todo.id}
              todo={todo}
              onToggle={(item) => void handleToggle(item)}
              onEdit={(item) => {
                setEditing(item)
                setModalOpen(true)
              }}
              onPin={(item) => void handlePin(item)}
              onSnooze={(item, option) => void handleSnooze(item, option)}
              onDelete={(item) => void handleDelete(item)}
              drag={drag.propsOf(todo.id)}
            />
          ))
        )}
      </Spin>

      <TodoFormModal
        open={modalOpen}
        todo={editing}
        defaultProjectId={projectId}
        projects={[]}
        onCancel={() => setModalOpen(false)}
        onSaved={() => {
          setModalOpen(false)
          void load(true)
          notifyChanged()
        }}
      />
    </Card>
  )
}

export { ProjectTodosPanel }
