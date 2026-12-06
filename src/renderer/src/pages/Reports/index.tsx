/**
 * 报表导出中心（05 U-09 / T6-02）：勾选报表 → 导出 Excel，并提供备份/迁移入口。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { CSSProperties } from 'react'
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  DatePicker,
  Empty,
  List,
  Row,
  Select,
  Space,
  Tag,
  Typography,
  message
} from 'antd'
import { DownloadOutlined, FolderOpenOutlined, ReloadOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import { useNavigate } from 'react-router-dom'
import PageContainer from '@renderer/components/PageContainer'
import CompletenessMatrix from './CompletenessMatrix'
import { call, callOr } from '@renderer/lib/ipc'
import type { ExportReportKind } from '@shared/types/dashboard'
import type { ProjectListItem } from '@shared/types/project'

const { RangePicker } = DatePicker
const { Text, Paragraph } = Typography

interface ReportDefinition {
  kind: ExportReportKind
  title: string
  description: string
  columns: string[]
}

const REPORTS: ReportDefinition[] = [
  {
    kind: 'projects',
    title: '项目清单',
    description: '全部未删除项目的编号、名称、类型、状态、金额、进度与关键日期。',
    columns: ['项目编号', '项目名称', '项目类型', '状态', '甲方', '负责人', '合同金额（元）', '开始日期', '结束日期', '进度', '齐全度', '已归档']
  },
  {
    kind: 'payments',
    title: '收款计划',
    description: '按项目汇总的收款节点、金额、已回款、计划与实际日期。',
    columns: ['项目名称', '节点名称', '款项类型', '金额（元）', '已回款（元）', '未回款（元）', '比例', '计划日期', '实际日期', '状态', '逾期天数']
  },
  {
    kind: 'maintenance',
    title: '维保到期表',
    description: '维保周期起止、剩余天数、派生状态与工单数量。',
    columns: ['项目名称', '开始日期', '结束日期', '剩余天数', '状态', '自动续保', '工单数', '备注']
  },
  {
    kind: 'todos',
    title: '待办清单',
    description: '全部未删除待办的所属项目、优先级、截止日期与完成状态。',
    columns: ['待办标题', '所属项目', '优先级', '状态', '截止日期', '完成时间', '逾期天数', '置顶']
  },
  {
    kind: 'documents',
    title: '文档清单',
    description: '已归档文件的路径、大小、状态、标签与备注。',
    columns: ['项目名称', '文件名', '相对路径', '大小（MB）', '状态', '标签', '修改时间', '备注']
  },
  {
    kind: 'readiness',
    title: '资料齐全度矩阵',
    description: '按项目统计必备资料项、已具备项、齐全度与缺失分类（P1）。',
    columns: ['项目名称', '必备资料项', '已具备', '齐全度', '缺失分类']
  }
]

const DEFAULT_KINDS: ExportReportKind[] = ['projects', 'payments', 'maintenance', 'todos', 'documents']

const SELECTED_STYLE: CSSProperties = {
  background: '#e6f4ff',
  borderRadius: 6
}

export default function ReportsPage(): JSX.Element {
  const navigate = useNavigate()
  const [activeKind, setActiveKind] = useState<ExportReportKind>('projects')
  const [selected, setSelected] = useState<ExportReportKind[]>(DEFAULT_KINDS)
  const [projects, setProjects] = useState<ProjectListItem[]>([])
  const [projectId, setProjectId] = useState<number | undefined>(undefined)
  const [range, setRange] = useState<[string, string] | null>(null)
  const [exporting, setExporting] = useState(false)
  const [result, setResult] = useState<{ path: string; rows: number; sheets: string[] } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const loadProjects = useCallback(async (): Promise<void> => {
    try {
      const list = await callOr('project:list', { pageSize: 200, includeArchived: true }, [])
      setProjects(list)
    } catch {
      setProjects([])
    }
  }, [])

  useEffect(() => {
    void loadProjects()
  }, [loadProjects])

  const activeReport = useMemo(() => REPORTS.find((item) => item.kind === activeKind) ?? REPORTS[0], [activeKind])

  const toggleKind = (kind: ExportReportKind, checked: boolean): void => {
    setSelected((prev) => {
      if (checked) return prev.includes(kind) ? prev : [...prev, kind]
      return prev.filter((item) => item !== kind)
    })
  }

  const projectOptions = useMemo(
    () => projects.map((project) => ({ label: project.name, value: project.id })),
    [projects]
  )

  const handleExport = async (): Promise<void> => {
    if (selected.length === 0) {
      message.warning('请至少勾选一张报表')
      return
    }
    setExporting(true)
    setError(null)
    try {
      const exported = await call('report:exportExcel', {
        kind: selected[0],
        kinds: selected,
        projectId,
        from: range?.[0],
        to: range?.[1],
        saveAs: true
      })
      setResult(exported)
      message.success(`已导出到 ${exported.path}`)
    } catch (e) {
      setError(e instanceof Error ? e.message : '导出失败，请稍后重试')
    } finally {
      setExporting(false)
    }
  }

  const openFolder = async (path: string): Promise<void> => {
    try {
      await call('report:openFolder', { path })
    } catch {
      /* call 已提示错误 */
    }
  }

  return (
    <PageContainer
      title="报表中心"
      subtitle="导出项目、收款、维保、待办与文档数据为 Excel，并查看资料齐全度矩阵，方便对账与汇报。"
      extra={
        <Button icon={<ReloadOutlined />} onClick={() => void loadProjects()}>
          刷新项目
        </Button>
      }
    >
      {error !== null ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          message="导出失败"
          description={error}
          action={
            <Button size="small" onClick={() => void handleExport()}>
              重试
            </Button>
          }
        />
      ) : null}

      {result !== null ? (
        <Alert
          type="success"
          showIcon
          style={{ marginBottom: 16 }}
          message={`导出成功：共 ${result.rows} 行、${result.sheets.length} 个工作表`}
          description={<Text copyable>{result.path}</Text>}
          action={
            <Button size="small" icon={<FolderOpenOutlined />} onClick={() => void openFolder(result.path)}>
              打开所在文件夹
            </Button>
          }
          closable
          onClose={() => setResult(null)}
        />
      ) : null}

      <Row gutter={[16, 16]}>
        <Col xs={24} lg={7}>
          <Card title="报表目录" styles={{ body: { padding: 8 } }}>
            <List
              dataSource={REPORTS}
              split={false}
              renderItem={(report) => (
                <List.Item
                  style={{ ...(report.kind === activeKind ? SELECTED_STYLE : {}), padding: '6px 8px', cursor: 'pointer' }}
                  onClick={() => setActiveKind(report.kind)}
                >
                  <Checkbox
                    checked={selected.includes(report.kind)}
                    onClick={(event) => event.stopPropagation()}
                    onChange={(event) => toggleKind(report.kind, event.target.checked)}
                  />
                  <div style={{ flex: 1, marginLeft: 8, minWidth: 0 }}>
                    <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {report.title}
                      {report.kind === 'readiness' ? (
                        <Tag color="blue" style={{ marginLeft: 6 }}>
                          P1
                        </Tag>
                      ) : null}
                    </div>
                  </div>
                </List.Item>
              )}
            />
            <div style={{ color: '#8c8c8c', fontSize: 12, padding: '8px 10px' }}>
              已勾选 {selected.length} 张，导出时合并为一个工作簿的多个 Sheet。
            </div>
          </Card>

          <Card title="备份与迁移" style={{ marginTop: 16 }} styles={{ body: { display: 'flex', flexDirection: 'column', gap: 8 } }}>
            <Button block onClick={() => navigate('/settings?tab=backup')}>
              备份与还原
            </Button>
            <Button block onClick={() => navigate('/settings?tab=migrate')}>
              导出 / 导入迁移包
            </Button>
          </Card>
        </Col>

        <Col xs={24} lg={17}>
          {activeKind === 'readiness' ? (
            <CompletenessMatrix />
          ) : (
            <Card
              title={activeReport.title}
              extra={
                <Button
                  type="primary"
                  icon={<DownloadOutlined />}
                  loading={exporting}
                  disabled={selected.length === 0}
                  onClick={() => void handleExport()}
                >
                  导出 Excel
                </Button>
              }
            >
              <Paragraph type="secondary">{activeReport.description}</Paragraph>

              <Space wrap style={{ marginBottom: 16 }}>
                <Select
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  placeholder="全部项目"
                  style={{ minWidth: 220 }}
                  options={projectOptions}
                  value={projectId}
                  onChange={(value: number | undefined) => setProjectId(value)}
                />
                <RangePicker
                  value={range ? [dayjs(range[0]), dayjs(range[1])] : null}
                  onChange={(dates) => {
                    if (dates && dates[0] && dates[1]) {
                      setRange([dates[0].format('YYYY-MM-DD'), dates[1].format('YYYY-MM-DD')])
                    } else {
                      setRange(null)
                    }
                  }}
                />
              </Space>

              <div style={{ marginBottom: 8, color: '#595959' }}>本表包含列：</div>
              <Space wrap>
                {activeReport.columns.map((column) => (
                  <Tag key={column}>{column}</Tag>
                ))}
              </Space>

              <div style={{ marginTop: 20 }}>
                {selected.length === 0 ? (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="尚未勾选报表，请在左侧勾选至少一张后再导出"
                  >
                    <Button type="primary" onClick={() => setSelected(DEFAULT_KINDS)}>
                      恢复默认勾选
                    </Button>
                  </Empty>
                ) : (
                  <Paragraph type="secondary" style={{ marginBottom: 0 }}>
                    将导出：{selected.map((kind) => REPORTS.find((item) => item.kind === kind)?.title ?? kind).join('、')}
                    。金额列以元为单位写入数值单元格，日期列以文本写入，首行冻结并自动筛选。
                    {range ? ` 导出范围：${range[0]} 至 ${range[1]}。` : ''}
                    {projectId ? ' 仅导出所选项目。' : ''}
                  </Paragraph>
                )}
              </div>
            </Card>
          )}
        </Col>
      </Row>
    </PageContainer>
  )
}
