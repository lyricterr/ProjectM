/**
 * 新建项目向导（4 步）：基本信息 → 选择类型 → 预览目录/里程碑 → 确认创建。
 * 成功后由父页面跳转项目详情。
 */
import { useEffect, useMemo, useState } from 'react'
import {
  Alert,
  Button,
  DatePicker,
  Descriptions,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Space,
  Spin,
  Steps,
  Table,
  Tag,
  Tree,
  Typography,
  message
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import type { TreeDataNode } from 'antd'
import dayjs, { type Dayjs } from 'dayjs'
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons'
import { call } from '@renderer/lib/ipc'
import type { ProjectTypeItem, TemplateSkeleton } from '@shared/types/template'
import type { CreateProjectInput, CreateProjectResult, SkeletonNode } from '@shared/types/project'
import { addDays, DATE_FMT } from '@shared/utils/date'
import { formatMoney, yuanToFen } from '@shared/utils/money'

interface CreateProjectWizardProps {
  open: boolean
  onClose: () => void
  onCreated: (id: number) => void
}

interface BaseFormValues {
  name: string
  code?: string
  clientName?: string
  clientContact?: string
  owner?: string
  contractYuan?: number
  startDate?: Dayjs
  endDate?: Dayjs
  riskNote?: string
}

interface StageDraft {
  key: string
  name: string
  plannedDate: Dayjs | null
}

/** 目录骨架 → Tree 数据（key 用完整相对路径，保证唯一） */
function toTreeData(nodes: SkeletonNode[], prefix = ''): TreeDataNode[] {
  return nodes.map((node) => {
    const key = prefix ? `${prefix}/${node.name}` : node.name
    return {
      key,
      title: (
        <Space size={6}>
          <span>{node.name}</span>
          {node.required ? <Tag color="blue">必备</Tag> : null}
          {node.isSystem ? <Tag>系统</Tag> : null}
        </Space>
      ),
      children: node.children && node.children.length > 0 ? toTreeData(node.children, key) : undefined
    }
  })
}

function collectKeys(nodes: SkeletonNode[], prefix = ''): string[] {
  const keys: string[] = []
  for (const node of nodes) {
    const key = prefix ? `${prefix}/${node.name}` : node.name
    keys.push(key)
    if (node.children) keys.push(...collectKeys(node.children, key))
  }
  return keys
}

/** 按勾选结果过滤骨架：勾选节点或其子孙被勾选时保留 */
function filterSkeleton(nodes: SkeletonNode[], checked: Set<string>, prefix = ''): SkeletonNode[] {
  const result: SkeletonNode[] = []
  for (const node of nodes) {
    const key = prefix ? `${prefix}/${node.name}` : node.name
    const children = node.children ? filterSkeleton(node.children, checked, key) : []
    if (checked.has(key) || children.length > 0) {
      result.push({ ...node, children: children.length > 0 ? children : undefined })
    }
  }
  return result
}

export default function CreateProjectWizard({
  open,
  onClose,
  onCreated
}: CreateProjectWizardProps): JSX.Element {
  const [step, setStep] = useState(0)
  const [types, setTypes] = useState<ProjectTypeItem[]>([])
  const [typesLoading, setTypesLoading] = useState(false)
  const [typesError, setTypesError] = useState<string | null>(null)
  const [typeCode, setTypeCode] = useState<string>('generic')
  const [skeleton, setSkeleton] = useState<TemplateSkeleton | null>(null)
  const [skeletonLoading, setSkeletonLoading] = useState(false)
  const [checkedKeys, setCheckedKeys] = useState<string[]>([])
  const [stages, setStages] = useState<StageDraft[]>([])
  const [base, setBase] = useState<BaseFormValues | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [newStageName, setNewStageName] = useState('')
  const [form] = Form.useForm<BaseFormValues>()

  // 打开时重置
  useEffect(() => {
    if (!open) return
    setStep(0)
    setBase(null)
    setSkeleton(null)
    setStages([])
    setCheckedKeys([])
    setNewStageName('')
    form.resetFields()
  }, [open, form])

  // 加载项目类型
  useEffect(() => {
    if (!open) return
    let cancelled = false
    setTypesLoading(true)
    setTypesError(null)
    call('template:listTypes', {}, { silent: true })
      .then((list) => {
        if (cancelled) return
        setTypes(list)
        const generic = list.find((item) => item.code === 'generic')
        setTypeCode((prev) => prev || generic?.code || list[0]?.code || 'generic')
      })
      .catch((err: unknown) => {
        if (!cancelled) setTypesError(err instanceof Error ? err.message : '项目类型加载失败')
      })
      .finally(() => {
        if (!cancelled) setTypesLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open])

  // 类型变化时加载骨架
  useEffect(() => {
    if (!open || !typeCode) return
    let cancelled = false
    setSkeletonLoading(true)
    call('template:previewSkeleton', { typeCode }, { silent: true })
      .then((result) => {
        if (cancelled) return
        setSkeleton(result)
        setCheckedKeys(collectKeys(result.dirs))
        const startDate = base?.startDate ?? null
        setStages(
          result.stages.map((stage, index) => ({
            key: `${stage.name}-${index}`,
            name: stage.name,
            plannedDate:
              stage.plannedDate != null
                ? dayjs(stage.plannedDate)
                : startDate && stage.plannedOffsetDays != null
                  ? dayjs(addDays(startDate.format(DATE_FMT), stage.plannedOffsetDays))
                  : null
          }))
        )
      })
      .catch(() => {
        if (!cancelled) {
          setSkeleton(null)
          setStages([])
        }
      })
      .finally(() => {
        if (!cancelled) setSkeletonLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, typeCode, base?.startDate])

  const treeData = useMemo(() => (skeleton ? toTreeData(skeleton.dirs) : []), [skeleton])

  const goBaseNext = async (): Promise<void> => {
    try {
      const values = await form.validateFields()
      const start = values.startDate ? values.startDate.format(DATE_FMT) : null
      const end = values.endDate ? values.endDate.format(DATE_FMT) : null
      if (start && end && end < start) {
        message.error('结束日期不能早于开始日期')
        return
      }
      setBase(values)
      setStep(1)
    } catch {
      /* 校验失败由表单提示 */
    }
  }

  const handleCreate = async (): Promise<void> => {
    if (!base) {
      setStep(0)
      return
    }
    if (!typeCode) {
      message.error('请选择项目类型')
      return
    }
    const startDate = base.startDate ? base.startDate.format(DATE_FMT) : null
    const payload: CreateProjectInput = {
      name: base.name.trim(),
      typeCode,
      code: base.code?.trim() || null,
      clientName: base.clientName?.trim() || null,
      clientContact: base.clientContact?.trim() || null,
      owner: base.owner?.trim() || null,
      contractAmount: yuanToFen(base.contractYuan ?? 0),
      startDate,
      endDate: base.endDate ? base.endDate.format(DATE_FMT) : null,
      riskNote: base.riskNote?.trim() || null,
      skeleton: skeleton ? filterSkeleton(skeleton.dirs, new Set(checkedKeys)) : [],
      stages: stages.map((item) => ({
        name: item.name,
        plannedDate: item.plannedDate ? item.plannedDate.format(DATE_FMT) : null
      }))
    }
    setSubmitting(true)
    try {
      const result = await call('project:create', payload)
      message.success(`项目已创建，已生成 ${result.dirsCreated} 个目录与 ${result.stagesCreated} 个里程碑`)
      onCreated(result.id)
      onClose()
    } catch {
      /* call 已提示错误 */
    } finally {
      setSubmitting(false)
    }
  }

  const typeName = types.find((item) => item.code === typeCode)?.name ?? typeCode

  const stageColumns: ColumnsType<StageDraft> = [
    {
      title: '里程碑',
      dataIndex: 'name',
      render: (value: string) => value || '--'
    },
    {
      title: '计划完成日期',
      dataIndex: 'plannedDate',
      width: 200,
      render: (_value, record) => (
        <DatePicker
          value={record.plannedDate}
          format={DATE_FMT}
          allowClear
          style={{ width: 160 }}
          onChange={(date) =>
            setStages((prev) =>
              prev.map((item) => (item.key === record.key ? { ...item, plannedDate: date } : item))
            )
          }
        />
      )
    },
    {
      title: '操作',
      width: 90,
      render: (_value, record) => (
        <Button
          type="link"
          danger
          size="small"
          icon={<DeleteOutlined />}
          onClick={() => setStages((prev) => prev.filter((item) => item.key !== record.key))}
        >
          移除
        </Button>
      )
    }
  ]

  const addStage = (): void => {
    const name = newStageName.trim()
    if (!name) {
      message.error('请输入里程碑名称')
      return
    }
    if (stages.some((item) => item.name === name)) {
      message.error('里程碑名称重复')
      return
    }
    setStages((prev) => [...prev, { key: `${name}-${Date.now()}`, name, plannedDate: null }])
    setNewStageName('')
  }

  const footer = (
    <Space>
      <Button onClick={onClose} disabled={submitting}>
        取消
      </Button>
      {step > 0 ? (
        <Button onClick={() => setStep((prev) => prev - 1)} disabled={submitting}>
          上一步
        </Button>
      ) : null}
      {step === 0 ? (
        <Button type="primary" onClick={() => void goBaseNext()}>
          下一步
        </Button>
      ) : null}
      {step === 1 ? (
        <Button type="primary" onClick={() => setStep(2)}>
          下一步
        </Button>
      ) : null}
      {step === 2 ? (
        <Button type="primary" onClick={() => setStep(3)}>
          下一步
        </Button>
      ) : null}
      {step === 3 ? (
        <Button type="primary" loading={submitting} onClick={() => void handleCreate()}>
          创建项目
        </Button>
      ) : null}
    </Space>
  )

  return (
    <Modal
      open={open}
      title="新建项目"
      width={900}
      onCancel={onClose}
      maskClosable={false}
      destroyOnClose
      footer={footer}
    >
      <Steps
        current={step}
        size="small"
        style={{ marginBottom: 20 }}
        items={[
          { title: '基本信息' },
          { title: '项目类型' },
          { title: '目录与里程碑' },
          { title: '确认创建' }
        ]}
      />

      {step === 0 ? (
        <Form form={form} layout="vertical" requiredMark preserve={false}>
          <Form.Item
            name="name"
            label="项目名称"
            rules={[
              { required: true, whitespace: true, message: '请输入项目名称' },
              { max: 100, message: '项目名称不能超过 100 个字符' }
            ]}
          >
            <Input placeholder="例如：某某单位视频监控集成项目" maxLength={100} />
          </Form.Item>
          <Space size={16} style={{ display: 'flex' }}>
            <Form.Item name="code" label="项目编号" style={{ flex: 1, minWidth: 220 }}>
              <Input placeholder="选填，如 PRJ-2024-001" maxLength={50} />
            </Form.Item>
            <Form.Item name="owner" label="负责人" style={{ flex: 1, minWidth: 220 }}>
              <Input placeholder="选填" maxLength={50} />
            </Form.Item>
          </Space>
          <Space size={16} style={{ display: 'flex' }}>
            <Form.Item name="clientName" label="甲方单位" style={{ flex: 1, minWidth: 220 }}>
              <Input placeholder="选填" maxLength={100} />
            </Form.Item>
            <Form.Item name="clientContact" label="甲方联系人" style={{ flex: 1, minWidth: 220 }}>
              <Input placeholder="选填，可填写电话" maxLength={100} />
            </Form.Item>
          </Space>
          <Space size={16} style={{ display: 'flex' }}>
            <Form.Item name="contractYuan" label="合同金额（元）" style={{ flex: 1, minWidth: 220 }}>
              <InputNumber
                min={0}
                precision={2}
                style={{ width: '100%' }}
                placeholder="0.00"
                addonAfter="元"
              />
            </Form.Item>
            <Form.Item name="startDate" label="开始日期" style={{ flex: 1, minWidth: 220 }}>
              <DatePicker style={{ width: '100%' }} format={DATE_FMT} />
            </Form.Item>
            <Form.Item name="endDate" label="结束日期" style={{ flex: 1, minWidth: 220 }}>
              <DatePicker style={{ width: '100%' }} format={DATE_FMT} />
            </Form.Item>
          </Space>
          <Form.Item name="riskNote" label="风险备注">
            <Input.TextArea rows={3} placeholder="选填，记录项目风险与注意事项" maxLength={2000} />
          </Form.Item>
        </Form>
      ) : null}

      {step === 1 ? (
        <div>
          {typesError ? (
            <Alert type="error" showIcon message="项目类型加载失败" description={typesError} />
          ) : typesLoading ? (
            <Spin tip="正在加载项目类型…">
              <div style={{ height: 120 }} />
            </Spin>
          ) : types.length === 0 ? (
            <Empty description="暂无项目类型，请先在模板管理中创建" />
          ) : (
            <Space direction="vertical" size={10} style={{ width: '100%' }}>
              {types.map((item) => {
                const active = item.code === typeCode
                return (
                  <div
                    key={item.code}
                    role="button"
                    tabIndex={0}
                    onClick={() => setTypeCode(item.code)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') setTypeCode(item.code)
                    }}
                    style={{
                      cursor: 'pointer',
                      border: `1px solid ${active ? '#1677ff' : '#e5e6eb'}`,
                      background: active ? '#f0f7ff' : '#fff',
                      borderRadius: 8,
                      padding: '12px 16px'
                    }}
                  >
                    <Space size={8}>
                      <Typography.Text strong>{item.name}</Typography.Text>
                      {item.isBuiltin ? <Tag color="blue">内置</Tag> : <Tag>自定义</Tag>}
                      <Tag>
                        目录 {item.docNodeCount ?? 0} / 里程碑 {item.stageCount ?? 0}
                      </Tag>
                    </Space>
                    <div style={{ color: '#8c8c8c', fontSize: 12, marginTop: 4 }}>
                      {item.description ?? '创建后自动按该模板生成目录骨架与里程碑'}
                    </div>
                  </div>
                )
              })}
            </Space>
          )}
        </div>
      ) : null}

      {step === 2 ? (
        <Spin spinning={skeletonLoading} tip="正在生成目录骨架…">
          <div style={{ display: 'flex', gap: 20 }}>
            <div style={{ flex: 1, minWidth: 320 }}>
              <Typography.Text strong>目录骨架（可取消不需要的目录）</Typography.Text>
              <div style={{ border: '1px solid #f0f0f0', borderRadius: 6, padding: 8, marginTop: 8, height: 300, overflow: 'auto' }}>
                {treeData.length === 0 ? (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该类型没有目录模板" />
                ) : (
                  <Tree
                    checkable
                    defaultExpandAll
                    treeData={treeData}
                    checkedKeys={checkedKeys}
                    onCheck={(checked) => {
                      if (Array.isArray(checked)) setCheckedKeys(checked as string[])
                      else setCheckedKeys(checked.checked as string[])
                    }}
                  />
                )}
              </div>
            </div>
            <div style={{ flex: 1, minWidth: 320 }}>
              <Typography.Text strong>里程碑（可增删、改计划日期）</Typography.Text>
              <Space.Compact style={{ width: '100%', margin: '8px 0' }}>
                <Input
                  placeholder="新增里程碑名称"
                  value={newStageName}
                  onChange={(event) => setNewStageName(event.target.value)}
                  onPressEnter={addStage}
                  maxLength={100}
                />
                <Button icon={<PlusOutlined />} onClick={addStage}>
                  添加
                </Button>
              </Space.Compact>
              <Table<StageDraft>
                rowKey="key"
                size="small"
                columns={stageColumns}
                dataSource={stages}
                pagination={false}
                scroll={{ y: 220 }}
                locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无里程碑" /> }}
              />
            </div>
          </div>
        </Spin>
      ) : null}

      {step === 3 && base ? (
        <div>
          <Descriptions bordered size="small" column={2}>
            <Descriptions.Item label="项目名称">{base.name}</Descriptions.Item>
            <Descriptions.Item label="项目类型">{typeName}</Descriptions.Item>
            <Descriptions.Item label="项目编号">{base.code || '--'}</Descriptions.Item>
            <Descriptions.Item label="负责人">{base.owner || '--'}</Descriptions.Item>
            <Descriptions.Item label="甲方单位">{base.clientName || '--'}</Descriptions.Item>
            <Descriptions.Item label="甲方联系人">{base.clientContact || '--'}</Descriptions.Item>
            <Descriptions.Item label="合同金额">
              {formatMoney(yuanToFen(base.contractYuan ?? 0))}
            </Descriptions.Item>
            <Descriptions.Item label="起止日期">
              {base.startDate ? base.startDate.format(DATE_FMT) : '--'} 至{' '}
              {base.endDate ? base.endDate.format(DATE_FMT) : '--'}
            </Descriptions.Item>
            <Descriptions.Item label="生成目录">
              {filterSkeleton(skeleton?.dirs ?? [], new Set(checkedKeys)).length} 个顶级目录
            </Descriptions.Item>
            <Descriptions.Item label="生成里程碑">{stages.length} 个</Descriptions.Item>
            <Descriptions.Item label="风险备注" span={2}>
              {base.riskNote || '--'}
            </Descriptions.Item>
          </Descriptions>
          <Alert
            style={{ marginTop: 12 }}
            type="info"
            showIcon
            message="创建后将在项目根目录下生成项目文件夹与目录骨架，并按当前模板写入里程碑。"
          />
        </div>
      ) : null}
    </Modal>
  )
}
