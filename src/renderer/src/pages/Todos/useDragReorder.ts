/**
 * 待办手工拖拽排序（v2）：原生 HTML5 拖放，不引入额外依赖。
 *
 * 用法：
 * ```tsx
 * const drag = useDragReorder(rows, (ids) => void saveOrder(ids))
 * <TodoItemRow drag={drag.propsOf(todo.id)} ... />
 * ```
 * - 只有「拖动」是从手柄发起，行内按钮/勾选框不受影响；
 * - 松开时把被拖动项移动到目标位置，回调完整 id 顺序，由后端写入 sort_order。
 */
import { useCallback, useState } from 'react'
import type { CSSProperties, DragEvent } from 'react'
import type { TodoItem } from '@shared/types/todo'

export interface TodoDragHandleProps {
  draggable: true
  onDragStart: (event: DragEvent<HTMLElement>) => void
  onDragEnd: (event: DragEvent<HTMLElement>) => void
  title: string
  style: CSSProperties
  'aria-label': string
}

export interface TodoDragRowProps {
  onDragOver: (event: DragEvent<HTMLElement>) => void
  onDragLeave: (event: DragEvent<HTMLElement>) => void
  onDrop: (event: DragEvent<HTMLElement>) => void
  style: CSSProperties
}

export interface TodoDragProps {
  handleProps: TodoDragHandleProps
  rowProps: TodoDragRowProps
  dragging: boolean
  over: boolean
}

export interface UseDragReorderResult {
  propsOf: (id: number) => TodoDragProps
  draggingId: number | null
}

/** 把 from 位置的元素移动到 to 位置，返回新顺序 */
function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list
  const next = [...list]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  return next
}

export function useDragReorder(todos: TodoItem[], onReorder: (ids: number[]) => void): UseDragReorderResult {
  const [draggingId, setDraggingId] = useState<number | null>(null)
  const [overId, setOverId] = useState<number | null>(null)

  const propsOf = useCallback(
    (id: number): TodoDragProps => {
      const index = todos.findIndex((item) => item.id === id)
      return {
        dragging: draggingId === id,
        over: overId === id && draggingId !== null && draggingId !== id,
        handleProps: {
          draggable: true,
          title: '按住拖动调整顺序',
          'aria-label': '拖动排序手柄',
          style: { cursor: 'grab' },
          onDragStart: (event: DragEvent<HTMLElement>) => {
            const data = event.dataTransfer
            data.effectAllowed = 'move'
            // 某些环境下不设置 data 不会触发 dragover
            data.setData('text/plain', String(id))
            setDraggingId(id)
          },
          onDragEnd: () => {
            setDraggingId(null)
            setOverId(null)
          }
        },
        rowProps: {
          style: {
            outline: draggingId === id ? '1px dashed #91caff' : undefined,
            background: draggingId === id ? '#f0f7ff' : undefined,
            boxShadow: overId === id && draggingId !== null ? 'inset 0 2px 0 #1677ff' : undefined,
            borderRadius: 4
          },
          onDragOver: (event: DragEvent<HTMLElement>) => {
            if (draggingId === null || draggingId === id) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
            if (overId !== id) setOverId(id)
          },
          onDragLeave: () => {
            if (overId === id) setOverId(null)
          },
          onDrop: (event: DragEvent<HTMLElement>) => {
            event.preventDefault()
            const from = draggingId
            setDraggingId(null)
            setOverId(null)
            if (from === null || from === id) return
            const fromIndex = todos.findIndex((item) => item.id === from)
            if (fromIndex < 0 || index < 0) return
            const next = moveItem(todos, fromIndex, index)
            onReorder(next.map((item) => item.id))
          }
        }
      }
    },
    [todos, draggingId, overId, onReorder]
  )

  return { propsOf, draggingId }
}

export default useDragReorder
