/**
 * 资料齐全度矩阵（05 U-09 / T2-10）：
 * 行=项目，列=项目类型下的资料分类（doc_templates），单元格 ✓/○/✗，底部汇总齐全度。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { Alert, Button, Card, Empty, Space, Spin, Switch, Table, Tag, Tooltip, Typography, message } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { DownloadOutlined, FolderOpenOutlined, ReloadOutlined } from '@ant-design/icons'
import { useNavigate } from 'react-router-dom'
import { call, IpcError } from '@renderer/lib/ipc'
import type { ExportReportResult } from '@shared/types/dashboard'
import type {
  ReadinessCellState,
  ReadinessMatrix,
  ReadinessMatrixColumn,
  ReadinessMatrixGroup,
  ReadinessMatrixRow
} from '@shared/types/readiness'

const { Text, Paragraph } = Typography

const CELL_META: Record<ReadinessCellState, { symbol: string; color: string; background: string; border: string }> = {
  has_file: { symbol: '✓', color: '#237804', background: '#f6ffed', border: '#b7eb8f' },
  empty: { symbol: '○', color: '#ad6800', background: '#fffbe6', border: '#ffe58f' },
  missing: { symbol: '✗', color: '#8c8c8c', background: '#fafafa', border: '#d9d9d9' }
}

const CELL_TAG_STYLE: CSSProperties = {
  marginInlineEnd: 0,
  minWidth: 44,
  textAlign: 'center',
  cursor: 'pointer',
  fontWeight: 600
}

function cellTooltip(state: ReadinessCellState, fileCount: number): string {
  if (state === 'has_file') return `文件 ${fileCount} 个`
  if (state === 'empty') return '目录存在，但没有任何文件'
  return '目录不存在'
}

interface GroupBlockProps {
  group: ReadinessMatrixGroup
  requiredOnly: boolean
  onOpenProject: (projectId: number) => void
}

function GroupBlock({ group, requiredOnly, onOpenProject }: GroupBlockProps): ReactNode {
  const columns = useMemo<ColumnsType<ReadinessMatrixRow>>(() => {
    const personColumn: ColumnsType<ReadinessMatrixRow>[number] = {
      title: <div style={{ textAlign: 'center' }}>项目</div>,
      dataIndex: 'projectName',
      key: 'projectName',
      width: 180,
      fixed: 'left',
      render: (_value: unknown, row: ReadinessMatrixRow) => (
        <Space direction="vertical" size={0} style={{ lineHeight: 1.4 }}>
          <Button
            type="link"
            size="small"
            style={{ padding: 0, height: 'auto', whiteSpace: 'normal', textAlign: 'left' }}
            onClick={() => onOpenProject(row.projectId)}
          >
            {row.projectName}
          </Button>
          {row.projectCode !== null && row.projectCode !== '' ? (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {row.projectCode}
            </Text>
          ) : null}
        </Space>
      )
    }

    const categoryColumns: ColumnsType<ReadinessMatrixRow> = group.columns.map((column: ReadinessMatrixColumn) => ({
      title: (
        <div style={{ textAlign: 'center', lineHeight: 1.35 }}>
          <div>{column.name}</div>
          <div style={{ fontSize: 11, fontWeight: 400, color: column.required ? '#cf1322' : '#8c8c8c' }}>
            {column.required ? '必备 *' : '选填'}
          </div>
        </div>
      ),
      key: column.key,
      width: 96,
      align: 'center',
      render: (_value: unknown, row: ReadinessMatrixRow) => {
        const cell = row.cells[column.key]
        if (!cell) return <Text type="secondary">—</Text>
        const meta = CELL_META[cell.state]
        return (
          <Tooltip title={cellTooltip(cell.state, cell.fileCount)}>
            <Tag
              style={{ ...CELL_TAG_STYLE, color: meta.color, background: meta.background, borderColor: meta.border }}
              onClick={() => onOpenProject(row.projectId)}
            >
              {meta.symbol}
            </Tag>
          </Tooltip>
        )
      }
    }))

    return [personColumn, ...categoryColumns]
  }, [group.columns, onOpenProject])

  const totalText = group.totals.percent === null ? '—' : `${group.totals.percent}%`
  const hasColumns = group.columns.length > 0

  return (
    <Card
      size="small"
      style={{ marginBottom: 16 }}
      title={`${group.typeName}（${group.rows.length} 个项目）`}
      extra={
        <Text type="secondary">
          组内齐全度：{totalText}（{group.totals.readyCount}/{group.totals.requiredCount} 必备）
        </Text>
      }
    >
      {!hasColumns ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={requiredOnly ? '该类型无必备分类' : '该类型暂无资料分类'}
        />
      ) : (
        <Table<ReadinessMatrixRow>
          size="small"
          rowKey="projectId"
          columns={columns}
          dataSource={group.rows}
          pagination={
            group.rows.length > 50
              ? { pageSize: 50, showSizeChanger: false, showTotal: (total) => `共 ${total} 个项目` }
              : false
          }
          scroll={{ x: 'max-content' }}
          sticky
          summary={() => (
            <Table.Summary fixed>
              <Table.Summary.Row>
                <Table.Summary.Cell index={0} align="center">
                  <Text strong>齐全度</Text>
                </Table.Summary.Cell>
                <Table.Summary.Cell index={1} colSpan={group.columns.length} align="center">
                  <Text strong>{group.totals.percent === null ? '—' : `${group.totals.percent}%`}</Text>
                  <Text type="secondary" style={{ marginLeft: 8 }}>
                    {group.totals.readyCount}/{group.totals.requiredCount} 必备
                  </Text>
                </Table.Summary.Cell>
              </Table.Summary.Row>
            </Table.Summary>
          )}
        />
      )}
    </Card>
  )
}

export default function CompletenessMatrix(): JSX.Element {
  const navigate = useNavigate()
  const [matrix, setMatrix] = useState<ReadinessMatrix | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [includeArchived, setIncludeArchived] = useState(false)
  const [requiredOnly, setRequiredOnly] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [exported, setExported] = useState<ExportReportResult | null>(null)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const data = await call('report:readinessMatrix', { includeArchived, requiredOnly }, { silent: true })
      setMatrix(data)
    } catch (e) {
      setMatrix(null)
      setError(e instanceof Error ? e.message : '加载资料齐全度矩阵失败，请稍后重试')
    } finally {
      setLoading(false)
    }
  }, [includeArchived, requiredOnly])

  useEffect(() => {
    void load()
  }, [load])

  const openProject = useCallback(
    (projectId: number): void => {
      navigate(`/projects/${projectId}?tab=files`)
    },
    [navigate]
  )

  const openFolder = useCallback(async (path: string): Promise<void> => {
    try {
      await call('report:openFolder', { path })
    } catch {
      /* call 已提示中文原因 */
    }
  }, [])

  const handleExport = useCallback(async (): Promise<void> => {
    setExporting(true)
    const closeLoading = message.loading('正在导出…', 0)
    try {
      const data = await call('report:exportReadiness', { includeArchived, requiredOnly }, { silent: true })
      setExported(data)
      message.success(`已导出到 ${data.path}`)
    } catch (e) {
      if (e instanceof IpcError && e.code === 'E_CANCELLED') {
        message.info('已取消导出')
      } else {
        message.error(e instanceof Error ? e.message : '导出失败，请稍后重试')
      }
    } finally {
      closeLoading()
      setExporting(false)
    }
  }, [includeArchived, requiredOnly])

  const resetFilters = useCallback((): void => {
    setIncludeArchived(false)
    setRequiredOnly(false)
  }, [])

  const groups = matrix?.groups ?? []

  return (
    <Card
      title="资料齐全度矩阵"
      extra={
        <Space wrap>
          <Space size={6}>
            <Switch size="small" checked={includeArchived} onChange={setIncludeArchived} />
            <Text type="secondary">含已归档</Text>
          </Space>
          <Space size={6}>
            <Switch size="small" checked={requiredOnly} onChange={setRequiredOnly} />
            <Text type="secondary">只看必备分类</Text>
          </Space>
          <Button icon={<ReloadOutlined />} onClick={() => void load()}>
            刷新
          </Button>
          <Button type="primary" icon={<DownloadOutlined />} loading={exporting} onClick={() => void handleExport()}>
            导出 Excel
          </Button>
        </Space>
      }
    >
      <Paragraph type="secondary">
        ✓ 已具备文件 · ○ 目录为空 · ✗ 目录不存在；齐全度只统计必备分类。点击单元格或项目名可跳转到该项目的文档页。
        导出时每个项目类型一个工作表，与下表结构一致。
      </Paragraph>

      {exported !== null ? (
        <Alert
          type="success"
          showIcon
          style={{ marginBottom: 16 }}
          message={`导出成功：共 ${exported.rows} 行、${exported.sheets.length} 个工作表`}
          description={<Text copyable>{exported.path}</Text>}
          action={
            <Button size="small" icon={<FolderOpenOutlined />} onClick={() => void openFolder(exported.path)}>
              打开所在文件夹
            </Button>
          }
          closable
          onClose={() => setExported(null)}
        />
      ) : null}

      {loading ? (
        <div style={{ padding: 48, textAlign: 'center' }}>
          <Spin tip="加载中…">
            <div style={{ height: 80 }} />
          </Spin>
        </div>
      ) : error !== null ? (
        <Alert
          type="error"
          showIcon
          message="加载失败"
          description={error}
          action={
            <Button size="small" onClick={() => void load()}>
              重试
            </Button>
          }
        />
      ) : groups.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="所选范围内没有数据">
          <Space direction="vertical" size={8} align="center">
            <Text type="secondary">调整筛选（类型 / 是否含已归档）后重试。</Text>
            <Button onClick={resetFilters}>重置筛选</Button>
          </Space>
        </Empty>
      ) : (
        groups.map((group) => (
          <GroupBlock key={group.typeCode} group={group} requiredOnly={requiredOnly} onOpenProject={openProject} />
        ))
      )}
    </Card>
  )
}
