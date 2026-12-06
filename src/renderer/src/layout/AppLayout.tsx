import { useEffect, useMemo, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import { Badge, Button, Dropdown, Input, Layout, Menu, Modal, Tooltip, Typography, message } from 'antd'
import {
  AccountBookOutlined,
  BarChartOutlined,
  BellOutlined,
  CalendarOutlined,
  CheckSquareOutlined,
  CloseOutlined,
  DashboardOutlined,
  DeleteOutlined,
  FolderOpenOutlined,
  HistoryOutlined,
  LineOutlined,
  MinusOutlined,
  PlusOutlined,
  ProjectOutlined,
  SearchOutlined,
  SettingOutlined,
  SwitcherOutlined,
  ToolOutlined
} from '@ant-design/icons'
import { call, onEvent } from '@renderer/lib/ipc'
import { useAppStore } from '@renderer/stores/app'
import type { SearchResultGroups } from '@shared/types/dashboard'

const { Header, Sider, Content } = Layout

const SIDER_WIDTH = 216
const SIDER_COLLAPSED = 64

const MENU_ITEMS = [
  { key: '/home', icon: <DashboardOutlined />, label: '仪表盘' },
  { key: '/projects', icon: <ProjectOutlined />, label: '项目' },
  { key: '/files', icon: <FolderOpenOutlined />, label: '文档中心' },
  { key: '/todos', icon: <CheckSquareOutlined />, label: '待办中心' },
  { key: '/payments', icon: <AccountBookOutlined />, label: '收款中心' },
  { key: '/maintenance', icon: <ToolOutlined />, label: '维保中心' },
  { key: '/reports', icon: <BarChartOutlined />, label: '报表' },
  { key: '/review', icon: <CalendarOutlined />, label: '每周复盘' },
  { key: '/settings', icon: <SettingOutlined />, label: '设置' }
]

function WindowControls(): JSX.Element {
  return (
    <div className="pm-window-controls pm-no-drag">
      <button
        type="button"
        className="pm-wc-btn"
        title="最小化"
        onClick={() => void call('app:minimize', {}, { silent: true }).catch(() => undefined)}
      >
        <MinusOutlined />
      </button>
      <button
        type="button"
        className="pm-wc-btn"
        title="最大化/还原"
        onClick={() => void call('app:toggleMaximize', {}, { silent: true }).catch(() => undefined)}
      >
        <SwitcherOutlined />
      </button>
      <button
        type="button"
        className="pm-wc-btn pm-wc-close"
        title="关闭到托盘"
        onClick={() => void call('app:minimizeToTray', {}, { silent: true }).catch(() => undefined)}
      >
        <CloseOutlined />
      </button>
    </div>
  )
}

interface SearchRow {
  key: string
  group: string
  title: string
  subtitle: string
  route: string
}

const GROUP_LABELS: Record<keyof Omit<SearchResultGroups, 'keyword' | 'elapsedMs'>, string> = {
  projects: '项目',
  files: '文件',
  todos: '待办',
  payments: '收款'
}

function routeOfHit(kind: keyof typeof GROUP_LABELS, hit: { id: number; projectId: number }): string {
  if (kind === 'projects') return `/projects/${hit.id}`
  if (kind === 'files') return `/files?projectId=${hit.projectId}&fileId=${hit.id}`
  if (kind === 'todos') return `/todos?todoId=${hit.id}`
  return `/payments?paymentId=${hit.id}`
}

function GlobalSearchModal({ open, onClose }: { open: boolean; onClose: () => void }): JSX.Element {
  const [keyword, setKeyword] = useState('')
  const [rows, setRows] = useState<SearchRow[]>([])
  const [loading, setLoading] = useState(false)
  const [searched, setSearched] = useState(false)
  const navigate = useNavigate()

  useEffect(() => {
    if (!open) {
      setKeyword('')
      setRows([])
      setSearched(false)
    }
  }, [open])

  useEffect(() => {
    const kw = keyword.trim()
    if (!kw) {
      setRows([])
      setSearched(false)
      return
    }
    let cancelled = false
    setLoading(true)
    const timer = setTimeout(() => {
      void call('search:query', { keyword: kw }, { silent: true })
        .then((groups: SearchResultGroups) => {
          if (cancelled) return
          setRows(
            (Object.keys(GROUP_LABELS) as Array<keyof typeof GROUP_LABELS>).flatMap((kind) =>
              groups[kind].map((hit) => ({
                key: `${kind}-${hit.id}`,
                group: GROUP_LABELS[kind],
                title: hit.title,
                subtitle: [hit.subtitle, hit.projectName].filter(Boolean).join(' · '),
                route: routeOfHit(kind, hit)
              }))
            )
          )
          setSearched(true)
        })
        .catch(() => {
          if (cancelled) return
          setRows([])
          setSearched(true)
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }, 180)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [keyword])

  const go = (row: SearchRow): void => {
    onClose()
    navigate(row.route)
  }

  return (
    <Modal open={open} onCancel={onClose} footer={null} width={640} title="全局搜索" destroyOnClose>
      <Input
        autoFocus
        size="large"
        allowClear
        prefix={<SearchOutlined />}
        placeholder="搜索项目、文件、待办、收款"
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
      />
      <div style={{ marginTop: 12, minHeight: 120 }}>
        {loading && !rows.length ? (
          <div className="pm-empty">搜索中…</div>
        ) : rows.length === 0 ? (
          <div className="pm-empty">{searched ? '没有找到匹配结果' : '输入关键词开始搜索'}</div>
        ) : (
          <div className="pm-search-list">
            {rows.map((row) => (
              <div key={row.key} className="pm-search-row" onClick={() => go(row)}>
                <div>
                  <div className="pm-search-title">{row.title}</div>
                  <div className="pm-search-sub">{row.subtitle}</div>
                </div>
                <Typography.Text type="secondary">{row.group}</Typography.Text>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  )
}

function AppLayout(): JSX.Element {
  const navigate = useNavigate()
  const location = useLocation()
  const { collapsed, toggleCollapsed, searchOpen, setSearchOpen, unreadReminders, setUnreadReminders } =
    useAppStore()
  const [version, setVersion] = useState('1.0.0')

  const selectedKey = useMemo(() => {
    const match = MENU_ITEMS.find((m) => location.pathname === m.key || location.pathname.startsWith(`${m.key}/`))
    if (match) return match.key
    if (location.pathname.startsWith('/trash')) return '/trash'
    if (location.pathname.startsWith('/logs')) return '/logs'
    return '/home'
  }, [location.pathname])

  useEffect(() => {
    void call('app:info', {}, { silent: true })
      .then((info) => setVersion(info.version))
      .catch(() => undefined)
    void call('reminder:unreadCount', {}, { silent: true })
      .then((r) => setUnreadReminders(r.unread))
      .catch(() => undefined)
  }, [setUnreadReminders])

  useEffect(() => {
    const off = onEvent('evt:reminder:new', (payload) => setUnreadReminders(payload.unread))
    return off
  }, [setUnreadReminders])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSearchOpen(true)
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        navigate('/projects?new=1')
      }
      if (e.key === 'Escape' && searchOpen) setSearchOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate, searchOpen, setSearchOpen])

  const newMenu = {
    items: [
      { key: 'project', label: '新建项目（Ctrl+N）' },
      { key: 'todo', label: '新建待办' },
      { key: 'archive', label: '归档文件' }
    ],
    onClick: ({ key }: { key: string }) => {
      if (key === 'project') navigate('/projects?new=1')
      else if (key === 'todo') navigate('/todos?new=1')
      else message.info('请在项目详情的「文档」页签中拖入或选择文件归档')
    }
  }

  return (
    <Layout style={{ height: '100vh' }}>
      <Header className="pm-header pm-drag">
        <div className="pm-logo">
          <span className="pm-logo-mark">项</span>
          <span className="pm-logo-text">项目管家</span>
        </div>

        <Tooltip title="全局搜索 Ctrl+K">
          <div className="pm-search-trigger pm-no-drag" onClick={() => setSearchOpen(true)}>
            <SearchOutlined />
            <span className="pm-search-placeholder">搜索项目、文件、待办、收款</span>
            <span className="pm-kbd">Ctrl K</span>
          </div>
        </Tooltip>

        <div className="pm-header-actions pm-no-drag">
          <Dropdown menu={newMenu} trigger={['click']}>
            <Button type="primary" icon={<PlusOutlined />}>
              新建
            </Button>
          </Dropdown>

          <Tooltip title="提醒中心">
            <Badge count={unreadReminders} size="small" overflowCount={99}>
              <Button
                type="text"
                icon={<BellOutlined style={{ fontSize: 16 }} />}
                onClick={() => navigate('/reminders')}
              />
            </Badge>
          </Tooltip>
        </div>

        <WindowControls />
      </Header>

      <Layout>
        <Sider
          width={SIDER_WIDTH}
          collapsedWidth={SIDER_COLLAPSED}
          collapsed={collapsed}
          theme="light"
          className="pm-sider"
        >
          <Menu
            mode="inline"
            selectedKeys={[selectedKey]}
            items={MENU_ITEMS.map((m) => ({ key: m.key, icon: m.icon, label: m.label }))}
            onClick={({ key }) => navigate(key)}
            style={{ borderInlineEnd: 'none' }}
          />
          <div className="pm-sider-bottom">
            <Menu
              mode="inline"
              selectedKeys={[selectedKey]}
              items={[
                { key: '/trash', icon: <DeleteOutlined />, label: '回收站' },
                { key: '/logs', icon: <HistoryOutlined />, label: '操作日志' }
              ]}
              onClick={({ key }) => navigate(key)}
              style={{ borderInlineEnd: 'none' }}
            />
            <div className="pm-sider-version">
              <Tooltip title={collapsed ? '展开侧栏' : '折叠侧栏'}>
                <LineOutlined style={{ cursor: 'pointer', marginRight: 8 }} onClick={toggleCollapsed} />
              </Tooltip>
              {collapsed ? null : `v${version}`}
            </div>
          </div>
        </Sider>

        <Content className="pm-content">
          <Outlet />
        </Content>
      </Layout>

      <GlobalSearchModal open={searchOpen} onClose={() => setSearchOpen(false)} />
    </Layout>
  )
}

export default AppLayout
