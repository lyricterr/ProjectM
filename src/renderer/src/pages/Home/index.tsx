/**
 * 仪表盘（05 U-02 / T6-01）：四宫格 + 今日提醒/今日待办 + 快捷入口。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { Alert, Button, Card, Checkbox, Col, Empty, Progress, Row, Skeleton, Tag, Tooltip, message } from 'antd'
import { ArrowRightOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import { useNavigate } from 'react-router-dom'
import PageContainer from '@renderer/components/PageContainer'
import { call, onEvent } from '@renderer/lib/ipc'
import type { DashboardData } from '@shared/types/dashboard'
import type { PaymentItem } from '@shared/types/payment'
import { formatMoney } from '@shared/utils/money'

const CARD_BODY: CSSProperties = {
  flex: 1,
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  overflow: 'hidden'
}

const METRIC_STYLE: CSSProperties = { fontSize: 30, fontWeight: 600, lineHeight: '38px', color: '#1f1f1f' }
const SUB_STYLE: CSSProperties = { color: '#8c8c8c', fontSize: 13 }
const ROW_STYLE: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  padding: '4px 0',
  borderBottom: '1px dashed #f0f0f0'
}
const LINK_STYLE: CSSProperties = { marginTop: 'auto', paddingTop: 6 }
const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']

interface StatCardProps {
  title: string
  extra?: ReactNode
  children: ReactNode
  footer?: ReactNode
  loading?: boolean
}

function StatCard({ title, extra, children, footer, loading }: StatCardProps): JSX.Element {
  return (
    <Card
      title={title}
      extra={extra}
      style={{ height: '100%', width: '100%', display: 'flex', flexDirection: 'column' }}
      styles={{ body: { ...CARD_BODY, paddingTop: 12 } }}
    >
      {loading ? <Skeleton active title={false} paragraph={{ rows: 4 }} /> : children}
      {footer ? <div style={LINK_STYLE}>{footer}</div> : null}
    </Card>
  )
}

export default function HomePage(): JSX.Element {
  const navigate = useNavigate()
  const [data, setData] = useState<DashboardData | null>(null)
  const [overduePayments, setOverduePayments] = useState<PaymentItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async (showSkeleton: boolean): Promise<void> => {
    if (showSkeleton) setLoading(true)
    setError(null)
    try {
      const overview = await call('dashboard:get', {})
      setData(overview)
      try {
        const overdue = await call('payment:overdue', {}, { silent: true })
        setOverduePayments(overdue)
      } catch {
        setOverduePayments([])
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '仪表盘加载失败，请稍后重试')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(true)
  }, [load])

  useEffect(() => {
    let timer: number | undefined
    const off = onEvent('evt:data:changed', () => {
      if (timer) window.clearTimeout(timer)
      timer = window.setTimeout(() => void load(false), 260)
    })
    return () => {
      if (timer) window.clearTimeout(timer)
      off()
    }
  }, [load])

  const greeting = useMemo(() => {
    const hour = dayjs().hour()
    if (hour < 6) return '凌晨好'
    if (hour < 12) return '早上好'
    if (hour < 14) return '中午好'
    if (hour < 18) return '下午好'
    return '晚上好'
  }, [])

  const avgProgress = useMemo(() => {
    if (!data) return null
    const values = data.projects.map((item) => item.progressPct).filter((value): value is number => typeof value === 'number')
    if (values.length === 0) return null
    return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length)
  }, [data])

  const bottomProjects = useMemo(() => {
    if (!data) return []
    return [...data.projects]
      .filter((item) => typeof item.progressPct === 'number')
      .sort((a, b) => (a.progressPct ?? 0) - (b.progressPct ?? 0))
      .slice(0, 3)
  }, [data])

  const todoToday = data?.todoTodayCount ?? data?.todayTodos.length ?? 0
  const overdueTodo = data?.counts.todosOverdue ?? 0
  const overduePayment = data?.counts.paymentsOverdueCount ?? 0
  const maintenanceDue = data?.maintenanceDueSoon ?? data?.expiringMaintenances.length ?? 0
  const noProject = data !== null && (data.projectsTotal ?? 0) === 0 && data.counts.projectsArchived === 0

  const completeTodo = async (id: number): Promise<void> => {
    try {
      await call('todo:setStatus', { id, status: 'done' })
      message.success('待办已完成')
      void load(false)
    } catch {
      /* call 已提示错误 */
    }
  }

  const rootAlert =
    data && data.rootAvailable === false ? (
      <Alert
        type="warning"
        showIcon
        style={{ marginBottom: 16 }}
        message={`项目根目录 ${data.projectRoot || '（未设置）'} 不可访问`}
        description="请在设置中重新选择项目根目录，否则项目与文件操作会失败。"
        action={
          <Button size="small" onClick={() => navigate('/settings')}>
            重新设置
          </Button>
        }
      />
    ) : null

  const errorAlert =
    error !== null ? (
      <Alert
        type="error"
        showIcon
        style={{ marginBottom: 16 }}
        message="仪表盘加载失败"
        description={error}
        action={
          <Button size="small" icon={<ReloadOutlined />} onClick={() => void load(true)}>
            重试
          </Button>
        }
      />
    ) : null

  const skeletonGrid = (
    <Row gutter={[16, 16]}>
      {[0, 1, 2, 3].map((index) => (
        <Col key={index} xs={24} lg={12} style={{ display: 'flex' }}>
          <Card
            style={{ height: '100%', width: '100%', display: 'flex', flexDirection: 'column' }}
            styles={{ body: CARD_BODY }}
          >
            <Skeleton active title={false} paragraph={{ rows: 4 }} />
          </Card>
        </Col>
      ))}
    </Row>
  )

  return (
    <PageContainer
      title="仪表盘"
      subtitle={`${greeting}，今天是 ${dayjs().format('YYYY-MM-DD')} ${WEEKDAYS[dayjs().day()]}，从这里掌握项目全貌。`}
      extra={
        <Button icon={<ReloadOutlined />} onClick={() => void load(true)} loading={loading && data !== null}>
          刷新
        </Button>
      }
    >
      {rootAlert}
      {errorAlert}

      {loading && data === null ? skeletonGrid : null}

      {!loading && data === null && error === null ? (
        <Card>
          <Empty description="暂时没有可展示的数据，请先完成初始化向导" style={{ padding: '48px 0' }}>
            <Button type="primary" onClick={() => navigate('/onboarding')}>
              去初始化
            </Button>
          </Empty>
        </Card>
      ) : null}

      {data !== null ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <Row gutter={[16, 16]}>
            <Col xs={24} lg={12} style={{ display: 'flex' }}>
              <StatCard
                title="项目总览"
                extra={
                  <Button type="link" size="small" onClick={() => navigate('/projects')}>
                    查看全部项目
                  </Button>
                }
                loading={loading}
              >
                {noProject ? (
                  <div
                    style={{
                      flex: 1,
                      minHeight: 0,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      overflow: 'hidden'
                    }}
                  >
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有项目" style={{ margin: 0 }}>
                      <Button type="primary" size="small" icon={<PlusOutlined />} onClick={() => navigate('/projects?new=1')}>
                        新建项目
                      </Button>
                    </Empty>
                  </div>
                ) : (
                  <>
                    <div style={METRIC_STYLE}>{data.projectsTotal ?? data.counts.projectsActive}</div>
                    <div style={SUB_STYLE}>
                      进行中 {data.counts.projectsActive} 个
                      {avgProgress === null ? ' · 平均进度 —' : ` · 平均进度 ${avgProgress}%`}
                    </div>
                    <div style={{ flex: 1, overflow: 'hidden' }}>
                      {bottomProjects.length === 0 ? (
                        <div style={{ ...SUB_STYLE, paddingTop: 12 }}>进行中项目暂无进度数据</div>
                      ) : (
                        bottomProjects.map((project) => (
                          <div
                            key={project.id}
                            style={{ ...ROW_STYLE, cursor: 'pointer' }}
                            onClick={() => navigate(`/projects/${project.id}`)}
                          >
                            <Tooltip title={project.name}>
                              <span
                                style={{
                                  flex: 1,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap'
                                }}
                              >
                                {project.name}
                              </span>
                            </Tooltip>
                            <span style={{ ...SUB_STYLE, marginRight: 8, maxWidth: 96, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {project.currentStageName ?? '—'}
                            </span>
                            <Progress
                              percent={project.progressPct ?? 0}
                              size="small"
                              style={{ width: 96, margin: 0 }}
                              format={(percent) => `${percent ?? 0}%`}
                            />
                          </div>
                        ))
                      )}
                    </div>
                    <div style={LINK_STYLE}>
                      <Button type="link" size="small" style={{ padding: 0 }} onClick={() => navigate('/projects')}>
                        查看全部项目 <ArrowRightOutlined />
                      </Button>
                    </div>
                  </>
                )}
              </StatCard>
            </Col>

            <Col xs={24} lg={12} style={{ display: 'flex' }}>
              <StatCard
                title="今日待办"
                extra={
                  overdueTodo > 0 ? <Tag color="red">逾期 {overdueTodo}</Tag> : <Tag color="green">无逾期</Tag>
                }
                loading={loading}
              >
                <div style={METRIC_STYLE}>{todoToday}</div>
                <div style={SUB_STYLE}>
                  今日待办 {todoToday} 条
                  {overdueTodo > 0 ? <span style={{ color: '#cf1322' }}> · 逾期 {overdueTodo} 条</span> : ' · 无逾期'}
                </div>
                <div style={{ flex: 1, overflow: 'hidden' }}>
                  {data.todayTodos.length === 0 ? (
                    <div style={{ ...SUB_STYLE, paddingTop: 12 }}>今天没有待办，保持节奏。</div>
                  ) : (
                    data.todayTodos.slice(0, 3).map((todo) => (
                      <div key={todo.id} style={ROW_STYLE}>
                        <Checkbox
                          checked={todo.status === 'done'}
                          disabled={todo.status === 'done'}
                          onChange={() => void completeTodo(todo.id)}
                        />
                        <Tooltip title={todo.title}>
                          <span
                            style={{
                              flex: 1,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              textDecoration: todo.status === 'done' ? 'line-through' : 'none'
                            }}
                          >
                            {todo.title}
                          </span>
                        </Tooltip>
                        {todo.dueDate ? <span style={SUB_STYLE}>{todo.dueDate}</span> : null}
                      </div>
                    ))
                  )}
                </div>
                <div style={LINK_STYLE}>
                  <Button type="link" size="small" style={{ padding: 0 }} onClick={() => navigate('/todos')}>
                    进入待办中心 <ArrowRightOutlined />
                  </Button>
                </div>
              </StatCard>
            </Col>

            <Col xs={24} lg={12} style={{ display: 'flex' }}>
              <StatCard
                title="逾期事项"
                extra={<Tag color="red">合计 {overdueTodo + overduePayment}</Tag>}
                loading={loading}
              >
                <div style={{ display: 'flex', gap: 24 }}>
                  <div>
                    <div style={{ ...METRIC_STYLE, color: overdueTodo > 0 ? '#cf1322' : '#1f1f1f' }}>{overdueTodo}</div>
                    <div style={SUB_STYLE}>逾期待办</div>
                  </div>
                  <div>
                    <div style={{ ...METRIC_STYLE, color: overduePayment > 0 ? '#cf1322' : '#1f1f1f' }}>{overduePayment}</div>
                    <div style={SUB_STYLE}>逾期收款</div>
                  </div>
                </div>
                <div style={{ flex: 1, overflow: 'hidden' }}>
                  <div style={ROW_STYLE}>
                    <span style={SUB_STYLE}>最早逾期待办</span>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 220 }}>
                      {data.todayTodos.find((todo) => todo.overdue)?.title ?? (overdueTodo > 0 ? '请到待办中心查看' : '—')}
                    </span>
                  </div>
                  <div style={ROW_STYLE}>
                    <span style={SUB_STYLE}>最早逾期收款</span>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 220 }}>
                      {overduePayments[0]
                        ? `${overduePayments[0].projectName ?? '未知项目'} · ${overduePayments[0].name}`
                        : overduePayment > 0
                          ? '请到收款中心查看'
                          : '—'}
                    </span>
                  </div>
                </div>
                <div style={LINK_STYLE}>
                  <Button type="link" size="small" style={{ padding: 0 }} onClick={() => navigate('/todos')}>
                    查看逾期明细 <ArrowRightOutlined />
                  </Button>
                </div>
              </StatCard>
            </Col>

            <Col xs={24} lg={12} style={{ display: 'flex' }}>
              <StatCard title="维保到期" extra={<Tag color="orange">30 天内</Tag>} loading={loading}>
                <div style={{ ...METRIC_STYLE, color: maintenanceDue > 0 ? '#d46b08' : '#1f1f1f' }}>{maintenanceDue}</div>
                <div style={SUB_STYLE}>30 天内到期（含已到期）的维保项目</div>
                <div style={{ flex: 1, overflow: 'hidden' }}>
                  {data.expiringMaintenances.length === 0 ? (
                    <div style={{ ...SUB_STYLE, paddingTop: 12 }}>近期没有到期的维保项目。</div>
                  ) : (
                    data.expiringMaintenances.slice(0, 3).map((item) => (
                      <div key={item.id} style={ROW_STYLE}>
                        <Tooltip title={item.projectName ?? ''}>
                          <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {item.projectName ?? `项目 #${item.projectId}`}
                          </span>
                        </Tooltip>
                        <Tag color={item.remainDays !== null && item.remainDays < 0 ? 'red' : 'orange'} style={{ marginRight: 6 }}>
                          {item.remainDays !== null && item.remainDays < 0 ? '已到期' : `${item.remainDays ?? 0} 天后到期`}
                        </Tag>
                        <span style={SUB_STYLE}>{item.endDate ?? '—'}</span>
                      </div>
                    ))
                  )}
                </div>
                <div style={LINK_STYLE}>
                  <Button type="link" size="small" style={{ padding: 0 }} onClick={() => navigate('/maintenance')}>
                    进入维保中心 <ArrowRightOutlined />
                  </Button>
                </div>
              </StatCard>
            </Col>
          </Row>

          <Row gutter={[16, 16]}>
            <Col xs={24} lg={8}>
              <Card
                title="近 30 天收款"
                extra={
                  <Button type="link" size="small" onClick={() => navigate('/payments')}>
                    收款中心
                  </Button>
                }
                styles={{ body: { minHeight: 172 } }}
              >
                {data.upcomingPayments.length === 0 ? (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="近 30 天没有计划收款" />
                ) : (
                  data.upcomingPayments.slice(0, 3).map((item) => (
                    <div key={item.id} style={ROW_STYLE}>
                      <div style={{ flex: 1, overflow: 'hidden' }}>
                        <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.name}</div>
                        <div style={SUB_STYLE}>{item.projectName ?? '—'}</div>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <div style={{ color: '#0958d9' }}>{formatMoney(item.amount)}</div>
                        <div style={SUB_STYLE}>{item.plannedDate ?? '—'}</div>
                      </div>
                    </div>
                  ))
                )}
              </Card>
            </Col>
            <Col xs={24} lg={8}>
              <Card
                title="最近归档"
                extra={
                  <Button type="link" size="small" onClick={() => navigate('/files')}>
                    文档中心
                  </Button>
                }
                styles={{ body: { minHeight: 172 } }}
              >
                {data.recentFiles.length === 0 ? (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有归档文件" />
                ) : (
                  data.recentFiles.slice(0, 3).map((file) => (
                    <div key={file.id} style={ROW_STYLE}>
                      <div style={{ flex: 1, overflow: 'hidden' }}>
                        <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{file.name}</div>
                        <div style={SUB_STYLE}>
                          {file.projectName} · {file.relPath}
                        </div>
                      </div>
                      <span style={SUB_STYLE}>{file.mtime ? dayjs(file.mtime).format('MM-DD') : '—'}</span>
                    </div>
                  ))
                )}
              </Card>
            </Col>
            <Col xs={24} lg={8}>
              <Card title="资料缺失" styles={{ body: { minHeight: 172 } }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
                  <span style={{ ...METRIC_STYLE, color: data.counts.filesMissing > 0 ? '#cf1322' : '#1f1f1f' }}>
                    {data.counts.filesMissing}
                  </span>
                  <span style={SUB_STYLE}>个文件缺失（索引存在但磁盘上找不到）</span>
                </div>
                <div style={{ ...SUB_STYLE, marginTop: 8 }}>
                  文件总数 {data.counts.filesTotal} · 未读提醒 {data.counts.unreadReminders}
                </div>
                <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
                  <Button size="small" onClick={() => navigate('/files?status=missing')}>
                    查看缺失文件
                  </Button>
                  <Button size="small" type="primary" icon={<PlusOutlined />} onClick={() => navigate('/projects?new=1')}>
                    新建项目
                  </Button>
                </div>
              </Card>
            </Col>
          </Row>
        </div>
      ) : null}
    </PageContainer>
  )
}
