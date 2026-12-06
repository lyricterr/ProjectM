/**
 * 项目详情内嵌「维保」面板：维保周期 + 维保记录 + 续保/新增记录。
 * 派生状态由主进程按 end_date 与今天计算，面板只负责展示与操作入口。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Descriptions,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Row,
  Col,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tag,
  Tooltip,
  message
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import { call } from '@renderer/lib/ipc'
import type { MaintenanceDerivedStatus, MaintenanceManualStatus } from '@shared/enums'
import type {
  MaintenanceItem,
  MaintenanceTicket,
  UpdateMaintenanceInput,
  UpdateTicketInput
} from '@shared/types/maintenance'
import { addDays, addMonths, DATE_FMT, formatDate, today } from '@shared/utils/date'

export interface ProjectMaintenancePanelProps {
  projectId: number
  onChanged?: () => void
}

interface PeriodFormValues {
  startDate: dayjs.Dayjs
  endDate: dayjs.Dayjs
  scope?: string
  autoRenew?: boolean
  note?: string
  manualStatus?: MaintenanceManualStatus
}

interface RenewFormValues {
  startDate: dayjs.Dayjs
  endDate: dayjs.Dayjs
  scope?: string
}

interface TicketFormValues {
  date: dayjs.Dayjs
  summary: string
  handler?: string
  hours?: number
  note?: string
}

const STATUS_COLOR: Record<MaintenanceDerivedStatus, string> = {
  valid: 'green',
  expiring: 'orange',
  expired: 'red',
  ended: 'default'
}

const MANUAL_STATUS_OPTIONS: Array<{ value: MaintenanceManualStatus; label: string }> = [
  { value: 'active', label: '按日期派生' },
  { value: 'renewed', label: '已续保' },
  { value: 'ended', label: '手动结束' }
]

function remainText(item: MaintenanceItem): string {
  if (item.derivedStatus === 'ended') return item.derivedStatusLabel
  if (item.remainDays > 0) return `剩余 ${item.remainDays} 天`
  if (item.remainDays === 0) return '今天到期'
  return `已逾期 ${Math.abs(item.remainDays)} 天`
}

export default function ProjectMaintenancePanel({
  projectId,
  onChanged
}: ProjectMaintenancePanelProps): JSX.Element {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [periods, setPeriods] = useState<MaintenanceItem[]>([])
  const [tickets, setTickets] = useState<MaintenanceTicket[]>([])
  const [submitting, setSubmitting] = useState(false)

  const [periodModal, setPeriodModal] = useState<'create' | 'edit' | null>(null)
  const [editingPeriod, setEditingPeriod] = useState<MaintenanceItem | null>(null)
  const [renewing, setRenewing] = useState<MaintenanceItem | null>(null)
  const [ticketModal, setTicketModal] = useState(false)
  const [editingTicket, setEditingTicket] = useState<MaintenanceTicket | null>(null)

  const [periodForm] = Form.useForm<PeriodFormValues>()
  const [renewForm] = Form.useForm<RenewFormValues>()
  const [ticketForm] = Form.useForm<TicketFormValues>()

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [periodList, ticketList] = await Promise.all([
        call('maintenance:list', { projectId, includeEnded: true }, { silent: true }),
        call('maintenance:listTickets', { projectId }, { silent: true })
      ])
      setPeriods(periodList)
      setTickets(ticketList)
    } catch (e) {
      setError(e instanceof Error ? e.message : '维保数据加载失败')
    } finally {
      setLoading(false)
    }
  }, [projectId])

  useEffect(() => {
    void load()
  }, [load])

  const current = useMemo<MaintenanceItem | null>(() => {
    if (periods.length === 0) return null
    return periods.find((p) => p.isCurrent) ?? periods[0]
  }, [periods])

  const notifyChanged = (): void => {
    onChanged?.()
  }

  const openCreate = (): void => {
    setEditingPeriod(null)
    periodForm.resetFields()
    const start = today()
    periodForm.setFieldsValue({
      startDate: dayjs(start),
      endDate: dayjs(addDays(addMonths(start, 12), -1)),
      autoRenew: false
    })
    setPeriodModal('create')
  }

  const openEdit = (item: MaintenanceItem): void => {
    setEditingPeriod(item)
    periodForm.setFieldsValue({
      startDate: dayjs(item.startDate),
      endDate: dayjs(item.endDate),
      scope: item.scope ?? undefined,
      autoRenew: item.autoRenew,
      note: item.note ?? undefined,
      manualStatus: item.manualStatus
    })
    setPeriodModal('edit')
  }

  const openRenew = (item: MaintenanceItem): void => {
    setRenewing(item)
    const start = addDays(item.endDate, 1)
    renewForm.setFieldsValue({
      startDate: dayjs(start),
      endDate: dayjs(addDays(addMonths(start, 12), -1)),
      scope: item.scope ?? undefined
    })
  }

  const openTicket = (ticket: MaintenanceTicket | null): void => {
    setEditingTicket(ticket)
    ticketForm.resetFields()
    if (ticket) {
      ticketForm.setFieldsValue({
        date: dayjs(ticket.date),
        summary: ticket.summary,
        handler: ticket.handler ?? undefined,
        hours: ticket.hours ?? undefined,
        note: ticket.note ?? undefined
      })
    } else {
      ticketForm.setFieldsValue({ date: dayjs() })
    }
    setTicketModal(true)
  }

  const submitPeriod = async (values: PeriodFormValues): Promise<void> => {
    setSubmitting(true)
    try {
      if (editingPeriod) {
        const payload: UpdateMaintenanceInput = {
          id: editingPeriod.id,
          patch: {
            startDate: values.startDate.format(DATE_FMT),
            endDate: values.endDate.format(DATE_FMT),
            scope: values.scope?.trim() ? values.scope.trim() : null,
            autoRenew: values.autoRenew === true,
            note: values.note?.trim() ? values.note.trim() : null,
            manualStatus: values.manualStatus ?? editingPeriod.manualStatus
          }
        }
        await call('maintenance:update', payload)
        message.success('已保存维保周期')
      } else {
        await call('maintenance:create', {
          projectId,
          startDate: values.startDate.format(DATE_FMT),
          endDate: values.endDate.format(DATE_FMT),
          scope: values.scope?.trim() ? values.scope.trim() : null,
          autoRenew: values.autoRenew === true,
          note: values.note?.trim() ? values.note.trim() : null
        })
        message.success('已新增维保周期')
      }
      setPeriodModal(null)
      setEditingPeriod(null)
      await load()
      notifyChanged()
    } catch {
      /* 失败已由 call 统一提示 */
    } finally {
      setSubmitting(false)
    }
  }

  const submitRenew = async (values: RenewFormValues): Promise<void> => {
    if (!renewing) return
    setSubmitting(true)
    try {
      await call('maintenance:renew', {
        id: renewing.id,
        startDate: values.startDate.format(DATE_FMT),
        endDate: values.endDate.format(DATE_FMT),
        scope: values.scope?.trim() ? values.scope.trim() : null
      })
      message.success('已续保，并生成新的维保周期')
      setRenewing(null)
      await load()
      notifyChanged()
    } catch {
      /* 失败已由 call 统一提示 */
    } finally {
      setSubmitting(false)
    }
  }

  const submitTicket = async (values: TicketFormValues): Promise<void> => {
    if (!current) return
    setSubmitting(true)
    try {
      if (editingTicket) {
        const payload: UpdateTicketInput = {
          id: editingTicket.id,
          patch: {
            date: values.date.format(DATE_FMT),
            summary: values.summary.trim(),
            handler: values.handler?.trim() ? values.handler.trim() : null,
            hours: values.hours === undefined || values.hours === null ? null : values.hours,
            note: values.note?.trim() ? values.note.trim() : null
          }
        }
        await call('maintenance:updateTicket', payload)
        message.success('已保存维保记录')
      } else {
        await call('maintenance:addTicket', {
          maintenanceId: current.id,
          date: values.date.format(DATE_FMT),
          summary: values.summary.trim(),
          handler: values.handler?.trim() ? values.handler.trim() : null,
          hours: values.hours === undefined || values.hours === null ? null : values.hours,
          note: values.note?.trim() ? values.note.trim() : null
        })
        message.success('已新增维保记录')
      }
      setTicketModal(false)
      setEditingTicket(null)
      await load()
      notifyChanged()
    } catch {
      /* 失败已由 call 统一提示 */
    } finally {
      setSubmitting(false)
    }
  }

  const handleEnd = async (item: MaintenanceItem): Promise<void> => {
    try {
      await call('maintenance:update', { id: item.id, patch: { manualStatus: 'ended' } })
      message.success('已标记为结束')
      await load()
      notifyChanged()
    } catch {
      /* 失败已由 call 统一提示 */
    }
  }

  const handleDeletePeriod = (item: MaintenanceItem): void => {
    Modal.confirm({
      title: '删除维保周期？',
      content: `将删除 ${item.startDate} 至 ${item.endDate} 的周期及其维保记录，删除后不再参与统计。`,
      okText: '删除',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await call('maintenance:delete', { id: item.id })
          message.success('已删除维保周期')
          await load()
          notifyChanged()
        } catch {
          /* 失败已由 call 统一提示 */
        }
      }
    })
  }

  const handleDeleteTicket = async (ticket: MaintenanceTicket): Promise<void> => {
    try {
      await call('maintenance:deleteTicket', { id: ticket.id })
      message.success('已删除维保记录')
      await load()
    } catch {
      /* 失败已由 call 统一提示 */
    }
  }

  const periodColumns: ColumnsType<MaintenanceItem> = [
    {
      title: '周期',
      key: 'period',
      width: 190,
      render: (_: unknown, item) => (
        <Space size={4}>
          {formatDate(item.startDate)} ~ {formatDate(item.endDate)}
          {item.isCurrent ? <Tag color="blue">当前</Tag> : null}
        </Space>
      )
    },
    {
      title: '范围',
      dataIndex: 'scope',
      key: 'scope',
      ellipsis: true,
      render: (value: string | null) => value ?? '—'
    },
    {
      title: '到期',
      key: 'remain',
      width: 120,
      render: (_: unknown, item) => (
        <span
          style={{
            color:
              item.derivedStatus === 'expired'
                ? '#E5484D'
                : item.derivedStatus === 'expiring'
                  ? '#FA8C16'
                  : undefined
          }}
        >
          {remainText(item)}
        </span>
      )
    },
    {
      title: '状态',
      key: 'status',
      width: 100,
      render: (_: unknown, item) => <Tag color={STATUS_COLOR[item.derivedStatus]}>{item.derivedStatusLabel}</Tag>
    },
    {
      title: '记录',
      dataIndex: 'ticketCount',
      key: 'ticketCount',
      width: 80,
      align: 'right',
      render: (value: number) => `${value} 条`
    },
    {
      title: '操作',
      key: 'action',
      width: 220,
      render: (_: unknown, item) => (
        <Space size={0}>
          {item.derivedStatus !== 'ended' ? (
            <Button size="small" type="link" onClick={() => openRenew(item)}>
              续保
            </Button>
          ) : null}
          <Button size="small" type="link" onClick={() => openEdit(item)}>
            编辑
          </Button>
          {item.manualStatus === 'active' ? (
            <Popconfirm
              title="标记该周期已结束？"
              description="结束后不再统计为维保中，可随时重新编辑状态。"
              okText="标记结束"
              cancelText="取消"
              onConfirm={() => void handleEnd(item)}
            >
              <Button size="small" type="link">
                结束
              </Button>
            </Popconfirm>
          ) : null}
          <Button size="small" type="link" danger onClick={() => handleDeletePeriod(item)}>
            删除
          </Button>
        </Space>
      )
    }
  ]

  const ticketColumns: ColumnsType<MaintenanceTicket> = [
    {
      title: '日期',
      dataIndex: 'date',
      key: 'date',
      width: 110,
      render: (value: string) => formatDate(value)
    },
    {
      title: '维保内容',
      dataIndex: 'summary',
      key: 'summary',
      ellipsis: true
    },
    {
      title: '经办人',
      dataIndex: 'handler',
      key: 'handler',
      width: 100,
      render: (value: string | null) => value ?? '—'
    },
    {
      title: '工时',
      dataIndex: 'hours',
      key: 'hours',
      width: 80,
      align: 'right',
      render: (value: number | null) => (value === null ? '—' : `${value} 小时`)
    },
    {
      title: '操作',
      key: 'action',
      width: 110,
      render: (_: unknown, ticket) => (
        <Space size={0}>
          <Button size="small" type="link" onClick={() => openTicket(ticket)}>
            编辑
          </Button>
          <Popconfirm
            title="删除这条维保记录？"
            okText="删除"
            cancelText="取消"
            okButtonProps={{ danger: true }}
            onConfirm={() => void handleDeleteTicket(ticket)}
          >
            <Button size="small" type="link" danger>
              删除
            </Button>
          </Popconfirm>
        </Space>
      )
    }
  ]

  return (
    <Card
      size="small"
      title="维保"
      extra={
        <Space>
          <Button size="small" icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
            刷新
          </Button>
          <Button
            size="small"
            onClick={() => {
              if (!current) {
                message.warning('请先新增维保周期')
                return
              }
              openTicket(null)
            }}
            disabled={periods.length === 0}
          >
            新增记录
          </Button>
          {current && current.derivedStatus !== 'ended' ? (
            <Button size="small" type="primary" onClick={() => openRenew(current)}>
              续保
            </Button>
          ) : null}
          <Button size="small" type="primary" ghost icon={<PlusOutlined />} onClick={openCreate}>
            新增周期
          </Button>
        </Space>
      }
    >
      {error ? (
        <Alert
          type="error"
          showIcon
          message="维保数据加载失败"
          description={error}
          action={
            <Button size="small" onClick={() => void load()}>
              重试
            </Button>
          }
        />
      ) : null}

      {loading && periods.length === 0 ? (
        <div style={{ padding: 32, textAlign: 'center' }}>
          <Spin />
        </div>
      ) : null}

      {!loading && !error && periods.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="还没有维保记录，可在项目详情里设置维保"
          style={{ padding: 24 }}
        >
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            新建维保周期
          </Button>
        </Empty>
      ) : null}

      {periods.length > 0 ? (
        <>
          {current ? (
            <Descriptions size="small" column={4} style={{ marginBottom: 8 }}>
              <Descriptions.Item label="当前周期">{`${formatDate(current.startDate)} ~ ${formatDate(current.endDate)}`}</Descriptions.Item>
              <Descriptions.Item label="状态">
                <Tag color={STATUS_COLOR[current.derivedStatus]}>{current.derivedStatusLabel}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="剩余">
                <span
                  style={{
                    color:
                      current.derivedStatus === 'expired'
                        ? '#E5484D'
                        : current.derivedStatus === 'expiring'
                          ? '#FA8C16'
                          : undefined
                  }}
                >
                  {remainText(current)}
                </span>
              </Descriptions.Item>
              <Descriptions.Item label="累计记录">
                <Tooltip title="表结构未定义总次数，此处为累计维保记录数">{`${current.ticketCount} 条`}</Tooltip>
              </Descriptions.Item>
            </Descriptions>
          ) : null}

          <Table<MaintenanceItem>
            rowKey="id"
            size="small"
            columns={periodColumns}
            dataSource={periods}
            pagination={false}
            scroll={{ x: 920 }}
            onRow={(item) => {
              if (item.derivedStatus === 'expired') return { style: { background: '#FEF2F2' } }
              if (item.derivedStatus === 'expiring') return { style: { background: '#FFF7E6' } }
              return {}
            }}
          />

          <div style={{ marginTop: 16, fontWeight: 600 }}>维保记录</div>
          <Table<MaintenanceTicket>
            rowKey="id"
            size="small"
            style={{ marginTop: 8 }}
            columns={ticketColumns}
            dataSource={tickets}
            loading={loading}
            pagination={tickets.length > 10 ? { pageSize: 10, size: 'small' } : false}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="还没有维保记录，点击右上角「新增记录」登记一次维保"
                />
              )
            }}
          />
        </>
      ) : null}

      <Modal
        title={editingPeriod ? '编辑维保周期' : '新增维保周期'}
        open={periodModal !== null}
        forceRender
        confirmLoading={submitting}
        onCancel={() => {
          setPeriodModal(null)
          setEditingPeriod(null)
        }}
        onOk={() => periodForm.submit()}
        okText="保存"
        cancelText="取消"
        width={560}
      >
        <Form<PeriodFormValues> form={periodForm} layout="vertical" onFinish={(values) => void submitPeriod(values)}>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="startDate" label="开始日期" rules={[{ required: true, message: '请选择开始日期' }]}>
                <DatePicker style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="endDate" label="结束日期" rules={[{ required: true, message: '请选择结束日期' }]}>
                <DatePicker style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="scope" label="维保范围">
            <Input maxLength={200} placeholder="如：系统软硬件维护、每季度巡检一次" />
          </Form.Item>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="autoRenew" label="到期自动提醒续保" valuePropName="checked">
                <Switch />
              </Form.Item>
            </Col>
            {editingPeriod ? (
              <Col span={12}>
                <Form.Item name="manualStatus" label="维保状态">
                  <Select options={MANUAL_STATUS_OPTIONS} />
                </Form.Item>
              </Col>
            ) : null}
          </Row>
          <Form.Item name="note" label="备注">
            <Input.TextArea rows={2} maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="续保"
        open={renewing !== null}
        forceRender
        confirmLoading={submitting}
        onCancel={() => setRenewing(null)}
        onOk={() => renewForm.submit()}
        okText="确认续保"
        cancelText="取消"
        width={520}
      >
        {renewing ? (
          <Alert
            style={{ marginBottom: 12 }}
            type="info"
            showIcon
            message={`当前周期 ${renewing.startDate} 至 ${renewing.endDate}`}
            description="确认后旧周期标记为「已续保」，并生成一个全新的当前周期"
          />
        ) : null}
        <Form<RenewFormValues> form={renewForm} layout="vertical" onFinish={(values) => void submitRenew(values)}>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="startDate" label="新周期开始日期" rules={[{ required: true, message: '请选择日期' }]}>
                <DatePicker style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="endDate" label="新周期结束日期" rules={[{ required: true, message: '请选择日期' }]}>
                <DatePicker style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="scope" label="维保范围">
            <Input maxLength={200} placeholder="不填则沿用上一周期" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={editingTicket ? '编辑维保记录' : '新增维保记录'}
        open={ticketModal}
        forceRender
        confirmLoading={submitting}
        onCancel={() => {
          setTicketModal(false)
          setEditingTicket(null)
        }}
        onOk={() => ticketForm.submit()}
        okText="保存记录"
        cancelText="取消"
        width={540}
      >
        <Form<TicketFormValues> form={ticketForm} layout="vertical" onFinish={(values) => void submitTicket(values)}>
          <Form.Item name="date" label="维保日期" rules={[{ required: true, message: '请选择维保日期' }]}>
            <DatePicker style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="summary" label="维保内容" rules={[{ required: true, message: '请填写维保内容' }]}>
            <Input.TextArea rows={3} maxLength={200} placeholder="如：季度巡检，清理日志并更换风扇" />
          </Form.Item>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="handler" label="经办人">
                <Input maxLength={50} placeholder="填写姓名" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="hours" label="工时（小时）">
                <InputNumber min={0} max={10000} precision={2} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="note" label="备注">
            <Input.TextArea rows={2} maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  )
}
