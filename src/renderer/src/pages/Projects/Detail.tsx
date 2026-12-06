/**
 * 项目详情（U-04）：头部卡片 + 概览/文档/里程碑/收款/待办/维保 六个页签。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  Alert,
  Button,
  Card,
  Col,
  DatePicker,
  Descriptions,
  Dropdown,
  Empty,
  Form,
  Input,
  InputNumber,
  List,
  Modal,
  Progress,
  Result,
  Row,
  Select,
  Skeleton,
  Space,
  Statistic,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  message
} from 'antd'
import type { MenuProps } from 'antd'
import dayjs, { type Dayjs } from 'dayjs'
import {
  ArrowLeftOutlined,
  DeleteOutlined,
  EditOutlined,
  InboxOutlined,
  MoreOutlined,
  ReloadOutlined
} from '@ant-design/icons'
import { call, IpcError, onEvent } from '@renderer/lib/ipc'
import PageContainer from '@renderer/components/PageContainer'
import ProjectFilesPanel from '@renderer/pages/Files/ProjectFilesPanel'
import ProjectPaymentsPanel from '@renderer/pages/Payments/ProjectPaymentsPanel'
import ProjectMaintenancePanel from '@renderer/pages/Maintenance/ProjectMaintenancePanel'
import ProjectTodosPanel from '@renderer/pages/Todos/ProjectTodosPanel'
import StagePanel from './StagePanel'
import { ProjectStatus, toOptions } from '@shared/enums'
import type { ProjectDetail, UpdateProjectInput } from '@shared/types/project'
import type { ProjectTypeItem } from '@shared/types/template'
import { DATE_FMT, formatDate, formatDateTime } from '@shared/utils/date'
import { fenToYuanNumber, formatMoney, yuanToFen } from '@shared/utils/money'

const STATUS_COLOR: Record<string, string> = {
  not_started: 'default',
  in_progress: 'blue',
  paused: 'orange',
  completed: 'green',
  terminated: 'default'
}

type TabKey = 'overview' | 'files' | 'stages' | 'payments' | 'maintenance' | 'todos'

interface EditFormValues {
  name: string
  code?: string
  typeCode?: string | null
  clientName?: string
  clientContact?: string
  owner?: string
  contractYuan?: number
  startDate?: Dayjs
  endDate?: Dayjs
  riskNote?: string
}

export default function ProjectDetailPage(): JSX.Element {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const projectId = Number(id)

  const [detail, setDetail] = useState<ProjectDetail | null>(null)
  const [types, setTypes] = useState<ProjectTypeItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notFound, setNotFound] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [form] = Form.useForm<EditFormValues>()

  const tab = (searchParams.get('tab') as TabKey | null) ?? 'overview'

  const load = useCallback(async (): Promise<void> => {
    if (!Number.isFinite(projectId) || projectId <= 0) {
      setNotFound(true)
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const result = await call('project:get', { id: projectId }, { silent: true })
      setDetail(result)
      setNotFound(false)
    } catch (err) {
      if (err instanceof IpcError && err.code === 'E_NOT_FOUND') {
        setNotFound(true)
        setDetail(null)
      } else {
        setError(err instanceof Error ? err.message : '项目详情加载失败')
      }
    } finally {
      setLoading(false)
    }
  }, [projectId])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    call('template:listTypes', {}, { silent: true })
      .then(setTypes)
      .catch(() => setTypes([]))
  }, [])

  // 其他页面/面板改动数据后自动刷新头部统计
  useEffect(() => {
    const off = onEvent('evt:data:changed', (payload) => {
      const domain = (payload as { domain?: string }).domain
      if (domain === 'project' || domain === 'stage') void load()
    })
    return off
  }, [load])

  const switchTab = (key: string): void => {
    const next = new URLSearchParams(searchParams)
    next.set('tab', key)
    setSearchParams(next, { replace: true })
  }

  const openEdit = (): void => {
    if (!detail) return
    form.setFieldsValue({
      name: detail.name,
      code: detail.code ?? undefined,
      typeCode: detail.typeCode ?? undefined,
      clientName: detail.clientName ?? undefined,
      clientContact: detail.clientContact ?? undefined,
      owner: detail.owner ?? undefined,
      contractYuan: fenToYuanNumber(detail.contractAmount),
      startDate: detail.startDate ? dayjs(detail.startDate) : undefined,
      endDate: detail.endDate ? dayjs(detail.endDate) : undefined,
      riskNote: detail.riskNote ?? undefined
    })
    setEditOpen(true)
  }

  const submitEdit = async (): Promise<void> => {
    if (!detail) return
    try {
      const values = await form.validateFields()
      const start = values.startDate ? values.startDate.format(DATE_FMT) : null
      const end = values.endDate ? values.endDate.format(DATE_FMT) : null
      if (start && end && end < start) {
        message.error('结束日期不能早于开始日期')
        return
      }
      const patch: UpdateProjectInput['patch'] = {
        name: values.name.trim(),
        code: values.code?.trim() || null,
        typeCode: values.typeCode ?? null,
        clientName: values.clientName?.trim() || null,
        clientContact: values.clientContact?.trim() || null,
        owner: values.owner?.trim() || null,
        contractAmount: yuanToFen(values.contractYuan ?? 0),
        startDate: start,
        endDate: end,
        riskNote: values.riskNote?.trim() || null
      }
      setSaving(true)
      await call('project:update', { id: detail.id, patch })
      message.success('项目已更新')
      setEditOpen(false)
      await load()
    } catch {
      /* 已提示 */
    } finally {
      setSaving(false)
    }
  }

  const toggleArchive = async (): Promise<void> => {
    if (!detail) return
    try {
      await call('project:archive', { id: detail.id, archived: !detail.archived })
      message.success(detail.archived ? '项目已取消归档' : '项目已归档')
      await load()
    } catch {
      /* 已提示 */
    }
  }

  const setStatus = async (status: ProjectStatus, skipUnfinished?: boolean): Promise<void> => {
    if (!detail) return
    try {
      await call('project:setStatus', { id: detail.id, status, skipUnfinished })
      message.success(`项目状态已改为「${ProjectStatus[status]}」`)
      await load()
    } catch {
      /* 已提示 */
    }
  }

  const requestStatus = (status: ProjectStatus): void => {
    if (status === 'completed') {
      Modal.confirm({
        title: '确认完成项目？',
        content: '是否将未完成的里程碑标记为「已跳过」？',
        okText: '跳过未完成并完成',
        cancelText: '保留未完成',
        onOk: () => setStatus(status, true),
        onCancel: () => setStatus(status, false)
      })
      return
    }
    void setStatus(status)
  }

  const confirmDelete = (): void => {
    if (!detail) return
    Modal.confirm({
      title: '删除项目',
      content: `确定删除项目「${detail.name}」吗？项目记录将移入回收站，磁盘上的项目文件夹不会被删除，可在回收站还原。`,
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        try {
          await call('project:delete', { id: detail.id })
          message.success('项目已移入回收站')
          navigate('/projects')
        } catch {
          /* 已提示 */
        }
      }
    })
  }

  const moreMenu: MenuProps['items'] = useMemo(() => {
    if (!detail) return []
    const statusItems = (Object.keys(ProjectStatus) as ProjectStatus[])
      .filter((status) => status !== detail.status)
      .map((status) => ({
        key: `status-${status}`,
        label: `设为「${ProjectStatus[status]}」`,
        onClick: () => requestStatus(status)
      }))
    return [
      { key: 'status', label: '修改状态', children: statusItems },
      {
        key: 'archive',
        label: detail.archived ? '取消归档' : '归档项目',
        onClick: () => void toggleArchive()
      },
      { type: 'divider' },
      { key: 'delete', label: '删除项目', danger: true, icon: <DeleteOutlined />, onClick: confirmDelete }
    ]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail])

  if (loading && !detail) {
    return (
      <PageContainer title="项目详情">
        <Card>
          <Skeleton active paragraph={{ rows: 6 }} />
        </Card>
      </PageContainer>
    )
  }

  if (notFound) {
    return (
      <PageContainer title="项目详情">
        <Result
          status="404"
          title="项目不存在"
          subTitle="该项目可能已被删除，或链接中的编号不正确。"
          extra={
            <Button type="primary" onClick={() => navigate('/projects')}>
              返回项目列表
            </Button>
          }
        />
      </PageContainer>
    )
  }

  if (error || !detail) {
    return (
      <PageContainer title="项目详情">
        <Alert
          type="error"
          showIcon
          message="项目详情加载失败"
          description={error ?? '未知错误'}
          action={
            <Space>
              <Button size="small" onClick={() => void load()}>
                重试
              </Button>
              <Button size="small" type="link" onClick={() => navigate('/projects')}>
                返回列表
              </Button>
            </Space>
          }
        />
      </PageContainer>
    )
  }

  const overview = (
    <Row gutter={16}>
      <Col span={14}>
        <Card size="small" title="基本信息" style={{ marginBottom: 16 }}>
          <Descriptions column={2} size="small" bordered>
            <Descriptions.Item label="项目编号">{detail.code || '--'}</Descriptions.Item>
            <Descriptions.Item label="项目类型">{detail.typeName || '未分类'}</Descriptions.Item>
            <Descriptions.Item label="甲方单位">{detail.clientName || '--'}</Descriptions.Item>
            <Descriptions.Item label="甲方联系人">{detail.clientContact || '--'}</Descriptions.Item>
            <Descriptions.Item label="负责人">{detail.owner || '--'}</Descriptions.Item>
            <Descriptions.Item label="合同金额">{formatMoney(detail.contractAmount)}</Descriptions.Item>
            <Descriptions.Item label="开始日期">{formatDate(detail.startDate)}</Descriptions.Item>
            <Descriptions.Item label="结束日期">{formatDate(detail.endDate)}</Descriptions.Item>
            <Descriptions.Item label="项目目录" span={2}>
              <Typography.Text copyable>{detail.relDir}</Typography.Text>
            </Descriptions.Item>
            <Descriptions.Item label="创建时间" span={2}>
              {formatDateTime(detail.createdAt)}
            </Descriptions.Item>
            <Descriptions.Item label="风险备注" span={2}>
              {detail.riskNote ? (
                <Typography.Text type="danger">{detail.riskNote}</Typography.Text>
              ) : (
                '--'
              )}
            </Descriptions.Item>
          </Descriptions>
        </Card>

        <Card
          size="small"
          title="里程碑摘要"
          extra={
            <Button type="link" size="small" onClick={() => switchTab('stages')}>
              查看全部
            </Button>
          }
          style={{ marginBottom: 16 }}
        >
          {detail.progressPct == null ? (
            <Typography.Text type="secondary">尚未设置里程碑</Typography.Text>
          ) : (
            <Space direction="vertical" size={8} style={{ width: '100%' }}>
              <Progress
                percent={detail.progressPct}
                strokeColor={detail.progressPct >= 100 ? '#52c41a' : undefined}
              />
              <Space size={16} wrap>
                <Typography.Text type="secondary">
                  已完成 {detail.stageDone} / 共 {detail.stageTotal} 个
                </Typography.Text>
                {detail.currentStageName ? (
                  <Typography.Text>
                    当前里程碑：<Typography.Text strong>{detail.currentStageName}</Typography.Text>
                  </Typography.Text>
                ) : null}
              </Space>
            </Space>
          )}
        </Card>

        <Card
          size="small"
          title="最近文件"
          extra={
            <Button type="link" size="small" onClick={() => switchTab('files')}>
              查看文档
            </Button>
          }
        >
          {detail.recentFiles.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该项目还没有归档文件" />
          ) : (
            <List
              size="small"
              dataSource={detail.recentFiles}
              renderItem={(file) => (
                <List.Item>
                  <Space direction="vertical" size={0} style={{ width: '100%' }}>
                    <Space size={6} wrap>
                      <Typography.Text>{file.name}</Typography.Text>
                      <Tag>{formatBytes(file.size)}</Tag>
                    </Space>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {file.relPath} · {formatDateTime(file.mtime)}
                    </Typography.Text>
                  </Space>
                </List.Item>
              )}
            />
          )}
        </Card>
      </Col>

      <Col span={10}>
        <Card size="small" title="收款摘要" style={{ marginBottom: 16 }}>
          <Row gutter={[12, 12]}>
            <Col span={12}>
              <Statistic title="合同金额" value={fenToYuanNumber(detail.contractAmount)} precision={2} prefix="¥" />
            </Col>
            <Col span={12}>
              <Statistic
                title="已回款"
                value={fenToYuanNumber(detail.paymentReceivedAmount)}
                precision={2}
                prefix="¥"
                valueStyle={{ color: '#3f8600' }}
              />
            </Col>
            <Col span={12}>
              <Statistic
                title="未回款"
                value={fenToYuanNumber(detail.paymentOutstandingAmount)}
                precision={2}
                prefix="¥"
                valueStyle={{ color: '#cf1322' }}
              />
            </Col>
            <Col span={12}>
              <Statistic title="逾期收款节点" value={detail.overduePaymentCount} suffix="笔" />
            </Col>
          </Row>
          <Button type="link" size="small" style={{ paddingLeft: 0, marginTop: 8 }} onClick={() => switchTab('payments')}>
            查看收款计划
          </Button>
        </Card>

        <Card size="small" title="资料齐全度" style={{ marginBottom: 16 }}>
          <Progress
            type="circle"
            size={90}
            percent={detail.readiness.readyPct ?? 0}
            format={() => (detail.readiness.readyPct == null ? '—' : `${detail.readiness.readyPct}%`)}
          />
          <div style={{ marginTop: 12 }}>
            <Typography.Text type="secondary">
              必备资料 {detail.readiness.requiredReady}/{detail.readiness.requiredTotal}
            </Typography.Text>
          </div>
        </Card>

        <Card size="small" title="其他信息">
          <Space direction="vertical" size={10} style={{ width: '100%' }}>
            <Space>
              <InboxOutlined />
              <Typography.Text>未完成待办 {detail.todoOpenCount} 项</Typography.Text>
              <Button type="link" size="small" onClick={() => switchTab('todos')}>
                查看
              </Button>
            </Space>
            <Space>
              <Typography.Text type="secondary">维保状态：</Typography.Text>
              <Typography.Text>{detail.maintenanceStatusLabel ?? '暂无维保'}</Typography.Text>
              {detail.maintenanceEndDate ? (
                <Typography.Text type="secondary">至 {formatDate(detail.maintenanceEndDate)}</Typography.Text>
              ) : null}
            </Space>
            <Space>
              <Typography.Text type="secondary">最近更新：</Typography.Text>
              <Typography.Text>{formatDateTime(detail.updatedAt)}</Typography.Text>
            </Space>
          </Space>
        </Card>
      </Col>
    </Row>
  )

  return (
    <PageContainer
      title={
        <Space size={8} wrap>
          <Button type="text" icon={<ArrowLeftOutlined />} onClick={() => navigate('/projects')} />
          <span>{detail.name}</span>
          <Tag color={STATUS_COLOR[detail.status]}>{ProjectStatus[detail.status]}</Tag>
          {detail.archived ? <Tag>已归档</Tag> : null}
          {detail.typeName ? <Tag color="geekblue">{detail.typeName}</Tag> : null}
        </Space>
      }
      subtitle={
        <Space size={16} wrap>
          <span>
            资料齐全度 必备资料 {detail.readiness.requiredReady}/{detail.readiness.requiredTotal}
            {detail.readiness.readyPct != null ? `（${detail.readiness.readyPct}%）` : '（—）'}
          </span>
          <span>甲方：{detail.clientName || '--'}</span>
          <span>合同金额：{formatMoney(detail.contractAmount)}</span>
          <span>
            起止：{formatDate(detail.startDate)} 至 {formatDate(detail.endDate)}
          </span>
          {detail.currentStageName ? <span>当前里程碑：{detail.currentStageName}</span> : null}
        </Space>
      }
      extra={
        <Space>
          <Button icon={<ReloadOutlined />} onClick={() => void load()}>
            刷新
          </Button>
          <Button icon={<EditOutlined />} onClick={openEdit}>
            编辑
          </Button>
          <Button onClick={() => void toggleArchive()}>{detail.archived ? '取消归档' : '归档'}</Button>
          <Dropdown menu={{ items: moreMenu }} trigger={['click']}>
            <Button icon={<MoreOutlined />}>更多</Button>
          </Dropdown>
        </Space>
      }
    >
      {detail.progressPct != null ? (
        <Card size="small" style={{ marginBottom: 16 }}>
          <Space size={16} wrap style={{ width: '100%' }}>
            <Typography.Text type="secondary">项目进度</Typography.Text>
            <Progress percent={detail.progressPct} style={{ flex: 1, minWidth: 240, marginBottom: 0 }} />
            <Typography.Text type="secondary">
              里程碑 {detail.stageDone}/{detail.stageTotal}
            </Typography.Text>
          </Space>
        </Card>
      ) : null}

      <Tabs
        activeKey={tab}
        onChange={switchTab}
        destroyInactiveTabPane
        items={[
          { key: 'overview', label: '概览', children: overview },
          {
            key: 'files',
            label: '文档',
            children: <ProjectFilesPanel projectId={detail.id} onChanged={() => void load()} />
          },
          {
            key: 'stages',
            label: '里程碑',
            children: <StagePanel projectId={detail.id} onChanged={() => void load()} />
          },
          {
            key: 'payments',
            label: '收款',
            children: (
              <ProjectPaymentsPanel
                projectId={detail.id}
                contractAmount={detail.contractAmount}
                onChanged={() => void load()}
              />
            )
          },
          {
            key: 'todos',
            label: '待办',
            children: <ProjectTodosPanel projectId={detail.id} onChanged={() => void load()} />
          },
          {
            key: 'maintenance',
            label: '维保',
            children: <ProjectMaintenancePanel projectId={detail.id} onChanged={() => void load()} />
          }
        ]}
      />

      <Modal
        open={editOpen}
        title="编辑项目"
        width={720}
        onCancel={() => setEditOpen(false)}
        onOk={() => void submitEdit()}
        confirmLoading={saving}
        okText="保存"
        cancelText="取消"
        destroyOnClose
      >
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item
            name="name"
            label="项目名称"
            rules={[
              { required: true, whitespace: true, message: '请输入项目名称' },
              { max: 100, message: '项目名称不能超过 100 个字符' }
            ]}
          >
            <Input maxLength={100} />
          </Form.Item>
          <Space size={16} style={{ display: 'flex' }}>
            <Form.Item name="code" label="项目编号" style={{ flex: 1, minWidth: 200 }}>
              <Input maxLength={50} placeholder="选填" />
            </Form.Item>
            <Form.Item name="typeCode" label="项目类型" style={{ flex: 1, minWidth: 200 }}>
              <Select
                allowClear
                placeholder="未分类"
                options={types.map((item) => ({ value: item.code, label: item.name }))}
              />
            </Form.Item>
          </Space>
          <Space size={16} style={{ display: 'flex' }}>
            <Form.Item name="clientName" label="甲方单位" style={{ flex: 1, minWidth: 200 }}>
              <Input maxLength={100} placeholder="选填" />
            </Form.Item>
            <Form.Item name="clientContact" label="甲方联系人" style={{ flex: 1, minWidth: 200 }}>
              <Input maxLength={100} placeholder="选填" />
            </Form.Item>
          </Space>
          <Space size={16} style={{ display: 'flex' }}>
            <Form.Item name="contractYuan" label="合同金额（元）" style={{ flex: 1, minWidth: 200 }}>
              <InputNumber min={0} precision={2} style={{ width: '100%' }} addonAfter="元" />
            </Form.Item>
            <Form.Item name="owner" label="负责人" style={{ flex: 1, minWidth: 200 }}>
              <Input maxLength={50} placeholder="选填" />
            </Form.Item>
          </Space>
          <Space size={16} style={{ display: 'flex' }}>
            <Form.Item name="startDate" label="开始日期" style={{ flex: 1, minWidth: 200 }}>
              <DatePicker style={{ width: '100%' }} format={DATE_FMT} />
            </Form.Item>
            <Form.Item name="endDate" label="结束日期" style={{ flex: 1, minWidth: 200 }}>
              <DatePicker style={{ width: '100%' }} format={DATE_FMT} />
            </Form.Item>
          </Space>
          <Form.Item name="riskNote" label="风险备注">
            <Input.TextArea rows={3} maxLength={2000} placeholder="选填" />
          </Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  )
}

function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = size
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`
}
