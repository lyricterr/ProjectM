/**
 * 文档中心（05 U-05）：项目选择器 + 文档分类树 + 文件表。
 */
import { useEffect, useState } from 'react'
import { Button, Empty, Select, Space, Spin } from 'antd'
import { useLocation, useNavigate } from 'react-router-dom'
import PageContainer from '@renderer/components/PageContainer'
import { callOr } from '@renderer/lib/ipc'
import type { ProjectListItem } from '@shared/types/project'
import FileExplorer from './FileExplorer'

const LAST_PROJECT_KEY = 'projectm.files.lastProjectId'

export default function FilesPage(): JSX.Element {
  const location = useLocation()
  const navigate = useNavigate()
  const [projects, setProjects] = useState<ProjectListItem[]>([])
  const [loading, setLoading] = useState(true)
  const [projectId, setProjectId] = useState<number | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      setLoading(true)
      const list = await callOr('project:list', { page: 1, pageSize: 500 }, [])
      if (cancelled) return
      setProjects(list)
      const queryId = Number(new URLSearchParams(location.search).get('projectId') ?? '')
      const storedRaw = window.localStorage.getItem(LAST_PROJECT_KEY)
      const storedId = Number(storedRaw ?? '')
      const candidates = [queryId, storedId]
      let next = list[0]?.id ?? null
      for (const id of candidates) {
        if (Number.isFinite(id) && id > 0 && list.some((project) => project.id === id)) {
          next = id
          break
        }
      }
      setProjectId(next)
      setLoading(false)
    })()
    return () => {
      cancelled = true
    }
  }, [location.search])

  const changeProject = (value: number): void => {
    setProjectId(value)
    window.localStorage.setItem(LAST_PROJECT_KEY, String(value))
  }

  return (
    <PageContainer
      title="文档中心"
      subtitle="按项目分类归档文件，支持拖拽归档、扫描与齐全度检查"
      extra={
        <Space>
          <Select
            showSearch
            optionFilterProp="label"
            style={{ width: 260 }}
            placeholder="选择项目"
            loading={loading}
            value={projectId ?? undefined}
            onChange={(value) => changeProject(value)}
            options={projects.map((project) => ({ label: `${project.code} ${project.name}`, value: project.id }))}
          />
        </Space>
      }
    >
      {loading ? (
        <div style={{ padding: 48, textAlign: 'center' }}>
          <Spin />
        </div>
      ) : projects.length === 0 ? (
        <Empty description="还没有项目，请先在「项目管理」中创建项目">
          <Button type="primary" onClick={() => navigate('/projects')}>
            去项目管理
          </Button>
        </Empty>
      ) : projectId !== null ? (
        <FileExplorer projectId={projectId} />
      ) : (
        <Empty description="请选择一个项目查看文档" />
      )}
    </PageContainer>
  )
}
