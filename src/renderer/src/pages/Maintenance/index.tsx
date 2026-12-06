/**
 * 维保中心（U-08）：维保中/本月到期/已过期统计卡 + 当前周期表格（到期高亮）+ 续保/记录弹窗。
 * 派生状态不落库：按 end_date 与今天计算有效 / 即将到期 / 已到期，手动结束或已续保显示为已结束。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Col,
  DatePicker,
  Dropdown,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Row,
  Select,
  Space,
  Statistic,
  Switch,
  Table,
  Tag,
  Tooltip,
  message
} from 'antd'
import type { MenuProps } from 'antd'
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import dayjs from 'dayjs'
import PageContainer from '@renderer/components/PageContainer'
import { call } from '@renderer/lib/ipc'
import type { MaintenanceDerivedStatus, MaintenanceManualStatus } from '@shared/enums'
import type {
  CreateMaintenanceInput,
  MaintenanceItem,
  MaintenanceOverview,
  UpdateMaintenanceInput
} from '@shared/types/maintenance'
import type { ProjectListItem } from '@shared/types/project'
import { addDays, addMonths, DATE_FMT, formatDate, today } from '@shared/utils/date'

interface CreateFormValues {
  projectId: number
  startDate: dayjs.Dayjs
  endDate: dayjs.Dayjs
  scope?: string
  autoRenew?: boolean
  note?: string
}

interface EditFormValues {
  startDate: dayjs.Dayjs
  endDate: dayjs.Dayjs
  scope?: string
  autoRenew?: boolean
  note?: string
  manualStatus: MaintenanceManualStatus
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

export default function MaintenancePage(): JSX.Element {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [items, setItems] = useState<MaintenanceItem[]>([])
  const [overview, setOverview] = useState<MaintenanceOverview | null>(null)
  const [projects, setProjects] = useState<ProjectListItem[]>([])
  const [submitting, setSubmitting] = useState(false)

  const [createOpen, setCreateOpen] = useState(false)
  const [editing, setEditing] = useState<MaintenanceItem | null>(null)
  const [renewing, setRenewing] = useState<MaintenanceItem | null>(null)
  const [ticketing, setTicketing] = useState<MaintenanceItem | null>(null)

  const [createForm] = Form.useForm<CreateFormValues>()
  const [editForm] = Form.useForm<EditFormValues>()
  const [renewForm] = Form.useForm<RenewFormValues>()
  const [ticketForm] = Form.useForm<TicketFormValues>()

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [list, overviewData] = await Promise.all([
        call('maintenance:list', {}, { silent: true }),
        call('maintenance:overview', {}, { silent: true })
      ])
      setItems(list)
      setOverview(overviewData)
    } catch (e) {
      setError(e instanceof Error ? e.message : '维保数据加载失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    let cancelled = false
    const loadProjects = async (): Promise<void> => {
      try {
        const list = await call('project:list', { page: 1, pageSize: 500 }, { silent: true })
        if (!cancelled) setProjects(list)
      } catch {
        if (!cancelled) setProjects([])
      }
    }
    void loadProjects()
    return () => {
      cancelled = true
    }
  }, [])

  const activeCount = useMemo(
    () => (overview ? overview.validCount + overview.expiringCount : 0),
    [overview]
  )

  const openCreate = (): void => {
    createForm.resetFields()
    const start = today()
    createForm.setFieldsValue({
      startDate: dayjs(start),
      endDate: dayjs(addDays(addMonths(start, 12), -1)),
      autoRenew: false
    })
    setCreateOpen(true)
  }

  const openEdit = (item: MaintenanceItem): void => {
    setEditing(item)
    editForm.setFieldsValue({
      startDate: dayjs(item.startDate),
      endDate: dayjs(item.endDate),
      scope: item.scope ?? undefined,
      autoRenew: item.autoRenew,
      note: item.note ?? undefined,
      manualStatus: item.manualStatus
    })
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

  const openTicket = (item: MaintenanceItem): void => {
    setTicketing(item)
    ticketForm.resetFields()
    ticketForm.setFieldsValue({ date: dayjs() })
  }

  const submitCreate = async (values: CreateFormValues): Promise<void> => {
    setSubmitting(true)
    try {
      const payload: CreateMaintenanceInput = {
        projectId: values.projectId,
        startDate: values.startDate.format(DATE_FMT),
        endDate: values.endDate.format(DATE_FMT),
        scope: values.scope?.trim() ? values.scope.trim() : null,
        autoRenew: values.autoRenew === true,
        note: values.note?.trim() ? values.note.trim() : null
      }
      await call('maintenance:create', payload)
      message.success('已新增维保周期')
      setCreateOpen(false)
      await load()
    } catch {
      /* 失败已由 call 统一提示 */
    } finally {
      setSubmitting(false)
    }
  }

  const submitEdit = async (values: EditFormValues): Promise<void> => {
    if (!editing) return
    setSubmitting(true)
    try {
      const payload: UpdateMaintenanceInput = {
        id: editing.id,
        patch: {
          startDate: values.startDate.format(DATE_FMT),
          endDate: values.endDate.format(DATE_FMT),
          scope: values.scope?.trim() ? values.scope.trim() : null,
          autoRenew: values.autoRenew === true,
          note: values.note?.trim() ? values.note.trim() : null,
          manualStatus: values.manualStatus
        }
      }
      await call('maintenance:update', payload)
      message.success('已保存维保周期')
      setEditing(null)
      await load()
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
    } catch {
      /* 失败已由 call 统一提示 */
    } finally {
      setSubmitting(false)
    }
  }

  const submitTicket = async (values: TicketFormValues): Promise<void> => {
    if (!ticketing) return
    setSubmitting(true)
    try {
      await call('maintenance:addTicket', {
        maintenanceId: ticketing.id,
        date: values.date.format(DATE_FMT),
        summary: values.summary.trim(),
        handler: values.handler?.trim() ? values.handler.trim() : null,
        hours: values.hours === undefined || values.hours === null ? null : values.hours,
        note: values.note?.trim() ? values.note.trim() : null
      })
      message.success('已新增维保记录')
      setTicketing(null)
      await load()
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
    } catch {
      /* 失败已由 call 统一提示 */
    }
  }

  const handleDelete = (item: MaintenanceItem): void => {
    Modal.confirm({
      title: '删除维保周期？',
      content: `将删除 ${item.startDate} 至 ${item.endDate} 的周期及其全部维保记录，删除后不再参与统计。`,
      okText: '删除',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await call('maintenance:delete', { id: item.id })
          message.success('已删除维保周期')
          await load()
        } catch {
          /* 失败已由 call 统一提示 */
        }
      }
    })
  }

  const menuOf = (item: MaintenanceItem): MenuProps => ({
    items: [
      { key: 'end', label: '标记结束' },
      { key: 'delete', label: '删除周期', danger: true }
    ],
    onClick: ({ key }) => {
      if (key === 'end') void handleEnd(item)
      if (key === 'delete') handleDelete(item)
    }
  })

  const columns: ColumnsType<MaintenanceItem> = [
    {
      title: '项目',
      dataIndex: 'projectName',
      key: 'projectName',
      width: 180,
      ellipsis: true,
      render: (value: string | undefined, item) => value ?? `项目 #${item.projectId}`
    },
    {
      title: '周期',
      key: 'period',
      width: 200,
      render: (_: unknown, item) => (
        <span>
          {formatDate(item.startDate)} ~ {formatDate(item.endDate)}
        </span>
      )
    },
    {
      title: '范围',
      dataIndex: 'scope',
      key: 'scope',
      width: 200,
      ellipsis: true,
      render: (value: string | null) => value ?? '—'
    },
    {
      title: '累计次数',
      dataIndex: 'ticketCount',
      key: 'ticketCount',
      width: 100,
      align: 'right',
      render: (value: number) => <Tooltip title="表结构未定义总次数，此处为累计维保记录数">{value} 次</Tooltip>
    },
    {
      title: '到期日',
      dataIndex: 'endDate',
      key: 'endDate',
      width: 150,
      render: (_: unknown, item) => (
        <Space direction="vertical" size={0}>
          <span>{formatDate(item.endDate)}</span>
          <span
            style={{
              fontSize: 12,
              color:
                item.derivedStatus === 'expired'
                  ? '#E5484D'
                  : item.derivedStatus === 'expiring'
                    ? '#FA8C16'
                    : '#8c8c8c'
            }}
          >
            {remainText(item)}
          </span>
        </Space>
      )
    },
    {
      title: '状态',
      key: 'status',
      width: 110,
      render: (_: unknown, item) => <Tag color={STATUS_COLOR[item.derivedStatus]}>{item.derivedStatusLabel}</Tag>
    },
    {
      title: '操作',
      key: 'action',
      width: 210,
      fixed: 'right',
      render: (_: unknown, item) => (
        <Space size={0}>
          <Button size="small" type="link" onClick={() => openRenew(item)}>
            续保
          </Button>
          <Button size="small" type="link" onClick={() => openTicket(item)}>
            新增记录
          </Button>
          <Button size="small" type="link" onClick={() => openEdit(item)}>
            编辑
          </Button>
          <Dropdown menu={menuOf(item)} trigger={['click']}>
            <Button size="small" type="link">
              更多
            </Button>
          </Dropdown>
        </Space>
      )
    }
  ]

  return (
    <PageContainer
      title="维保中心"
      subtitle="按维保周期跟踪剩余天数，到期前支持一键续保并登记维保记录"
      extra={
        <Space>
          <Button icon={<ReloadOutlined />} onClick={() => void load()}>
            刷新
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate} disabled={projects.length === 0}>
            新增维保周期
          </Button>
        </Space>
      }
    >
      <Row gutter={[16, 16]}>
        <Col xs={24} sm={8}>
          <Card size="small">
            <Statistic title="维保中" value={activeCount} valueStyle={{ color: '#16A34A' }} />
            <div style={{ color: '#8c8c8c', fontSize: 12 }}>
              有效 {overview?.validCount ?? 0} · 即将到期 {overview?.expiringCount ?? 0}
            </div>
          </Card>
        </Col>
        <Col xs={24} sm={8}>
          <Card size="small">
            <Statistic title="本月到期" value={overview?.monthExpiringCount ?? 0} valueStyle={{ color: '#FA8C16' }} />
            <div style={{ color: '#8c8c8c', fontSize: 12 }}>本月内到期的当前周期</div>
          </Card>
        </Col>
        <Col xs={24} sm={8}>
          <Card size="small">
            <Statistic
              title="已过期"
              value={overview?.expiredCount ?? 0}
              valueStyle={{ color: overview && overview.expiredCount > 0 ? '#E5484D' : undefined }}
            />
            <div style={{ color: '#8c8c8c', fontSize: 12 }}>
              已结束 {overview?.endedCount ?? 0} · 共 {overview?.total ?? 0} 个项目周期
            </div>
          </Card>
        </Col>
      </Row>

      {error ? (
        <Alert
          style={{ marginTop: 16 }}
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

      <Card size="small" style={{ marginTop: 16 }}>
        <Table<MaintenanceItem>
          rowKey="id"
          size="middle"
          loading={loading}
          columns={columns}
          dataSource={items}
          pagination={false}
          scroll={{ x: 1180, y: 480 }}
          onRow={(item) => {
            if (item.derivedStatus === 'expired') {
              return { style: { background: '#FEF2F2' } }
            }
            if (item.derivedStatus === 'expiring') {
              return { style: { background: '#FFF7E6' } }
            }
            return {}
          }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="还没有维保记录，可在项目详情里设置维保，或点击右上角「新增维保周期」"
                style={{ padding: 24 }}
              />
            )
          }}
        />
      </Card>

      <Modal
        title="新增维保周期"
        open={createOpen}
        forceRender
        confirmLoading={submitting}
        onCancel={() => setCreateOpen(false)}
        onOk={() => createForm.submit()}
        okText="保存"
        cancelText="取消"
        width={560}
      >
        <Form<CreateFormValues> form={createForm} layout="vertical" onFinish={(values) => void submitCreate(values)}>
          <Form.Item name="projectId" label="所属项目" rules={[{ required: true, message: '请选择项目' }]}>
            <Select
              showSearch
              optionFilterProp="label"
              placeholder="选择项目"
              options={projects.map((p) => ({ value: p.id, label: p.code ? `${p.name}（${p.code}）` : p.name }))}
            />
          </Form.Item>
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
          <Form.Item name="autoRenew" label="到期自动提醒续保" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item name="note" label="备注">
            <Input.TextArea rows={2} maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="编辑维保周期"
        open={editing !== null}
        forceRender
        confirmLoading={submitting}
        onCancel={() => setEditing(null)}
        onOk={() => editForm.submit()}
        okText="保存"
        cancelText="取消"
        width={560}
      >
        <Form<EditFormValues> form={editForm} layout="vertical" onFinish={(values) => void submitEdit(values)}>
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
            <Input maxLength={200} />
          </Form.Item>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="autoRenew" label="到期自动提醒续保" valuePropName="checked">
                <Switch />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="manualStatus" label="维保状态" rules={[{ required: true, message: '请选择状态' }]}>
                <Select options={MANUAL_STATUS_OPTIONS} />
              </Form.Item>
            </Col>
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
            message={`${renewing.projectName ?? ''} · 当前周期 ${renewing.startDate} 至 ${renewing.endDate}`}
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
        title="新增维保记录"
        open={ticketing !== null}
        forceRender
        confirmLoading={submitting}
        onCancel={() => setTicketing(null)}
        onOk={() => ticketForm.submit()}
        okText="保存记录"
        cancelText="取消"
        width={540}
      >
        {ticketing ? (
          <Alert
            style={{ marginBottom: 12 }}
            type="info"
            showIcon
            message={`${ticketing.projectName ?? ''} · ${ticketing.startDate} 至 ${ticketing.endDate}`}
            description={`当前已累计 ${ticketing.ticketCount} 条维保记录`}
          />
        ) : null}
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
    </PageContainer>
  )
}
