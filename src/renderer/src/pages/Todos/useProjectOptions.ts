/**
 * 项目下拉选项（待办页与项目详情待办面板共用）。
 * 项目域尚未联调完成时 callOr 兜底为空数组，避免页面白屏。
 */
import { useEffect, useState } from 'react'
import { callOr } from '@renderer/lib/ipc'
import type { ProjectListItem } from '@shared/types/project'

export interface ProjectOption {
  value: number
  label: string
  archived: boolean
}

export function useProjectOptions(includeArchived = true): {
  options: ProjectOption[]
  loading: boolean
} {
  const [options, setOptions] = useState<ProjectOption[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let alive = true
    void (async () => {
      const rows = await callOr(
        'project:list',
        { status: 'all', includeArchived, page: 1, pageSize: 500 },
        [] as ProjectListItem[]
      )
      if (!alive) return
      setOptions(
        rows.map((item) => ({
          value: item.id,
          label: item.archived ? `${item.name}（已归档）` : item.name,
          archived: item.archived
        }))
      )
      setLoading(false)
    })()
    return () => {
      alive = false
    }
  }, [includeArchived])

  return { options, loading }
}
