/**
 * 模板管理（T1-06）：左侧项目类型 + 右侧「目录节点 / 里程碑模板 / 复制与补齐」。
 * 说明：模板修改只影响之后新建的项目，已建项目可通过「按模板补齐」追加缺失节点。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Empty,
  Form,
  Input,
  InputNumber,
  List,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  message
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  ThunderboltOutlined
} from '@ant-design/icons'
import { call } from '@renderer/lib/ipc'
import PageContainer from '@renderer/components/PageContainer'
import type {
  CreateTypeInput,
  FillMissingResult,
  ProjectTypeItem,
  TemplateKind,
  TemplateNode,
  UpdateTemplateNodeInput
} from '@shared/types/template'
import type { ProjectListItem } from '@shared/types/project'

type TabKey = 'dir' | 'stage' | 'tools'

interface NodeFormValues {
  name: string
  dirName?: string
  required: boolean
  note?: string
  plannedOffsetDays?: number | null
}

interface TypeFormValues {
  name: string
  description?: string
  cloneFromCode?: string
}

export default function TemplatesPage(): JSX.Element {
  const [types, setTypes] = useState<ProjectTypeItem[]>([])
  const [typesLoading, setTypesLoading] = useState(true)
  const [typesError, setTypesError] = useState<string | null>(null)
  const [activeCode, setActiveCode] = useState<string | null>(null)
  const [tab, setTab] = useState<TabKey>('dir')
  const kind: TemplateKind = tab === 'stage' ? 'stage' : 'dir'
  const [nodes, setNodes] = useState<TemplateNode[]>([])
  const [nodesLoading, setNodesLoading] = useState(false)
  const [nodesError, setNodesError] = useState<string | null>(null)
  const [nodeModalOpen, setNodeModalOpen] = useState(false)
  const [editingNode, setEditingNode] = useState<TemplateNode | null>(null)
  const [typeModalOpen, setTypeModalOpen] = useState(false)
  const [editingType, setEditingType] = useState<ProjectTypeItem | null>(null)
  const [cloneOpen, setCloneOpen] = useState(false)
  const [projects, setProjects] = useState<ProjectListItem[]>([])
  const [fillProjectId, setFillProjectId] = useState<number | undefined>(undefined)
  const [saving, setSaving] = useState(false)
  const [nodeForm] = Form.useForm<NodeFormValues>()
  const [typeForm] = Form.useForm<TypeFormValues>()
  const [cloneForm] = Form.useForm<{ name: string }>()

  const activeType = useMemo(
    () => types.find((item) => item.code === activeCode) ?? null,
    [types, activeCode]
  )

  const loadTypes = useCallback(async (): Promise<void> => {
    setTypesLoading(true)
    setTypesError(null)
    try {
      const list = await call('template:listTypes', {}, { silent: true })
      setTypes(list)
      setActiveCode((prev) => {
        if (prev && list.some((item) => item.code === prev)) return prev
        return list.find((item) => item.code === 'generic')?.code ?? list[0]?.code ?? null
      })
    } catch (err) {
      setTypesError(err instanceof Error ? err.message : '项目类型加载失败')
      setTypes([])
    } finally {
      setTypesLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadTypes()
    call('project:list', { page: 1, pageSize: 500, status: 'all' }, { silent: true })
      .then(setProjects)
      .catch(() => setProjects([]))
  }, [loadTypes])

  const loadNodes = useCallback(
    async (code: string | null, templateKind: TemplateKind): Promise<void> => {
      if (!code) {
        setNodes([])
        return
      }
      setNodesLoading(true)
      setNodesError(null)
      try {
        const list = await call('template:list', { kind: templateKind, typeCode: code }, { silent: true })
        setNodes(list)
      } catch (err) {
        setNodesError(err instanceof Error ? err.message : '模板节点加载失败')
        setNodes([])
      } finally {
        setNodesLoading(false)
      }
    },
    []
  )

  useEffect(() => {
    void loadNodes(activeCode, kind)
  }, [activeCode, kind, loadNodes])

  const refreshAll = async (): Promise<void> => {
    await loadTypes()
    await loadNodes(activeCode, kind)
  }

  const openCreateNode = (): void => {
    nodeForm.resetFields()
    nodeForm.setFieldsValue({ required: true })
    setEditingNode(null)
    setNodeModalOpen(true)
  }

  const openEditNode = (node: TemplateNode): void => {
    nodeForm.setFieldsValue({
      name: node.name,
      dirName: node.dirName ?? undefined,
      required: node.required,
      note: node.note ?? undefined,
      plannedOffsetDays: node.plannedOffsetDays
    })
    setEditingNode(node)
    setNodeModalOpen(true)
  }

  const submitNode = async (): Promise<void> => {
    if (!activeType) return
    try {
      const values = await nodeForm.validateFields()
      setSaving(true)
      if (editingNode) {
        const patch: UpdateTemplateNodeInput['patch'] = { required: values.required }
        if (!editingNode.isSystem) {
          patch.name = values.name.trim()
          if (kind === 'dir') patch.dirName = (values.dirName ?? values.name).trim()
          patch.note = values.note?.trim() || null
        }
        if (kind === 'stage') patch.plannedOffsetDays = values.plannedOffsetDays ?? null
        await call('template:update', { id: editingNode.id, patch })
        message.success('模板节点已更新')
      } else {
        await call('template:create', {
          typeCode: activeType.code,
          kind,
          node: {
            name: values.name.trim(),
            dirName: kind === 'dir' ? (values.dirName ?? values.name).trim() : undefined,
            required: values.required,
            note: values.note?.trim() || null,
            plannedOffsetDays: kind === 'stage' ? values.plannedOffsetDays ?? null : undefined
          }
        })
        message.success('模板节点已新增')
      }
      setNodeModalOpen(false)
      setEditingNode(null)
      await refreshAll()
    } catch {
      /* 已提示 */
    } finally {
      setSaving(false)
    }
  }

  const removeNode = async (node: TemplateNode): Promise<void> => {
    try {
      await call('template:delete', { id: node.id, kind })
      message.success('模板节点已删除')
      await refreshAll()
    } catch {
      /* 已提示 */
    }
  }

  const moveNode = async (index: number, delta: number): Promise<void> => {
    const target = index + delta
    if (target < 0 || target >= nodes.length) return
    const ordered = nodes.map((item) => item.id)
    const [moved] = ordered.splice(index, 1)
    ordered.splice(target, 0, moved)
    try {
      await call('template:reorder', { kind, orderedIds: ordered })
      await loadNodes(activeCode, kind)
    } catch {
      /* 已提示 */
    }
  }

  const submitType = async (): Promise<void> => {
    try {
      const values = await typeForm.validateFields()
      setSaving(true)
      if (editingType) {
        await call('template:updateType', {
          id: editingType.id,
          patch: { name: values.name.trim(), description: values.description?.trim() || null }
        })
        message.success('项目类型已更新')
      } else {
        const payload: CreateTypeInput = {
          name: values.name.trim(),
          description: values.description?.trim() || null,
          cloneFromCode: values.cloneFromCode
        }
        const created = await call('template:createType', payload)
        message.success('项目类型已创建')
        setActiveCode(created.code)
      }
      setTypeModalOpen(false)
      setEditingType(null)
      await loadTypes()
    } catch {
      /* 已提示 */
    } finally {
      setSaving(false)
    }
  }

  const removeType = (item: ProjectTypeItem): void => {
    Modal.confirm({
      title: '删除项目类型',
      content:
        item.projectCount && item.projectCount > 0
          ? `该类型下还有 ${item.projectCount} 个项目，删除后这些项目将回落为「通用项目」。确定删除吗？`
          : '确定删除该类型及其模板吗？（不影响已建项目的目录与里程碑）',
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        try {
          await call('template:deleteType', { id: item.id, fallbackToGeneric: true })
          message.success('项目类型已删除')
          if (activeCode === item.code) setActiveCode(null)
          await loadTypes()
        } catch {
          /* 已提示 */
        }
      }
    })
  }

  const submitClone = async (): Promise<void> => {
    if (!activeType) return
    try {
      const values = await cloneForm.validateFields()
      setSaving(true)
      const created = await call('template:clone', { typeCode: activeType.code, name: values.name.trim() })
      message.success('模板已复制为新类型')
      setCloneOpen(false)
      setActiveCode(created.code)
      await loadTypes()
    } catch {
      /* 已提示 */
    } finally {
      setSaving(false)
    }
  }

  const fillMissing = async (): Promise<void> => {
    if (!fillProjectId) {
      message.error('请选择要补齐的项目')
      return
    }
    setSaving(true)
    try {
      const result: FillMissingResult = await call('template:fillMissing', { projectId: fillProjectId })
      if (result.addedDirs === 0 && result.addedStages === 0) {
        message.info('该项目已具备模板中的全部节点与里程碑')
      } else {
        message.success(`补齐完成：新增目录 ${result.addedDirs} 个，新增里程碑 ${result.addedStages} 个`)
      }
    } catch {
      /* 已提示 */
    } finally {
      setSaving(false)
    }
  }

  const extraColumns: ColumnsType<TemplateNode> =
    kind === 'dir'
      ? [
          {
            title: '目录名',
            dataIndex: 'dirName',
            width: 200,
            render: (value: string | null) => value || '--'
          }
        ]
      : [
          {
            title: '计划偏移天数',
            dataIndex: 'plannedOffsetDays',
            width: 140,
            render: (value: number | null) =>
              value == null ? <Typography.Text type="secondary">不排期</Typography.Text> : `${value} 天`
          }
        ]

  const nodeColumns: ColumnsType<TemplateNode> = [
    {
      title: '序号',
      dataIndex: 'seq',
      width: 70,
      align: 'center'
    },
    {
      title: kind === 'dir' ? '节点名称' : '里程碑名称',
      dataIndex: 'name',
      render: (value: string, record) => (
        <Space size={6} wrap>
          <span>{value}</span>
          {record.isSystem ? (
            <Tooltip title="系统内置节点不可重命名、排序或删除">
              <Tag>系统</Tag>
            </Tooltip>
          ) : null}
          {record.required ? <Tag color="blue">必备</Tag> : null}
        </Space>
      )
    },
    ...extraColumns,
    {
      title: '备注',
      dataIndex: 'note',
      ellipsis: true,
      render: (value: string | null) => value || '--'
    },
    {
      title: '操作',
      key: 'actions',
      width: 260,
      render: (_value, record, index) => (
        <Space size={0} wrap>
          <Button
            type="link"
            size="small"
            icon={<ArrowUpOutlined />}
            disabled={index === 0 || record.isSystem}
            onClick={() => void moveNode(index, -1)}
          />
          <Button
            type="link"
            size="small"
            icon={<ArrowDownOutlined />}
            disabled={index === nodes.length - 1 || record.isSystem}
            onClick={() => void moveNode(index, 1)}
          />
          <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEditNode(record)}>
            编辑
          </Button>
          <Tooltip title={record.isSystem ? '系统内置节点不可删除' : undefined}>
            <Popconfirm
              title="删除模板节点"
              description={`确定删除「${record.name}」吗？`}
              okText="删除"
              okButtonProps={{ danger: true }}
              cancelText="取消"
              disabled={record.isSystem}
              onConfirm={() => void removeNode(record)}
            >
              <Button type="link" size="small" danger icon={<DeleteOutlined />} disabled={record.isSystem}>
                删除
              </Button>
            </Popconfirm>
          </Tooltip>
        </Space>
      )
    }
  ]

  const nodePanel = (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      <Space wrap style={{ justifyContent: 'space-between', width: '100%' }}>
        <Typography.Text type="secondary">
          {kind === 'dir'
            ? '目录模板决定新建项目时自动创建的文件夹结构；必备节点会参与资料齐全度统计。'
            : '里程碑模板决定新建项目时自动生成的里程碑；计划偏移天数相对项目开始日期计算。'}
        </Typography.Text>
        <Button type="primary" icon={<PlusOutlined />} disabled={!activeType} onClick={openCreateNode}>
          新增{kind === 'dir' ? '目录节点' : '里程碑模板'}
        </Button>
      </Space>
      {nodesError ? (
        <Alert
          type="error"
          showIcon
          message="模板节点加载失败"
          description={nodesError}
          action={
            <Button size="small" onClick={() => void loadNodes(activeCode, kind)}>
              重试
            </Button>
          }
        />
      ) : (
        <Table<TemplateNode>
          rowKey="id"
          size="middle"
          loading={nodesLoading}
          columns={nodeColumns}
          dataSource={nodes}
          pagination={false}
          virtual
          scroll={{ x: 960, y: 460 }}
          locale={{
            emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该类型还没有模板节点" />
          }}
        />
      )}
    </Space>
  )

  return (
    <PageContainer
      title="模板管理"
      subtitle="维护项目类型及其目录骨架、里程碑模板；修改只影响之后新建的项目"
      extra={
        <Button
          icon={<PlusOutlined />}
          onClick={() => {
            typeForm.resetFields()
            setEditingType(null)
            setTypeModalOpen(true)
          }}
        >
          新建类型
        </Button>
      }
    >
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message="模板修改只影响之后新建的项目"
        description="已建项目不会自动改变；如需追加模板中新增的节点与里程碑，可在「复制与补齐」页签对指定项目执行补齐。"
      />

      <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
        <Card
          size="small"
          title="项目类型"
          style={{ width: 300, flex: '0 0 300px' }}
          styles={{ body: { padding: 8, maxHeight: 620, overflow: 'auto' } }}
        >
          {typesError ? (
            <Alert
              type="error"
              showIcon
              message="类型加载失败"
              description={typesError}
              action={
                <Button size="small" onClick={() => void loadTypes()}>
                  重试
                </Button>
              }
            />
          ) : (
            <List<ProjectTypeItem>
              loading={typesLoading}
              dataSource={types}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无项目类型" /> }}
              renderItem={(item) => {
                const active = item.code === activeCode
                return (
                  <List.Item
                    style={{
                      cursor: 'pointer',
                      borderRadius: 6,
                      padding: '8px 10px',
                      background: active ? '#f0f7ff' : undefined,
                      border: `1px solid ${active ? '#91caff' : 'transparent'}`
                    }}
                    onClick={() => setActiveCode(item.code)}
                    actions={[
                      <Tooltip key="edit" title={item.isBuiltin ? '内置类型名称不可修改' : '编辑类型'}>
                        <Button
                          type="text"
                          size="small"
                          icon={<EditOutlined />}
                          disabled={item.isBuiltin}
                          onClick={(event) => {
                            event.stopPropagation()
                            typeForm.setFieldsValue({ name: item.name, description: item.description ?? undefined })
                            setEditingType(item)
                            setTypeModalOpen(true)
                          }}
                        />
                      </Tooltip>,
                      <Tooltip key="delete" title={item.isBuiltin ? '内置类型不可删除，可复制后使用' : '删除类型'}>
                        <Button
                          type="text"
                          size="small"
                          danger
                          icon={<DeleteOutlined />}
                          disabled={item.isBuiltin}
                          onClick={(event) => {
                            event.stopPropagation()
                            removeType(item)
                          }}
                        />
                      </Tooltip>
                    ]}
                  >
                    <List.Item.Meta
                      title={
                        <Space size={6} wrap>
                          <span>{item.name}</span>
                          {item.isBuiltin ? <Tag color="blue">内置</Tag> : <Tag>自定义</Tag>}
                        </Space>
                      }
                      description={
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          目录 {item.docNodeCount ?? 0} · 里程碑 {item.stageCount ?? 0} · 项目{' '}
                          {item.projectCount ?? 0}
                        </Typography.Text>
                      }
                    />
                  </List.Item>
                )
              }}
            />
          )}
        </Card>

        <Card size="small" style={{ flex: 1, minWidth: 0 }}>
          {!activeType ? (
            <Empty description="请先在左侧选择一个项目类型" />
          ) : (
            <Tabs
              activeKey={tab}
              onChange={(key) => setTab(key as TabKey)}
              items={[
                { key: 'dir', label: '文档节点模板', children: tab === 'dir' ? nodePanel : null },
                { key: 'stage', label: '里程碑模板', children: tab === 'stage' ? nodePanel : null },
                {
                  key: 'tools',
                  label: '复制与补齐',
                  children: (
                    <Space direction="vertical" size={20} style={{ width: '100%' }}>
                      <Card size="small" title="复制模板（含目录与里程碑）">
                        <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
                          以内置或现有类型为蓝本复制出一个新的自定义类型，后续可自由修改。
                        </Typography.Paragraph>
                        <Space>
                          <Button icon={<CopyOutlined />} onClick={() => {
                            cloneForm.setFieldsValue({ name: `${activeType.name}（副本）` })
                            setCloneOpen(true)
                          }}>
                            复制当前类型
                          </Button>
                        </Space>
                      </Card>
                      <Card size="small" title="按最新模板补齐项目">
                        <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
                          对指定项目追加当前类型模板中尚不存在的目录节点与里程碑（只增不删，不影响已有文件）。
                        </Typography.Paragraph>
                        <Space wrap>
                          <Select
                            showSearch
                            allowClear
                            style={{ width: 320 }}
                            placeholder="选择项目"
                            value={fillProjectId}
                            optionFilterProp="label"
                            onChange={(value) => setFillProjectId(value)}
                            options={projects.map((item) => ({ value: item.id, label: `${item.name}（${item.relDir}）` }))}
                          />
                          <Button
                            type="primary"
                            icon={<ThunderboltOutlined />}
                            loading={saving}
                            onClick={() => void fillMissing()}
                          >
                            补齐缺失节点
                          </Button>
                        </Space>
                      </Card>
                    </Space>
                  )
                }
              ]}
            />
          )}
        </Card>
      </div>

      <Modal
        open={nodeModalOpen}
        title={editingNode ? '编辑模板节点' : `新增${kind === 'dir' ? '目录节点' : '里程碑模板'}`}
        onCancel={() => {
          setNodeModalOpen(false)
          setEditingNode(null)
        }}
        onOk={() => void submitNode()}
        confirmLoading={saving}
        okText="保存"
        cancelText="取消"
        destroyOnClose
      >
        {editingNode?.isSystem ? (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12 }}
            message="系统内置节点仅可调整「必备」与备注，名称、目录名与排序不可修改。"
          />
        ) : null}
        <Form form={nodeForm} layout="vertical" preserve={false}>
          <Form.Item
            name="name"
            label={kind === 'dir' ? '节点名称' : '里程碑名称'}
            rules={[
              { required: true, whitespace: true, message: '请输入名称' },
              { max: 100, message: '名称不能超过 100 个字符' }
            ]}
          >
            <Input maxLength={100} disabled={Boolean(editingNode?.isSystem)} />
          </Form.Item>
          {kind === 'dir' ? (
            <Form.Item
              name="dirName"
              label="目录名"
              extra="留空则使用节点名称；创建项目时会做非法字符清洗"
            >
              <Input maxLength={100} disabled={Boolean(editingNode?.isSystem)} placeholder="例如：01 需求调研" />
            </Form.Item>
          ) : (
            <Form.Item name="plannedOffsetDays" label="计划偏移天数" extra="相对项目开始日期计算计划完成日期；留空表示不排期">
              <InputNumber min={0} max={3650} style={{ width: '100%' }} placeholder="选填，如 7" />
            </Form.Item>
          )}
          <Form.Item name="required" label="是否必备" valuePropName="checked">
            <Switch checkedChildren="必备" unCheckedChildren="选填" />
          </Form.Item>
          <Form.Item name="note" label="备注">
            <Input.TextArea rows={2} maxLength={500} placeholder="选填" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        open={typeModalOpen}
        title={editingType ? '编辑项目类型' : '新建项目类型'}
        onCancel={() => {
          setTypeModalOpen(false)
          setEditingType(null)
        }}
        onOk={() => void submitType()}
        confirmLoading={saving}
        okText="保存"
        cancelText="取消"
        destroyOnClose
      >
        <Form form={typeForm} layout="vertical" preserve={false}>
          <Form.Item
            name="name"
            label="类型名称"
            rules={[
              { required: true, whitespace: true, message: '请输入类型名称' },
              { max: 50, message: '名称不能超过 50 个字符' }
            ]}
          >
            <Input maxLength={50} placeholder="例如：弱电智能化项目" />
          </Form.Item>
          <Form.Item name="description" label="说明">
            <Input.TextArea rows={2} maxLength={200} placeholder="选填" />
          </Form.Item>
          {!editingType ? (
            <Form.Item name="cloneFromCode" label="复制自（可选）">
              <Select
                allowClear
                placeholder="不复制，创建空白类型"
                options={types.map((item) => ({ value: item.code, label: item.name }))}
              />
            </Form.Item>
          ) : null}
        </Form>
      </Modal>

      <Modal
        open={cloneOpen}
        title="复制模板"
        onCancel={() => setCloneOpen(false)}
        onOk={() => void submitClone()}
        confirmLoading={saving}
        okText="复制"
        cancelText="取消"
        destroyOnClose
      >
        <Form form={cloneForm} layout="vertical" preserve={false}>
          <Form.Item
            name="name"
            label="新类型名称"
            rules={[
              { required: true, whitespace: true, message: '请输入新类型名称' },
              { max: 50, message: '名称不能超过 50 个字符' }
            ]}
          >
            <Input maxLength={50} />
          </Form.Item>
          <Typography.Text type="secondary">
            将复制「{activeType?.name ?? ''}」的目录节点与里程碑模板。
          </Typography.Text>
        </Form>
      </Modal>
    </PageContainer>
  )
}
