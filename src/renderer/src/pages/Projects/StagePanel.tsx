/**
 * 项目详情 → 里程碑页签：看板 / 列表切换、状态切换、增删改、排序、按模板补齐。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Empty,
  Form,
  Input,
  List,
  Modal,
  Popconfirm,
  Segmented,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  message
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import dayjs, { type Dayjs } from 'dayjs'
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  CheckOutlined,
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  SyncOutlined,
  ThunderboltOutlined
} from '@ant-design/icons'
import { call } from '@renderer/lib/ipc'
import { StageStatus, toOptions } from '@shared/enums'
import type { ProgressInfo } from '@shared/types/common'
import type { StageItem } from '@shared/types/stage'
import type { FillMissingResult } from '@shared/types/template'
import { DATE_FMT, formatDate, today } from '@shared/utils/date'

interface StagePanelProps {
  projectId: number
  onChanged?: () => void
}

interface StageFormValues {
  name: string
  plannedDate?: Dayjs
  note?: string
}

interface DoneFormValues {
  actualDate: Dayjs
}

const BOARD_COLUMNS: Array<{ status: StageStatus; title: string; color: string }> = [
  { status: 'pending', title: '未开始', color: 'default' },
  { status: 'in_progress', title: '进行中', color: 'blue' },
  { status: 'done', title: '已完成', color: 'green' },
  { status: 'skipped', title: '已跳过', color: 'default' }
]

export default function StagePanel({ projectId, onChanged }: StagePanelProps): JSX.Element {
  const [stages, setStages] = useState<StageItem[]>([])
  const [progress, setProgress] = useState<ProgressInfo | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [view, setView] = useState<'board' | 'list'>('board')
  const [editing, setEditing] = useState<StageItem | null>(null)
  const [creating, setCreating] = useState(false)
  const [doneTarget, setDoneTarget] = useState<StageItem | null>(null)
  const [saving, setSaving] = useState(false)
  const [form] = Form.useForm<StageFormValues>()
  const [doneForm] = Form.useForm<DoneFormValues>()

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const result = await call('stage:list', { projectId }, { silent: true })
      setStages(result.stages)
      setProgress(result.progress)
    } catch (err) {
      setError(err instanceof Error ? err.message : '里程碑加载失败')
      setStages([])
      setProgress(null)
    } finally {
      setLoading(false)
    }
  }, [projectId])

  useEffect(() => {
    void load()
  }, [load])

  const notify = (): void => {
    onChanged?.()
  }

  const openCreate = (): void => {
    form.resetFields()
    setCreating(true)
  }

  const openEdit = (stage: StageItem): void => {
    form.setFieldsValue({
      name: stage.name,
      plannedDate: stage.plannedDate ? dayjs(stage.plannedDate) : undefined,
      note: stage.note ?? undefined
    })
    setEditing(stage)
  }

  const submitForm = async (): Promise<void> => {
    try {
      const values = await form.validateFields()
      const plannedDate = values.plannedDate ? values.plannedDate.format(DATE_FMT) : null
      setSaving(true)
      if (editing) {
        await call('stage:update', {
          projectId,
          stageId: editing.id,
          patch: { name: values.name.trim(), plannedDate, note: values.note?.trim() || null }
        })
        message.success('里程碑已更新')
        setEditing(null)
      } else {
        await call('stage:create', {
          projectId,
          name: values.name.trim(),
          plannedDate
        })
        message.success('里程碑已创建')
        setCreating(false)
      }
      await load()
      notify()
    } catch {
      /* 已提示 */
    } finally {
      setSaving(false)
    }
  }

  const updateStatus = async (stage: StageItem, status: StageStatus, actualDate?: string): Promise<void> => {
    try {
      await call('stage:setStatus', { projectId, stageId: stage.id, status, actualDate })
      await load()
      notify()
    } catch {
      /* 已提示 */
    }
  }

  const requestStatus = (stage: StageItem, status: StageStatus): void => {
    if (status === 'done') {
      doneForm.setFieldsValue({ actualDate: dayjs(today()) })
      setDoneTarget(stage)
      return
    }
    void updateStatus(stage, status)
  }

  const submitDone = async (): Promise<void> => {
    if (!doneTarget) return
    try {
      const values = await doneForm.validateFields()
      setSaving(true)
      await call('stage:setStatus', {
        projectId,
        stageId: doneTarget.id,
        status: 'done',
        actualDate: values.actualDate.format(DATE_FMT)
      })
      message.success('里程碑已完成')
      setDoneTarget(null)
      await load()
      notify()
    } catch {
      /* 已提示 */
    } finally {
      setSaving(false)
    }
  }

  const removeStage = async (stage: StageItem): Promise<void> => {
    try {
      await call('stage:delete', { projectId, stageId: stage.id })
      message.success('里程碑已删除')
      await load()
      notify()
    } catch {
      /* 已提示 */
    }
  }

  const move = async (index: number, delta: number): Promise<void> => {
    const target = index + delta
    if (target < 0 || target >= stages.length) return
    const ordered = stages.map((item) => item.id)
    const [moved] = ordered.splice(index, 1)
    ordered.splice(target, 0, moved)
    try {
      await call('stage:reorder', { projectId, orderedIds: ordered })
      await load()
      notify()
    } catch {
      /* 已提示 */
    }
  }

  const fillMissing = async (): Promise<void> => {
    try {
      const result: FillMissingResult = await call('template:fillMissing', { projectId })
      if (result.addedDirs === 0 && result.addedStages === 0) {
        message.info('当前项目已具备模板中的全部节点与里程碑')
      } else {
        message.success(`已补齐：目录 ${result.addedDirs} 个，里程碑 ${result.addedStages} 个`)
      }
      await load()
      notify()
    } catch {
      /* 已提示 */
    }
  }

  const statusTag = (status: StageStatus): JSX.Element => {
    const color =
      status === 'done' ? 'green' : status === 'in_progress' ? 'blue' : status === 'skipped' ? 'default' : 'default'
    return <Tag color={color}>{StageStatus[status]}</Tag>
  }

  const renderDelay = (stage: StageItem): JSX.Element | null => {
    if (!stage.delayed) return null
    return (
      <Tooltip title={stage.delayDays > 0 ? `已延期 ${stage.delayDays} 天` : '实际完成晚于计划'}>
        <Tag color="red">延期{stage.delayDays > 0 ? ` ${stage.delayDays} 天` : ''}</Tag>
      </Tooltip>
    )
  }

  const columns = useMemo<ColumnsType<StageItem>>(
    () => [
      {
        title: '序号',
        dataIndex: 'seq',
        key: 'seq',
        width: 70,
        align: 'center',
        render: (value: number) => value
      },
      {
        title: '里程碑',
        dataIndex: 'name',
        key: 'name',
        width: 240,
        render: (_value, record) => (
          <Space size={6} wrap>
            <Typography.Text strong={record.isCurrent}>{record.name}</Typography.Text>
            {record.isCurrent ? <Tag color="processing">当前</Tag> : null}
            {renderDelay(record)}
          </Space>
        )
      },
      {
        title: '状态',
        dataIndex: 'status',
        key: 'status',
        width: 100,
        render: (value: StageStatus) => statusTag(value)
      },
      {
        title: '计划日期',
        dataIndex: 'plannedDate',
        key: 'plannedDate',
        width: 120,
        render: (value: string | null, record) => (
          <span style={record.delayed ? { color: '#cf1322' } : undefined}>{formatDate(value)}</span>
        )
      },
      {
        title: '实际完成',
        dataIndex: 'actualDate',
        key: 'actualDate',
        width: 120,
        render: (value: string | null) => formatDate(value)
      },
      {
        title: '备注',
        dataIndex: 'note',
        key: 'note',
        ellipsis: true,
        render: (value: string | null) => value || '--'
      },
      {
        title: '操作',
        key: 'actions',
        width: 300,
        render: (_value, record) => (
          <Space size={0} wrap>
            {record.status !== 'in_progress' ? (
              <Button type="link" size="small" onClick={() => requestStatus(record, 'in_progress')}>
                开始
              </Button>
            ) : null}
            {record.status !== 'done' ? (
              <Button type="link" size="small" icon={<CheckOutlined />} onClick={() => requestStatus(record, 'done')}>
                完成
              </Button>
            ) : (
              <Button type="link" size="small" onClick={() => requestStatus(record, 'pending')}>
                撤销完成
              </Button>
            )}
            {record.status !== 'skipped' ? (
              <Button type="link" size="small" onClick={() => requestStatus(record, 'skipped')}>
                跳过
              </Button>
            ) : null}
            <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEdit(record)}>
              编辑
            </Button>
            <Button type="link" size="small" disabled={record.seq === 1} onClick={() => void move(record.seq - 1, -1)}>
              <ArrowUpOutlined />
            </Button>
            <Button
              type="link"
              size="small"
              disabled={record.seq === stages.length}
              onClick={() => void move(record.seq - 1, 1)}
            >
              <ArrowDownOutlined />
            </Button>
            <Popconfirm
              title="删除里程碑"
              description={`确定删除「${record.name}」吗？`}
              okText="删除"
              okButtonProps={{ danger: true }}
              cancelText="取消"
              onConfirm={() => void removeStage(record)}
            >
              <Button type="link" size="small" danger icon={<DeleteOutlined />}>
                删除
              </Button>
            </Popconfirm>
          </Space>
        )
      }
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stages]
  )

  const board = (
    <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
      {BOARD_COLUMNS.map((column) => {
        const items = stages.filter((stage) => stage.status === column.status)
        return (
          <Card
            key={column.status}
            size="small"
            title={
              <Space size={6}>
                <span>{column.title}</span>
                <Tag>{items.length}</Tag>
              </Space>
            }
            style={{ flex: 1, minWidth: 220, background: '#fafafa' }}
            styles={{ body: { maxHeight: 480, overflow: 'auto', padding: 8 } }}
          >
            {items.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无里程碑" />
            ) : (
              <List
                size="small"
                dataSource={items}
                renderItem={(stage) => (
                  <List.Item style={{ background: '#fff', borderRadius: 6, marginBottom: 8, padding: 10 }}>
                    <Space direction="vertical" size={4} style={{ width: '100%' }}>
                      <Space size={6} wrap>
                        <Typography.Text strong={stage.isCurrent} style={stage.delayed ? { color: '#cf1322' } : undefined}>
                          {stage.name}
                        </Typography.Text>
                        {stage.isCurrent ? <Tag color="processing">当前</Tag> : null}
                        {renderDelay(stage)}
                      </Space>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        计划 {formatDate(stage.plannedDate)} · 实际 {formatDate(stage.actualDate)}
                      </Typography.Text>
                      <Space size={0} wrap>
                        {stage.status !== 'in_progress' ? (
                          <Button type="link" size="small" onClick={() => requestStatus(stage, 'in_progress')}>
                            开始
                          </Button>
                        ) : null}
                        {stage.status !== 'done' ? (
                          <Button type="link" size="small" onClick={() => requestStatus(stage, 'done')}>
                            完成
                          </Button>
                        ) : (
                          <Button type="link" size="small" onClick={() => requestStatus(stage, 'pending')}>
                            撤销
                          </Button>
                        )}
                        {stage.status !== 'skipped' ? (
                          <Button type="link" size="small" onClick={() => requestStatus(stage, 'skipped')}>
                            跳过
                          </Button>
                        ) : null}
                        <Button type="link" size="small" onClick={() => openEdit(stage)}>
                          编辑
                        </Button>
                      </Space>
                    </Space>
                  </List.Item>
                )}
              />
            )}
          </Card>
        )
      })}
    </div>
  )

  return (
    <div>
      <Space wrap style={{ marginBottom: 16, justifyContent: 'space-between', width: '100%' }}>
        <Space wrap>
          <Segmented
            value={view}
            onChange={(value) => setView(value as 'board' | 'list')}
            options={[
              { label: '看板', value: 'board' },
              { label: '列表', value: 'list' }
            ]}
          />
          {progress ? (
            <Typography.Text type="secondary">
              共 {progress.total} 个，已完成 {progress.done} 个，已跳过 {progress.skipped} 个
              {progress.progressPct != null ? `（进度 ${progress.progressPct}%）` : ''}
            </Typography.Text>
          ) : null}
        </Space>
        <Space>
          <Button icon={<ThunderboltOutlined />} onClick={() => void fillMissing()}>
            按模板补齐
          </Button>
          <Button icon={<SyncOutlined />} onClick={() => void load()}>
            刷新
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            新增里程碑
          </Button>
        </Space>
      </Space>

      {error ? (
        <Alert
          type="error"
          showIcon
          message="里程碑加载失败"
          description={error}
          action={
            <Button size="small" onClick={() => void load()}>
              重试
            </Button>
          }
        />
      ) : view === 'board' ? (
        loading ? (
          <Card loading />
        ) : stages.length === 0 ? (
          <Empty description="还没有里程碑，可新增或按模板补齐">
            <Space>
              <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
                新增里程碑
              </Button>
              <Button icon={<ThunderboltOutlined />} onClick={() => void fillMissing()}>
                按模板补齐
              </Button>
            </Space>
          </Empty>
        ) : (
          board
        )
      ) : (
        <Table<StageItem>
          rowKey="id"
          size="middle"
          loading={loading}
          columns={columns}
          dataSource={stages}
          pagination={false}
          virtual
          scroll={{ x: 1200, y: 480 }}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有里程碑" /> }}
        />
      )}

      <Modal
        open={creating || editing !== null}
        title={editing ? '编辑里程碑' : '新增里程碑'}
        onCancel={() => {
          setCreating(false)
          setEditing(null)
        }}
        onOk={() => void submitForm()}
        confirmLoading={saving}
        okText="保存"
        cancelText="取消"
        destroyOnClose
      >
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item
            name="name"
            label="里程碑名称"
            rules={[
              { required: true, whitespace: true, message: '请输入里程碑名称' },
              { max: 100, message: '名称不能超过 100 个字符' }
            ]}
          >
            <Input maxLength={100} placeholder="例如：合同签订" />
          </Form.Item>
          <Form.Item name="plannedDate" label="计划完成日期">
            <DatePicker style={{ width: '100%' }} format={DATE_FMT} />
          </Form.Item>
          <Form.Item name="note" label="备注">
            <Input.TextArea rows={3} maxLength={1000} placeholder="选填" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        open={doneTarget !== null}
        title="完成里程碑"
        onCancel={() => setDoneTarget(null)}
        onOk={() => void submitDone()}
        confirmLoading={saving}
        okText="确认完成"
        cancelText="取消"
        destroyOnClose
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={`即将完成「${doneTarget?.name ?? ''}」，请确认实际完成日期。`}
        />
        <Form form={doneForm} layout="vertical" preserve={false}>
          <Form.Item
            name="actualDate"
            label="实际完成日期"
            rules={[{ required: true, message: '请选择实际完成日期' }]}
          >
            <DatePicker style={{ width: '100%' }} format={DATE_FMT} />
          </Form.Item>
          <Alert type="warning" showIcon message="撤销完成会清空实际完成日期，需要重新填写。" />
        </Form>
      </Modal>
    </div>
  )
}
