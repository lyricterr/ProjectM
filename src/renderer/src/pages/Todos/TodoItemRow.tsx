/**
 * 待办行（列表 / 四象限 / 今日分组 / 项目详情共用）。
 */
import { Button, Checkbox, Dropdown, Popconfirm, Space, Tag, Tooltip } from 'antd'
import {
  ClockCircleOutlined,
  DeleteOutlined,
  HolderOutlined,
  EditOutlined,
  StarFilled,
  StarOutlined,
  SyncOutlined
} from '@ant-design/icons'
import { RepeatRule, TodoPriority } from '@shared/enums'
import type { TodoItem } from '@shared/types/todo'
import type { TodoDragProps } from './useDragReorder'

const PRIORITY_COLOR: Record<TodoPriority, string> = {
  P0: 'red',
  P1: 'orange',
  P2: 'blue',
  P3: 'default'
}

export type SnoozeOption = '1' | '3' | 'week'

export interface TodoItemRowProps {
  todo: TodoItem
  onToggle: (todo: TodoItem) => void
  onEdit: (todo: TodoItem) => void
  onPin: (todo: TodoItem) => void
  onSnooze: (todo: TodoItem, option: SnoozeOption) => void
  onDelete: (todo: TodoItem) => void
  /** 手工拖拽排序（v2）：不传则不显示拖动手柄 */
  drag?: TodoDragProps
}

export function TodoItemRow({
  todo,
  onToggle,
  onEdit,
  onPin,
  onSnooze,
  onDelete,
  drag
}: TodoItemRowProps): JSX.Element {
  const done = todo.status === 'done'
  const title = todo.title.length > 60 ? `${todo.title.slice(0, 60)}…` : todo.title
  const dueColor = todo.overdue && !done ? '#cf1322' : undefined

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 8,
        padding: '8px 4px',
        borderBottom: '1px solid #f0f0f0',
        opacity: done ? 0.72 : 1,
        ...drag?.rowProps.style
      }}
      onDragOver={drag?.rowProps.onDragOver}
      onDragLeave={drag?.rowProps.onDragLeave}
      onDrop={drag?.rowProps.onDrop}
    >
      {drag ? (
        <Tooltip title="按住拖动可调整顺序">
          <HolderOutlined
            {...drag.handleProps}
            style={{
              ...drag.handleProps.style,
              marginTop: 5,
              color: '#bfbfbf',
              fontSize: 14
            }}
          />
        </Tooltip>
      ) : null}
      <Checkbox
        checked={done}
        onChange={() => onToggle(todo)}
        aria-label={done ? '标记为未完成' : '标记为已完成'}
        style={{ marginTop: 3 }}
      />
      <div style={{ flex: 1, minWidth: 0 }}>
        <Space size={6} wrap>
          <span
            role="button"
            tabIndex={0}
            onClick={() => onEdit(todo)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') onEdit(todo)
            }}
            style={{
              fontWeight: 500,
              cursor: 'pointer',
              textDecoration: done ? 'line-through' : undefined,
              color: todo.overdue && !done ? '#cf1322' : undefined
            }}
            title={todo.title}
          >
            {title}
          </span>
          <Tag color={PRIORITY_COLOR[todo.priority]}>{todo.priority}</Tag>
          {todo.projectArchived ? <Tag>已归档</Tag> : null}
          {todo.repeatRule !== 'none' ? (
            <Tooltip title={`重复：${RepeatRule[todo.repeatRule]}`}>
              <SyncOutlined style={{ color: '#8c8c8c' }} />
            </Tooltip>
          ) : null}
          {todo.pinned ? <StarFilled style={{ color: '#faad14' }} /> : null}
          {todo.status === 'in_progress' ? <Tag color="processing">进行中</Tag> : null}
        </Space>
        <div style={{ fontSize: 12, color: '#8c8c8c', marginTop: 2 }}>
          <span>{todo.projectName ?? '未知项目'}</span>
          <span> · </span>
          {todo.dueDate ? (
            <span style={{ color: dueColor }}>
              {todo.dueDate}
              {todo.overdue && !done ? `（逾期 ${todo.overdueDays} 天）` : ''}
            </span>
          ) : (
            <span style={{ color: '#bfbfbf' }}>未设置</span>
          )}
        </div>
      </div>
      <Space size={0}>
        <Tooltip title={todo.pinned ? '取消置顶' : '置顶'}>
          <Button
            type="text"
            size="small"
            icon={todo.pinned ? <StarFilled style={{ color: '#faad14' }} /> : <StarOutlined />}
            onClick={() => onPin(todo)}
          />
        </Tooltip>
        {!done ? (
          <Dropdown
            menu={{
              items: [
                { key: '1', label: '延期 1 天' },
                { key: '3', label: '延期 3 天' },
                { key: 'week', label: '延期到下周' }
              ],
              onClick: ({ key }) => onSnooze(todo, key as SnoozeOption)
            }}
            trigger={['click']}
          >
            <Tooltip title="延期">
              <Button type="text" size="small" icon={<ClockCircleOutlined />} />
            </Tooltip>
          </Dropdown>
        ) : null}
        <Tooltip title="编辑">
          <Button type="text" size="small" icon={<EditOutlined />} onClick={() => onEdit(todo)} />
        </Tooltip>
        <Popconfirm
          title="删除待办"
          description="删除后可在回收站恢复，确定删除？"
          okText="删除"
          cancelText="取消"
          okButtonProps={{ danger: true }}
          onConfirm={() => onDelete(todo)}
        >
          <Button type="text" size="small" danger icon={<DeleteOutlined />} />
        </Popconfirm>
      </Space>
    </div>
  )
}

export default TodoItemRow
