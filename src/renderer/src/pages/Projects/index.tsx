/**
 * 项目列表（U-03）：筛选条 + 虚拟滚动表格 + 行操作 + 新建项目向导入口。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  Alert,
  Button,
  Checkbox,
  DatePicker,
  Dropdown,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Progress,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  message
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import type { MenuProps } from 'antd'
import dayjs, { type Dayjs } from 'dayjs'
import { DownOutlined, PlusOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons'
import { call } from '@renderer/lib/ipc'
import PageContainer from '@renderer/components/PageContainer'
import { ProjectStatus, toOptions } from '@shared/enums'
import type {
  ProjectListItem,
  ProjectListQuery,
  UpdateProjectInput
} from '@shared/types/project'
import type { ProjectTypeItem } from '@shared/types/template'
import { DATE_FMT, formatDateTime } from '@shared/utils/date'
import { fenToYuanNumber, formatMoney, yuanToFen } from '@shared/utils/money'
import CreateProjectWizard from './CreateProjectWizard'

const STATUS_COLOR: Record<string, string> = {
  not_started: 'default',
  in_progress: 'blue',
  paused: 'orange',
  completed: 'green',
  terminated: 'default'
}

interface FilterState {
  keyword: string
  typeCode?: string
  status: ProjectStatus | 'all'
  sort: NonNullable<ProjectListQuery['sort']>
  includeArchived: boolean
}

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

export default function ProjectsPage(): JSX.Element {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const [filters, setFilters] = useState<FilterState>({
    keyword: '',
    typeCode: undefined,
    status: 'all',
    sort: 'updated',
    includeArchived: false
  })
  const [rows, setRows] = useState<ProjectListItem[]>([])
  const [types, setTypes] = useState<ProjectTypeItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [wizardOpen, setWizardOpen] = useState(false)
  const [editing, setEditing] = useState<ProjectListItem | null>(null)
  const [saving, setSaving] = useState(false)
  const [form] = Form.useForm<EditFormValues>()

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const query: ProjectListQuery = {
        status: filters.status,
        sort: filters.sort,
        includeArchived: filters.includeArchived,
        page: 1,
        pageSize: 1000
      }
      if (filters.keyword.trim()) query.keyword = filters.keyword.trim()
      if (filters.typeCode) query.typeCode = filters.typeCode
      const list = await call('project:list', query, { silent: true })
      setRows(list)
    } catch (err) {
      setError(err instanceof Error ? err.message : '项目列表加载失败')
      setRows([])
    } finally {
      setLoading(false)
    }
  }, [filters])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    call('template:listTypes', {}, { silent: true })
      .then(setTypes)
      .catch(() => setTypes([]))
  }, [])

  // 顶栏「新建」跳转 /projects?new=1
  useEffect(() => {
    if (searchParams.get('new') === '1') {
      setWizardOpen(true)
      const next = new URLSearchParams(searchParams)
      next.delete('new')
      setSearchParams(next, { replace: true })
    }
  }, [searchParams, setSearchParams])

  const hasFilter = Boolean(
    filters.keyword.trim() || filters.typeCode || filters.status !== 'all' || filters.includeArchived
  )

  const resetFilters = (): void => {
    setFilters({ keyword: '', typeCode: undefined, status: 'all', sort: 'updated', includeArchived: false })
  }

  const patchFilter = (patch: Partial<FilterState>): void => {
    setFilters((prev) => ({ ...prev, ...patch }))
  }

  const openEdit = (record: ProjectListItem): void => {
    setEditing(record)
    form.setFieldsValue({
      name: record.name,
      code: record.code ?? undefined,
      typeCode: record.typeCode ?? undefined,
      clientName: record.clientName ?? undefined,
      clientContact: undefined,
      owner: record.owner ?? undefined,
      contractYuan: fenToYuanNumber(record.contractAmount),
      startDate: record.startDate ? dayjs(record.startDate) : undefined,
      endDate: record.endDate ? dayjs(record.endDate) : undefined,
      riskNote: undefined
    })
  }

  const submitEdit = async (): Promise<void> => {
    if (!editing) return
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
      await call('project:update', { id: editing.id, patch })
      message.success('项目已更新')
      setEditing(null)
      await load()
    } catch {
      /* call / validateFields 已提示 */
    } finally {
      setSaving(false)
    }
  }

  const toggleArchive = async (record: ProjectListItem): Promise<void> => {
    try {
      await call('project:archive', { id: record.id, archived: !record.archived })
      message.success(record.archived ? '项目已取消归档' : '项目已归档')
      await load()
    } catch {
      /* 已提示 */
    }
  }

  const changeStatus = async (record: ProjectListItem, status: ProjectStatus, skipUnfinished?: boolean): Promise<void> => {
    try {
      await call('project:setStatus', { id: record.id, status, skipUnfinished })
      message.success(`项目状态已改为「${ProjectStatus[status]}」`)
      await load()
    } catch {
      /* 已提示 */
    }
  }

  const confirmStatus = (record: ProjectListItem, status: ProjectStatus): void => {
    if (status === 'completed') {
      Modal.confirm({
        title: '确认完成项目？',
        content: '是否将该项目下所有未完成的里程碑标记为「已跳过」？',
        okText: '跳过未完成并完成',
        cancelText: '保留未完成',
        onOk: () => changeStatus(record, status, true),
        onCancel: () => changeStatus(record, status, false)
      })
      return
    }
    void changeStatus(record, status)
  }

  const confirmDelete = (record: ProjectListItem): void => {
    Modal.confirm({
      title: '删除项目',
      content: `确定删除项目「${record.name}」吗？项目记录将移入回收站，磁盘上的项目文件夹不会被删除，可在回收站还原。`,
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        try {
          await call('project:delete', { id: record.id })
          message.success('项目已移入回收站')
          await load()
        } catch {
          /* 已提示 */
        }
      }
    })
  }

  const menuItems = (record: ProjectListItem): MenuProps['items'] => [
    { key: 'edit', label: '编辑项目', onClick: () => openEdit(record) },
    {
      key: 'status',
      label: '修改状态',
      children: (Object.keys(ProjectStatus) as ProjectStatus[])
        .filter((status) => status !== record.status)
        .map((status) => ({
          key: `status-${status}`,
          label: ProjectStatus[status],
          onClick: () => confirmStatus(record, status)
        }))
    },
    {
      key: 'archive',
      label: record.archived ? '取消归档' : '归档项目',
      onClick: () => void toggleArchive(record)
    },
    { type: 'divider' },
    { key: 'delete', label: '删除项目', danger: true, onClick: () => confirmDelete(record) }
  ]

  const columns: ColumnsType<ProjectListItem> = useMemo(
    () => [
      {
        title: '项目名称',
        dataIndex: 'name',
        key: 'name',
        fixed: 'left',
        width: 260,
        render: (_value, record) => (
          <Space direction="vertical" size={2}>
            <Space size={6} wrap>
              <Typography.Link onClick={() => navigate(`/projects/${record.id}`)}>
                {record.name}
              </Typography.Link>
              {record.archived ? <Tag>已归档</Tag> : null}
            </Space>
            <Space size={4} wrap>
              {record.typeName ? <Tag color="geekblue">{record.typeName}</Tag> : <Tag>未分类</Tag>}
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {record.relDir}
              </Typography.Text>
            </Space>
          </Space>
        )
      },
      {
        title: '项目编号',
        dataIndex: 'code',
        key: 'code',
        width: 130,
        render: (value: string | null) => value || '--'
      },
      {
        title: '甲方',
        dataIndex: 'clientName',
        key: 'clientName',
        width: 160,
        ellipsis: true,
        render: (value: string | null) => value || '--'
      },
      {
        title: '项目进度',
        dataIndex: 'progressPct',
        key: 'progressPct',
        width: 170,
        render: (_value, record) =>
          record.progressPct == null ? (
            <Typography.Text type="secondary">—</Typography.Text>
          ) : (
            <Space size={6}>
              <Progress
                percent={record.progressPct}
                size="small"
                style={{ width: 90, marginBottom: 0 }}
                strokeColor={record.progressPct >= 100 ? '#52c41a' : undefined}
              />
              <Typography.Text style={{ fontSize: 12 }}>
                {record.stageDone}/{record.stageTotal}
              </Typography.Text>
            </Space>
          )
      },
      {
        title: '当前里程碑',
        dataIndex: 'currentStageName',
        key: 'currentStageName',
        width: 150,
        ellipsis: true,
        render: (value: string | null, record) =>
          value ? (
            <span>{value}</span>
          ) : record.stageTotal > 0 ? (
            <Typography.Text type="secondary">已全部完成</Typography.Text>
          ) : (
            <Typography.Text type="secondary">--</Typography.Text>
          )
      },
      {
        title: '文件数',
        dataIndex: 'fileCount',
        key: 'fileCount',
        width: 90,
        align: 'right',
        render: (value: number) => value
      },
      {
        title: '收款逾期',
        dataIndex: 'overduePaymentCount',
        key: 'overduePaymentCount',
        width: 100,
        align: 'right',
        render: (value: number) =>
          value > 0 ? (
            <Tooltip title="存在已逾期未回款的收款节点">
              <Tag color="red">{value} 笔逾期</Tag>
            </Tooltip>
          ) : (
            <Typography.Text type="secondary">无</Typography.Text>
          )
      },
      {
        title: '合同金额',
        dataIndex: 'contractAmount',
        key: 'contractAmount',
        width: 140,
        align: 'right',
        render: (value: number) => formatMoney(value)
      },
      {
        title: '最近更新',
        dataIndex: 'updatedAt',
        key: 'updatedAt',
        width: 150,
        render: (value: string | null) => formatDateTime(value)
      },
      {
        title: '状态',
        dataIndex: 'status',
        key: 'status',
        width: 100,
        render: (value: ProjectStatus) => <Tag color={STATUS_COLOR[value]}>{ProjectStatus[value]}</Tag>
      },
      {
        title: '操作',
        key: 'actions',
        width: 150,
        fixed: 'right',
        render: (_value, record) => (
          <Space size={2}>
            <Button type="link" size="small" onClick={() => navigate(`/projects/${record.id}`)}>
              打开
            </Button>
            <Dropdown menu={{ items: menuItems(record) }} trigger={['click']}>
              <Button type="link" size="small">
                更多 <DownOutlined />
              </Button>
            </Dropdown>
          </Space>
        )
      }
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [navigate, rows]
  )

  const emptyNode = hasFilter ? (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={
        <Space direction="vertical" size={4}>
          <span>没有符合条件的项目</span>
          <Typography.Text type="secondary">可以尝试调整筛选条件或关键词</Typography.Text>
        </Space>
      }
    >
      <Button onClick={resetFilters}>清除筛选</Button>
    </Empty>
  ) : (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={
        <Space direction="vertical" size={4}>
          <span>还没有项目</span>
          <Typography.Text type="secondary">新建后自动生成目录骨架与里程碑</Typography.Text>
        </Space>
      }
    >
      <Button type="primary" icon={<PlusOutlined />} onClick={() => setWizardOpen(true)}>
        新建项目
      </Button>
    </Empty>
  )

  return (
    <PageContainer
      title="项目"
      subtitle="管理全部项目：新建后自动生成目录骨架与里程碑"
      extra={
        <Button type="primary" icon={<PlusOutlined />} onClick={() => setWizardOpen(true)}>
          新建项目
        </Button>
      }
    >
      <Space wrap style={{ marginBottom: 16 }}>
        <Input.Search
          allowClear
          placeholder="搜索项目名称 / 客户 / 编号"
          style={{ width: 260 }}
          defaultValue={filters.keyword}
          enterButton={<SearchOutlined />}
          onSearch={(value) => patchFilter({ keyword: value })}
        />
        <Select
          allowClear
          placeholder="全部类型"
          style={{ width: 160 }}
          value={filters.typeCode}
          onChange={(value) => patchFilter({ typeCode: value })}
          options={types.map((item) => ({ value: item.code, label: item.name }))}
        />
        <Select
          style={{ width: 130 }}
          value={filters.status}
          onChange={(value) => patchFilter({ status: value })}
          options={[{ value: 'all' as const, label: '全部状态' }, ...toOptions(ProjectStatus)]}
        />
        <Select
          style={{ width: 160 }}
          value={filters.sort}
          onChange={(value) => patchFilter({ sort: value })}
          options={[
            { value: 'updated', label: '最近更新' },
            { value: 'created', label: '创建时间' },
            { value: 'name', label: '项目名称' },
            { value: 'progress', label: '项目进度' },
            { value: 'amount', label: '合同金额' },
            { value: 'lastOpened', label: '最近打开' }
          ]}
        />
        <Checkbox
          checked={filters.includeArchived}
          onChange={(event) => patchFilter({ includeArchived: event.target.checked })}
        >
          显示已归档项目
        </Checkbox>
        <Button icon={<ReloadOutlined />} onClick={() => void load()}>
          刷新
        </Button>
      </Space>

      {error ? (
        <Alert
          type="error"
          showIcon
          message="项目列表加载失败"
          description={error}
          action={
            <Button size="small" onClick={() => void load()}>
              重试
            </Button>
          }
        />
      ) : (
        <Table<ProjectListItem>
          rowKey="id"
          size="middle"
          loading={loading}
          columns={columns}
          dataSource={rows}
          virtual
          scroll={{ x: 1560, y: 520 }}
          pagination={false}
          locale={{ emptyText: loading ? <span /> : emptyNode }}
        />
      )}

      <CreateProjectWizard
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        onCreated={(id) => {
          void load()
          navigate(`/projects/${id}`)
        }}
      />

      <Modal
        open={editing !== null}
        title="编辑项目"
        width={720}
        onCancel={() => setEditing(null)}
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
