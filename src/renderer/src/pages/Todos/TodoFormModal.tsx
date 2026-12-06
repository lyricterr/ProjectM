/**
 * 新建 / 编辑待办弹窗（05 U-06）。
 */
import { useEffect, useState } from 'react'
import { DatePicker, Form, Input, Modal, Select, Switch, message } from 'antd'
import dayjs from 'dayjs'
import { call } from '@renderer/lib/ipc'
import { RepeatRule, TodoPriority, toOptions } from '@shared/enums'
import type { CreateTodoInput, TodoItem, UpdateTodoInput } from '@shared/types/todo'
import { DATE_FMT } from '@shared/utils/date'
import type { ProjectOption } from './useProjectOptions'

interface FormValues {
  projectId: number
  title: string
  priority: TodoPriority
  dueDate: dayjs.Dayjs | null
  repeatRule: RepeatRule
  repeatUntil: dayjs.Dayjs | null
  remindEnabled: boolean
  pinned: boolean
  detail?: string
}

export interface TodoFormModalProps {
  open: boolean
  /** 传入表示编辑，否则新建 */
  todo?: TodoItem | null
  /** 固定项目（项目详情页使用） */
  defaultProjectId?: number
  projects: ProjectOption[]
  onCancel: () => void
  onSaved: (todo: TodoItem, isNew: boolean) => void
}

export function TodoFormModal({
  open,
  todo,
  defaultProjectId,
  projects,
  onCancel,
  onSaved
}: TodoFormModalProps): JSX.Element {
  const [form] = Form.useForm<FormValues>()
  const [saving, setSaving] = useState(false)
  const editing = Boolean(todo)
  const lockedProject = defaultProjectId !== undefined

  useEffect(() => {
    if (!open) return
    if (todo) {
      form.setFieldsValue({
        projectId: todo.projectId,
        title: todo.title,
        priority: todo.priority,
        dueDate: todo.dueDate ? dayjs(todo.dueDate, DATE_FMT) : null,
        repeatRule: todo.repeatRule,
        repeatUntil: todo.repeatUntil ? dayjs(todo.repeatUntil, DATE_FMT) : null,
        remindEnabled: todo.remindEnabled,
        pinned: todo.pinned,
        detail: todo.detail ?? ''
      })
    } else {
      form.resetFields()
      form.setFieldsValue({
        projectId: defaultProjectId,
        priority: 'P3',
        repeatRule: 'none',
        remindEnabled: true,
        pinned: false,
        dueDate: null,
        repeatUntil: null
      })
    }
  }, [open, todo, defaultProjectId, form])

  const handleFinish = async (values: FormValues): Promise<void> => {
    const repeatRule = values.repeatRule ?? 'none'
    if (repeatRule !== 'none' && !values.dueDate) {
      message.error('重复待办需要设置计划日期')
      return
    }
    if (values.dueDate && values.repeatUntil && values.repeatUntil.isBefore(values.dueDate, 'day')) {
      message.error('重复截止日期不能早于计划日期')
      return
    }
    if (!editing && !values.projectId) {
      message.error('请选择所属项目')
      return
    }

    const payload = {
      projectId: defaultProjectId ?? values.projectId,
      title: values.title.trim(),
      detail: values.detail?.trim() ? values.detail.trim() : null,
      priority: values.priority,
      dueDate: values.dueDate ? values.dueDate.format(DATE_FMT) : null,
      repeatRule,
      repeatUntil: repeatRule !== 'none' && values.repeatUntil ? values.repeatUntil.format(DATE_FMT) : null,
      remindEnabled: values.remindEnabled,
      pinned: values.pinned
    }

    setSaving(true)
    try {
      if (todo) {
        const patch: UpdateTodoInput['patch'] = { ...payload }
        if (lockedProject) delete patch.projectId
        const saved = await call('todo:update', { id: todo.id, patch })
        message.success('待办已保存')
        onSaved(saved, false)
      } else {
        const input: CreateTodoInput = { ...payload }
        const saved = await call('todo:create', input)
        message.success('待办已创建')
        onSaved(saved, true)
      }
    } catch {
      // call 已弹出中文错误提示
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      title={editing ? '编辑待办' : '新建待办'}
      okText="保存"
      cancelText="取消"
      confirmLoading={saving}
      onOk={() => form.submit()}
      onCancel={onCancel}
      destroyOnClose
      forceRender
      width={560}
    >
      <Form form={form} layout="vertical" onFinish={handleFinish} preserve={false}>
        <Form.Item
          name="title"
          label="标题"
          rules={[
            { required: true, whitespace: true, message: '请输入待办标题' },
            { max: 200, message: '标题不能超过 200 个字符' }
          ]}
        >
          <Input placeholder="例如：整理竣工验收资料" maxLength={200} allowClear />
        </Form.Item>

        <Form.Item
          name="projectId"
          label="所属项目"
          rules={[{ required: !lockedProject, message: '请选择所属项目' }]}
        >
          <Select
            placeholder="请选择项目"
            showSearch
            optionFilterProp="label"
            disabled={lockedProject}
            options={projects.map((item) => ({ value: item.value, label: item.label }))}
          />
        </Form.Item>

        <Form.Item name="priority" label="优先级" rules={[{ required: true, message: '请选择优先级' }]}>
          <Select options={toOptions(TodoPriority)} />
        </Form.Item>

        <Form.Item name="dueDate" label="计划日期">
          <DatePicker
            style={{ width: '100%' }}
            format={DATE_FMT}
            placeholder="不设置则排在列表末尾"
            allowClear
          />
        </Form.Item>

        <Form.Item name="repeatRule" label="重复">
          <Select options={toOptions(RepeatRule)} />
        </Form.Item>

        <Form.Item noStyle shouldUpdate={(prev, next) => prev.repeatRule !== next.repeatRule}>
          {({ getFieldValue }) =>
            getFieldValue('repeatRule') !== 'none' ? (
              <Form.Item name="repeatUntil" label="重复截止日期">
                <DatePicker style={{ width: '100%' }} format={DATE_FMT} placeholder="不填则一直重复" allowClear />
              </Form.Item>
            ) : null
          }
        </Form.Item>

        <Form.Item name="detail" label="备注">
          <Input.TextArea rows={3} maxLength={2000} showCount placeholder="补充说明（可选）" />
        </Form.Item>

        <Form.Item name="remindEnabled" label="到期提醒" valuePropName="checked">
          <Switch checkedChildren="开启" unCheckedChildren="关闭" />
        </Form.Item>

        <Form.Item name="pinned" label="置顶" valuePropName="checked">
          <Switch checkedChildren="置顶" unCheckedChildren="普通" />
        </Form.Item>
      </Form>
    </Modal>
  )
}

export default TodoFormModal
