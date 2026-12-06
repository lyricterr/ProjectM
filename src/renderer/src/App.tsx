import { Suspense, lazy, useEffect } from 'react'
import { HashRouter, Navigate, Route, Routes, useNavigate } from 'react-router-dom'
import { Spin } from 'antd'
import AppLayout from './layout/AppLayout'
import ErrorBoundary from './components/ErrorBoundary'
import { call, onEvent } from './lib/ipc'
import { useAppStore } from './stores/app'

const HomePage = lazy(() => import('./pages/Home'))
const ProjectsPage = lazy(() => import('./pages/Projects'))
const ProjectDetailPage = lazy(() => import('./pages/Projects/Detail'))
const FilesPage = lazy(() => import('./pages/Files'))
const TodosPage = lazy(() => import('./pages/Todos'))
const PaymentsPage = lazy(() => import('./pages/Payments'))
const MaintenancePage = lazy(() => import('./pages/Maintenance'))
const ReportsPage = lazy(() => import('./pages/Reports'))
const ReviewPage = lazy(() => import('./pages/Review'))
const SettingsPage = lazy(() => import('./pages/Settings'))
const TrashPage = lazy(() => import('./pages/Trash'))
const LogsPage = lazy(() => import('./pages/Logs'))
const OnboardingPage = lazy(() => import('./pages/Onboarding'))
const TemplatesPage = lazy(() => import('./pages/Templates'))
const RemindersPage = lazy(() => import('./pages/Reminders'))

function Loading(): JSX.Element {
  return (
    <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 120 }}>
      <Spin size="large" tip="加载中…" />
    </div>
  )
}

/** 托盘/提醒跳转统一入口 */
function NavListener(): null {
  const navigate = useNavigate()
  useEffect(
    () =>
      onEvent('evt:nav:goto', (payload) => {
        const search = payload.params
          ? `?${new URLSearchParams(Object.entries(payload.params).map(([k, v]) => [k, String(v)])).toString()}`
          : ''
        navigate(`${payload.route}${search}`)
      }),
    [navigate]
  )
  return null
}

/** 首次运行：自动进入 4 步初始化向导（T0-05） */
function FirstRunGate(): null {
  const navigate = useNavigate()
  const setFirstRun = useAppStore((state) => state.setFirstRun)
  useEffect(() => {
    let alive = true
    void call('app:info', {})
      .then((info) => {
        if (!alive) return
        setFirstRun(info.firstRun)
        if (info.firstRun) navigate('/onboarding', { replace: true })
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [navigate, setFirstRun])
  return null
}

export default function App(): JSX.Element {
  return (
    <ErrorBoundary>
      <HashRouter>
        <FirstRunGate />
        <NavListener />
        <Suspense fallback={<Loading />}>
          <Routes>
            <Route path="/onboarding" element={<OnboardingPage />} />
            <Route path="/" element={<AppLayout />}>
              <Route index element={<Navigate to="/home" replace />} />
              <Route path="home" element={<HomePage />} />
              <Route path="projects" element={<ProjectsPage />} />
              <Route path="projects/:id" element={<ProjectDetailPage />} />
              <Route path="files" element={<FilesPage />} />
              <Route path="todos" element={<TodosPage />} />
              <Route path="payments" element={<PaymentsPage />} />
              <Route path="maintenance" element={<MaintenancePage />} />
              <Route path="reports" element={<ReportsPage />} />
              <Route path="review" element={<ReviewPage />} />
              <Route path="settings" element={<SettingsPage />} />
              <Route path="trash" element={<TrashPage />} />
              <Route path="logs" element={<LogsPage />} />
              <Route path="templates" element={<TemplatesPage />} />
              <Route path="reminders" element={<RemindersPage />} />
            </Route>
            <Route path="*" element={<Navigate to="/home" replace />} />
          </Routes>
        </Suspense>
      </HashRouter>
    </ErrorBoundary>
  )
}
