/**
 * 收款中心（U-07）：合同总额/已收/未收/逾期统计卡 + 待回款/已回款/逾期/未来 30/60/90 天 Tabs。
 * 逾期不落库：由主进程按本地今天与计划日期计算 overdue / overdueDays。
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
  Tabs,
  Tag,
  message
} from 'antd'
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import dayjs from 'dayjs'
import PageContainer from '@renderer/components/PageContainer'
import { call } from '@renderer/lib/ipc'
import { InvoiceStatus, PaymentKind, PaymentStatus, toOptions } from '@shared/enums'
import type { CreatePaymentInput, PaymentItem, PaymentListQuery, PaymentSummary, UpdatePaymentInput } from '@shared/types/payment'
import type { ProjectListItem } from '@shared/types/project'
import { fenToYuanNumber, formatMoney, yuanToFen } from '@shared/utils/money'
import { DATE_FMT, formatDate } from '@shared/utils/date'

type TabKey = 'pending' | 'received' | 'overdue' | '30' | '60' | '90'

interface PaymentFormValues {
  projectId: number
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

const KIND_OPTIONS = toOptions(PaymentKind)
const INVOICE_OPTIONS = toOptions(InvoiceStatus)

const STATUS_COLOR: Record<PaymentStatus, string> = {
  pending: 'orange',
  partial: 'blue',
  received: 'green',
  cancelled: 'default'
}

function renderStatus(item: PaymentItem): JSX.Element {
  if (item.overdue) {
    return (
      <Tag color="red">
        已逾期 {item.overdueDays} 天
      </Tag>
    )
  }
  if (item.status === 'received') return <Tag color="green">已回款</Tag>
  return <Tag color={STATUS_COLOR[item.status]}>{PaymentStatus[item.status]}</Tag>
}

function emptyTextOf(tab: TabKey): string {
  if (tab === 'pending') return '还没有待回款的收款节点，可在项目详情里新增节点或使用快捷生成'
  if (tab === 'received') return '还没有已回款的节点，登记收款后会自动归入这里'
  if (tab === 'overdue') return '没有逾期收款，保持得不错'
  return `未来 ${tab} 天内没有到期收款`
}

export default function PaymentsPage(): JSX.Element {
  const [tab, setTab] = useState<TabKey>('pending')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [rows, setRows] = useState<PaymentItem[]>([])
  const [overdueRows, setOverdueRows] = useState<PaymentItem[]>([])
  const [summary, setSummary] = useState<PaymentSummary | null>(null)
  const [projects, setProjects] = useState<ProjectListItem[]>([])

  const [createOpen, setCreateOpen] = useState(false)
  const [editing, setEditing] = useState<PaymentItem | null>(null)
  const [receiving, setReceiving] = useState<PaymentItem | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const [createForm] = Form.useForm<PaymentFormValues>()
  const [editForm] = Form.useForm<EditFormValues>()
  const [receiveForm] = Form.useForm<ReceiveFormValues>()

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const query: PaymentListQuery = { page: 1, pageSize: 500 }
      if (tab === 'pending') query.status = 'open'
      if (tab === 'received') query.status = 'received'
      if (tab === '30' || tab === '60' || tab === '90') {
        query.status = 'open'
        query.window = Number(tab) as 30 | 60 | 90
      }
      const [summaryData, overdueData, listData] = await Promise.all([
        call('payment:summary', {}, { silent: true }),
        call('payment:overdue', {}, { silent: true }),
        tab === 'overdue' ? Promise.resolve(null) : call('payment:list', query, { silent: true })
      ])
      setSummary(summaryData)
      setOverdueRows(overdueData)
      setRows(tab === 'overdue' ? overdueData : listData?.rows ?? [])
    } catch (e) {
      setError(e instanceof Error ? e.message : '收款数据加载失败')
    } finally {
      setLoading(false)
    }
  }, [tab])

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

  const overdueAmount = useMemo(
    () => overdueRows.reduce((sum, item) => sum + item.outstanding, 0),
    [overdueRows]
  )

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
  }

  const openReceive = (item: PaymentItem): void => {
    setReceiving(item)
    receiveForm.setFieldsValue({
      amountYuan: fenToYuanNumber(item.outstanding),
      date: dayjs(),
      note: undefined
    })
  }

  const submitCreate = async (values: PaymentFormValues): Promise<void> => {
    setSubmitting(true)
    try {
      const payload: CreatePaymentInput = {
        projectId: values.projectId,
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
      setEditing(null)
      await load()
    } catch {
      /* 失败已由 call 统一提示 */
    } finally {
      setSubmitting(false)
    }
  }

  const submitReceive = async (values: ReceiveFormValues): Promise<void> => {
    if (!receiving) return
    const addFen = yuanToFen(values.amountYuan)
    const total = receiving.receivedAmount + addFen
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
    } catch {
      /* 失败已由 call 统一提示 */
    }
  }

  const columns: ColumnsType<PaymentItem> = [
    {
      title: '项目',
      dataIndex: 'projectName',
      key: 'projectName',
      width: 180,
      ellipsis: true,
      render: (value: string | undefined, item) => value ?? `项目 #${item.projectId}`
    },
    {
      title: '节点',
      dataIndex: 'name',
      key: 'name',
      width: 200,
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
      width: 130,
      render: (value: string | null) => formatDate(value)
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 140,
      render: (_: PaymentStatus, item) => renderStatus(item)
    },
    {
      title: '操作',
      key: 'action',
      width: 230,
      fixed: 'right',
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
            description="删除后不再参与统计，可在回收站记录中追溯"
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

  return (
    <PageContainer
      title="收款中心"
      subtitle="按计划日期跟踪收款节点；逾期与未来 30/60/90 天视图按本地日期计算"
      extra={
        <Space>
          <Button icon={<ReloadOutlined />} onClick={() => void load()}>
            刷新
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate} disabled={projects.length === 0}>
            新建收款节点
          </Button>
        </Space>
      }
    >
      <Row gutter={[16, 16]}>
        <Col xs={24} sm={12} xl={6}>
          <Card size="small">
            <Statistic title="合同总额" value={formatMoney(summary?.contractAmount ?? 0)} />
          </Card>
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <Card size="small">
            <Statistic
              title="已收金额"
              value={formatMoney(summary?.receivedAmount ?? 0)}
              valueStyle={{ color: '#16A34A' }}
            />
            <div style={{ color: '#8c8c8c', fontSize: 12 }}>
              回款率 {summary && summary.contractAmount > 0 ? `${summary.receivedPct}%` : '—'}
            </div>
          </Card>
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <Card size="small">
            <Statistic title="未收金额" value={formatMoney(summary?.outstanding ?? 0)} />
            <div style={{ color: '#8c8c8c', fontSize: 12 }}>共 {summary?.nodeCount ?? 0} 个节点</div>
          </Card>
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <Card size="small">
            <Statistic
              title="逾期金额"
              value={formatMoney(overdueAmount)}
              valueStyle={{ color: overdueAmount > 0 ? '#E5484D' : undefined }}
            />
            <div style={{ color: '#8c8c8c', fontSize: 12 }}>共 {overdueRows.length} 笔逾期</div>
          </Card>
        </Col>
      </Row>

      {error ? (
        <Alert
          style={{ marginTop: 16 }}
          type="error"
          showIcon
          message="收款数据加载失败"
          description={error}
          action={
            <Button size="small" onClick={() => void load()}>
              重试
            </Button>
          }
        />
      ) : null}

      <Card size="small" style={{ marginTop: 16 }}>
        <Tabs
          activeKey={tab}
          onChange={(key) => setTab(key as TabKey)}
          items={[
            { key: 'pending', label: '待回款' },
            { key: 'received', label: '已回款' },
            { key: 'overdue', label: `逾期${overdueRows.length > 0 ? `（${overdueRows.length}）` : ''}` },
            { key: '30', label: '未来 30 天' },
            { key: '60', label: '未来 60 天' },
            { key: '90', label: '未来 90 天' }
          ]}
        />
        <Table<PaymentItem>
          rowKey="id"
          size="middle"
          loading={loading}
          columns={columns}
          dataSource={rows}
          virtual
          scroll={{ x: 1280, y: 480 }}
          pagination={false}
          locale={{
            emptyText: (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyTextOf(tab)} style={{ padding: 24 }} />
            )
          }}
        />
      </Card>

      <Modal
        title="新建收款节点"
        open={createOpen}
        forceRender
        confirmLoading={submitting}
        onCancel={() => setCreateOpen(false)}
        onOk={() => createForm.submit()}
        okText="保存"
        cancelText="取消"
        width={560}
      >
        <Form<PaymentFormValues> form={createForm} layout="vertical" onFinish={(values) => void submitCreate(values)}>
          <Form.Item name="projectId" label="所属项目" rules={[{ required: true, message: '请选择项目' }]}>
            <Select
              showSearch
              optionFilterProp="label"
              placeholder="选择项目"
              options={projects.map((p) => ({ value: p.id, label: p.code ? `${p.name}（${p.code}）` : p.name }))}
            />
          </Form.Item>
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
                <InputNumber min={0} precision={2} style={{ width: '100%' }} placeholder="0.00" />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="plannedDate" label="计划收款日期">
                <DatePicker style={{ width: '100%' }} placeholder="选择日期" />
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
                <DatePicker style={{ width: '100%' }} placeholder="选择日期" />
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
            message={`${receiving.projectName ?? ''} · ${receiving.name}`}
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
            <InputNumber min={0} precision={2} style={{ width: '100%' }} placeholder="0.00" />
          </Form.Item>
          <Form.Item name="date" label="收款日期" rules={[{ required: true, message: '请选择收款日期' }]}>
            <DatePicker style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="note" label="备注">
            <Input.TextArea rows={2} maxLength={500} placeholder="如：银行转账流水号" />
          </Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  )
}
