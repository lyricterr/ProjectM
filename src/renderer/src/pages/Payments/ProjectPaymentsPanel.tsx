/**
 * 项目详情 → 收款节点面板（P-03 区块）。
 * props 由 B 组（项目详情）使用，字段不可改：{ projectId, contractAmount, onChanged? }。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Col,
  DatePicker,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Row,
  Select,
  Space,
  Statistic,
  Table,
  Tag,
  Tooltip,
  message
} from 'antd'
import { PlusOutlined, ThunderboltOutlined } from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import dayjs from 'dayjs'
import { call } from '@renderer/lib/ipc'
import { InvoiceStatus, PaymentKind, PaymentStatus, toOptions } from '@shared/enums'
import type { CreatePaymentInput, PaymentItem, PaymentSummary, UpdatePaymentInput } from '@shared/types/payment'
import { fenToYuanNumber, formatMoney, yuanToFen } from '@shared/utils/money'
import { DATE_FMT, formatDate } from '@shared/utils/date'

export interface ProjectPaymentsPanelProps {
  projectId: number
  contractAmount: number
  onChanged?: () => void
}

interface CreateFormValues {
  name: string
  kind: PaymentKind
  amountYuan: number
  plannedDate: dayjs.Dayjs | null
  invoiceStatus: InvoiceStatus
  conditionDesc?: string
}

interface EditFormValues {
  name: string
  kind: PaymentKind
  amountYuan: number
  plannedDate: dayjs.Dayjs | null
  invoiceStatus: InvoiceStatus
  note?: string
}

interface ReceiveFormValues {
  amountYuan: number
  date: dayjs.Dayjs
  note?: string
}

interface QuickFormValues {
  startDate: dayjs.Dayjs
  intervalDays: number
}

const KIND_OPTIONS = toOptions(PaymentKind)
const INVOICE_OPTIONS = toOptions(InvoiceStatus)

function renderStatus(item: PaymentItem): JSX.Element {
  if (item.overdue) return <Tag color="red">已逾期 {item.overdueDays} 天</Tag>
  if (item.status === 'received') return <Tag color="green">已回款</Tag>
  return <Tag color={item.status === 'partial' ? 'blue' : item.status === 'cancelled' ? 'default' : 'orange'}>
    {PaymentStatus[item.status]}
  </Tag>
}

export default function ProjectPaymentsPanel({
  projectId,
  contractAmount,
  onChanged
}: ProjectPaymentsPanelProps): JSX.Element {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [rows, setRows] = useState<PaymentItem[]>([])
  const [summary, setSummary] = useState<PaymentSummary | null>(null)

  const [createOpen, setCreateOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [quickOpen, setQuickOpen] = useState(false)
  const [receiving, setReceiving] = useState<PaymentItem | null>(null)
  const [editing, setEditing] = useState<PaymentItem | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const [createForm] = Form.useForm<CreateFormValues>()
  const [editForm] = Form.useForm<EditFormValues>()
  const [receiveForm] = Form.useForm<ReceiveFormValues>()
  const [quickForm] = Form.useForm<QuickFormValues>()

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [list, summaryData] = await Promise.all([
        call('payment:list', { projectId, page: 1, pageSize: 200 }, { silent: true }),
        call('payment:summary', { projectId }, { silent: true })
      ])
      setRows(list.rows)
      setSummary(summaryData)
    } catch (e) {
      setError(e instanceof Error ? e.message : '收款节点加载失败')
    } finally {
      setLoading(false)
    }
  }, [projectId])

  useEffect(() => {
    void load()
  }, [load])

  const overdueAmount = useMemo(() => rows.reduce((sum, item) => sum + (item.overdue ? item.outstanding : 0), 0), [rows])

  const openCreate = (): void => {
    createForm.resetFields()
    createForm.setFieldsValue({ kind: 'progress', amountYuan: 0, invoiceStatus: 'none', plannedDate: null })
    setCreateOpen(true)
  }

  const openEdit = (item: PaymentItem): void => {
    setEditing(item)
    editForm.setFieldsValue({
      name: item.name,
      kind: item.kind,
      amountYuan: fenToYuanNumber(item.amount),
      plannedDate: item.plannedDate ? dayjs(item.plannedDate) : null,
      invoiceStatus: item.invoiceStatus,
      note: item.note ?? undefined
    })
    setEditOpen(true)
  }

  const openReceive = (item: PaymentItem): void => {
    setReceiving(item)
    receiveForm.setFieldsValue({ amountYuan: fenToYuanNumber(item.outstanding), date: dayjs(), note: undefined })
  }

  const openQuick = (): void => {
    quickForm.setFieldsValue({ startDate: dayjs(), intervalDays: 30 })
    setQuickOpen(true)
  }

  const submitCreate = async (values: CreateFormValues): Promise<void> => {
    setSubmitting(true)
    try {
      const payload: CreatePaymentInput = {
        projectId,
        name: values.name.trim(),
        kind: values.kind,
        amount: yuanToFen(values.amountYuan),
        plannedDate: values.plannedDate ? values.plannedDate.format(DATE_FMT) : null,
        invoiceStatus: values.invoiceStatus,
        conditionDesc: values.conditionDesc?.trim() ? values.conditionDesc.trim() : null
      }
      await call('payment:create', payload)
      message.success('已新增收款节点')
      setCreateOpen(false)
      await load()
      onChanged?.()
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
      const payload: UpdatePaymentInput = {
        id: editing.id,
        patch: {
          name: values.name.trim(),
          kind: values.kind,
          amount: yuanToFen(values.amountYuan),
          plannedDate: values.plannedDate ? values.plannedDate.format(DATE_FMT) : null,
          invoiceStatus: values.invoiceStatus,
          note: values.note?.trim() ? values.note.trim() : null
        }
      }
      await call('payment:update', payload)
      message.success('已保存收款节点')
      setEditOpen(false)
      await load()
      onChanged?.()
    } catch {
      /* 失败已由 call 统一提示 */
    } finally {
      setSubmitting(false)
    }
  }

  const submitReceive = async (values: ReceiveFormValues): Promise<void> => {
    if (!receiving) return
    const total = receiving.receivedAmount + yuanToFen(values.amountYuan)
    if (total > receiving.amount) {
      message.error(`本次收款后累计已收 ${formatMoney(total)} 超过节点金额 ${formatMoney(receiving.amount)}`)
      return
    }
    setSubmitting(true)
    try {
      await call('payment:receive', {
        id: receiving.id,
        receivedAmount: total,
        receivedDate: values.date.format(DATE_FMT),
        note: values.note?.trim() ? values.note.trim() : null
      })
      message.success('已登记收款')
      setReceiving(null)
      await load()
      onChanged?.()
    } catch {
      /* 失败已由 call 统一提示 */
    } finally {
      setSubmitting(false)
    }
  }

  const submitQuick = async (values: QuickFormValues): Promise<void> => {
    if (!contractAmount || contractAmount <= 0) {
      message.warning('该项目合同金额为 0，生成后请手动调整各节点金额')
    }
    setSubmitting(true)
    try {
      await call('payment:quickNodes', {
        projectId,
        contractAmount,
        startDate: values.startDate.format(DATE_FMT),
        intervalDays: values.intervalDays,
        replace: rows.length > 0
      })
      message.success('已按 30/30/30/10 生成 4 个收款节点')
      setQuickOpen(false)
      await load()
      onChanged?.()
    } catch {
      /* 失败已由 call 统一提示 */
    } finally {
      setSubmitting(false)
    }
  }

  const handleDelete = async (item: PaymentItem): Promise<void> => {
    try {
      await call('payment:delete', { id: item.id })
      message.success('已删除收款节点')
      await load()
      onChanged?.()
    } catch {
      /* 失败已由 call 统一提示 */
    }
  }

  const columns: ColumnsType<PaymentItem> = [
    {
      title: '节点',
      dataIndex: 'name',
      key: 'name',
      width: 180,
      render: (value: string, item) => (
        <Space direction="vertical" size={0}>
          <span>{value}</span>
          <span style={{ color: '#8c8c8c', fontSize: 12 }}>{PaymentKind[item.kind]}</span>
        </Space>
      )
    },
    {
      title: '金额',
      dataIndex: 'amount',
      key: 'amount',
      width: 130,
      align: 'right',
      render: (value: number) => formatMoney(value)
    },
    {
      title: '已收',
      dataIndex: 'receivedAmount',
      key: 'receivedAmount',
      width: 130,
      align: 'right',
      render: (value: number) => <span style={{ color: '#16A34A' }}>{formatMoney(value)}</span>
    },
    {
      title: '剩余',
      dataIndex: 'outstanding',
      key: 'outstanding',
      width: 130,
      align: 'right',
      render: (value: number, item) => (
        <span style={{ color: item.overdue ? '#E5484D' : undefined, fontWeight: item.overdue ? 600 : 400 }}>
          {formatMoney(value)}
        </span>
      )
    },
    {
      title: '计划日期',
      dataIndex: 'plannedDate',
      key: 'plannedDate',
      width: 120,
      render: (value: string | null) => formatDate(value)
    },
    {
      title: '状态',
      key: 'status',
      width: 130,
      render: (_: unknown, item) => renderStatus(item)
    },
    {
      title: '操作',
      key: 'action',
      width: 230,
      render: (_: unknown, item) => (
        <Space size={0}>
          <Button
            size="small"
            type="link"
            disabled={item.status === 'received' || item.status === 'cancelled'}
            onClick={() => openReceive(item)}
          >
            登记收款
          </Button>
          <Button size="small" type="link" onClick={() => openEdit(item)}>
            编辑
          </Button>
          <Popconfirm
            title="删除该收款节点？"
            description="删除后不再参与统计"
            okText="删除"
            cancelText="取消"
            okButtonProps={{ danger: true }}
            onConfirm={() => void handleDelete(item)}
          >
            <Button size="small" type="link" danger>
              删除
            </Button>
          </Popconfirm>
        </Space>
      )
    }
  ]

  const hasNodes = rows.length > 0

  return (
    <Card
      size="small"
      title="收款节点"
      extra={
        <Space>
          {hasNodes ? (
            <Popconfirm
              title="重新生成收款节点？"
              description="现有节点将被软删除，并按 30/30/30/10 重新生成 4 个节点"
              okText="重新生成"
              cancelText="取消"
              onConfirm={openQuick}
            >
              <Button size="small" icon={<ThunderboltOutlined />}>
                快捷生成 4 节点
              </Button>
            </Popconfirm>
          ) : (
            <Button size="small" icon={<ThunderboltOutlined />} onClick={openQuick} disabled={contractAmount <= 0}>
              快捷生成 4 节点
            </Button>
          )}
          <Button size="small" type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            新增节点
          </Button>
        </Space>
      }
    >
      {error ? (
        <Alert
          type="error"
          showIcon
          message="收款数据加载失败"
          description={error}
          action={
            <Button size="small" onClick={() => void load()}>
              重试
            </Button>
          }
          style={{ marginBottom: 12 }}
        />
      ) : null}

      <Row gutter={[16, 12]} style={{ marginBottom: 12 }}>
        <Col xs={12} sm={6}>
          <Statistic title="合同金额" value={formatMoney(contractAmount)} />
        </Col>
        <Col xs={12} sm={6}>
          <Statistic
            title="已收"
            value={formatMoney(summary?.receivedAmount ?? 0)}
            valueStyle={{ color: '#16A34A' }}
          />
        </Col>
        <Col xs={12} sm={6}>
          <Statistic title="未收" value={formatMoney(summary?.outstanding ?? 0)} />
        </Col>
        <Col xs={12} sm={6}>
          <Tooltip title={`逾期 ${summary?.overdueCount ?? 0} 笔`}>
            <Statistic
              title="逾期金额"
              value={formatMoney(overdueAmount)}
              valueStyle={{ color: overdueAmount > 0 ? '#E5484D' : undefined }}
            />
          </Tooltip>
        </Col>
      </Row>

      {summary && summary.amountMismatch ? (
        <Alert
          style={{ marginBottom: 12 }}
          type="warning"
          showIcon
          message="节点金额合计与合同金额不一致，请检查收款节点"
        />
      ) : null}

      <Table<PaymentItem>
        rowKey="id"
        size="small"
        loading={loading}
        columns={columns}
        dataSource={rows}
        pagination={false}
        scroll={{ x: 1040, y: 320 }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                hasNodes ? '收款节点已全部删除' : '还没有收款节点，可点击「快捷生成 4 节点」或「新增节点」开始'
              }
            />
          )
        }}
      />

      <Modal
        title="新增收款节点"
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
          <Form.Item name="name" label="节点名称" rules={[{ required: true, message: '请填写节点名称' }]}>
            <Input maxLength={100} placeholder="如：预付款、验收款" />
          </Form.Item>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="kind" label="节点类型" rules={[{ required: true, message: '请选择类型' }]}>
                <Select options={KIND_OPTIONS} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="amountYuan" label="金额（元）" rules={[{ required: true, message: '请填写金额' }]}>
                <InputNumber min={0} precision={2} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="plannedDate" label="计划收款日期">
                <DatePicker style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="invoiceStatus" label="开票状态">
                <Select options={INVOICE_OPTIONS} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="conditionDesc" label="付款条件">
            <Input.TextArea rows={2} maxLength={200} placeholder="如：合同签订后 7 个工作日内支付" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="编辑收款节点"
        open={editOpen}
        forceRender
        confirmLoading={submitting}
        onCancel={() => setEditOpen(false)}
        onOk={() => editForm.submit()}
        okText="保存"
        cancelText="取消"
        width={560}
      >
        <Form<EditFormValues> form={editForm} layout="vertical" onFinish={(values) => void submitEdit(values)}>
          <Form.Item name="name" label="节点名称" rules={[{ required: true, message: '请填写节点名称' }]}>
            <Input maxLength={100} />
          </Form.Item>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="kind" label="节点类型" rules={[{ required: true, message: '请选择类型' }]}>
                <Select options={KIND_OPTIONS} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="amountYuan" label="金额（元）" rules={[{ required: true, message: '请填写金额' }]}>
                <InputNumber min={0} precision={2} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="plannedDate" label="计划收款日期">
                <DatePicker style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="invoiceStatus" label="开票状态">
                <Select options={INVOICE_OPTIONS} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="note" label="备注">
            <Input.TextArea rows={2} maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="快捷生成收款节点"
        open={quickOpen}
        forceRender
        confirmLoading={submitting}
        onCancel={() => setQuickOpen(false)}
        onOk={() => quickForm.submit()}
        okText="生成"
        cancelText="取消"
        width={480}
      >
        <Alert
          style={{ marginBottom: 12 }}
          type="info"
          showIcon
          message="按 30% / 30% / 30% / 10% 生成预付款、进度款、验收款、质保金四个节点"
          description={`合同金额 ${formatMoney(contractAmount)}，金额自动四舍五入，尾差计入质保金`}
        />
        <Form<QuickFormValues> form={quickForm} layout="vertical" onFinish={(values) => void submitQuick(values)}>
          <Form.Item name="startDate" label="首个节点计划日期" rules={[{ required: true, message: '请选择日期' }]}>
            <DatePicker style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="intervalDays" label="节点间隔天数" rules={[{ required: true, message: '请填写间隔天数' }]}>
            <InputNumber min={1} max={365} precision={0} style={{ width: '100%' }} addonAfter="天" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="登记收款"
        open={receiving !== null}
        forceRender
        confirmLoading={submitting}
        onCancel={() => setReceiving(null)}
        onOk={() => receiveForm.submit()}
        okText="确认收款"
        cancelText="取消"
        width={520}
      >
        {receiving ? (
          <Alert
            style={{ marginBottom: 12 }}
            type="info"
            showIcon
            message={receiving.name}
            description={
              <span>
                节点金额 {formatMoney(receiving.amount)}，当前已收 {formatMoney(receiving.receivedAmount)}，剩余{' '}
                {formatMoney(receiving.outstanding)}
              </span>
            }
          />
        ) : null}
        <Form<ReceiveFormValues> form={receiveForm} layout="vertical" onFinish={(values) => void submitReceive(values)}>
          <Form.Item
            name="amountYuan"
            label="本次收款金额（元）"
            rules={[{ required: true, message: '请填写本次收款金额' }]}
            extra="可先收部分款项，累计已收会自动重算节点状态"
          >
            <InputNumber min={0} precision={2} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="date" label="收款日期" rules={[{ required: true, message: '请选择收款日期' }]}>
            <DatePicker style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="note" label="备注">
            <Input.TextArea rows={2} maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  )
}
