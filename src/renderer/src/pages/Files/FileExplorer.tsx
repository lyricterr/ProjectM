/**
 * 文档中心核心区块（06 T2-01/T2-04/T2-05/T2-06/T2-07/T2-09/T2-10）。
 * 左侧项目文档分类树 + 右侧文件表 + 归档弹窗 + 齐全度矩阵 + 扫描入口。
 * 由 pages/Files/index.tsx（独立页）与 ProjectFilesPanel.tsx（项目详情内嵌）复用。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Alert,
  Badge,
  Button,
  Dropdown,
  Empty,
  Input,
  Modal,
  Popover,
  Progress,
  Select,
  Space,
  Spin,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Tree,
  TreeSelect,
  Typography,
  message
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import type { MenuProps } from 'antd'
import {
  DeleteOutlined,
  FileExcelOutlined,
  FileImageOutlined,
  FileOutlined,
  FilePdfOutlined,
  FilePptOutlined,
  FileTextOutlined,
  FileWordOutlined,
  FileZipOutlined,
  FolderOpenOutlined,
  FolderOutlined,
  PlusOutlined,
  ReloadOutlined,
  TableOutlined,
  TagsOutlined,
  UploadOutlined
} from '@ant-design/icons'
import type { DragEvent, Key, ReactNode } from 'react'
import { EVENT_CHANNELS } from '@shared/ipc-channels'
import type {
  CompletenessItem,
  CompletenessResult,
  DirNode,
  FileListItem,
  FileVersionGroup,
  TagUsageItem,
  UnindexedEntry
} from '@shared/types/file'
import { formatDateTime } from '@shared/utils/date'
import { IpcError, appBridge, call, callOr, onEvent } from '@renderer/lib/ipc'
import ArchiveModal, { type ArchiveSource } from './ArchiveModal'
import { dirNameOf, findNode, flattenTree, formatSize, iconKindOf, parentIdOf, siblingIds, toSelectTree } from './utils'

export interface FileExplorerProps {
  projectId: number
  /** 嵌入项目详情时去掉外层固定高度 */
  embedded?: boolean
  onChanged?: () => void
}

interface FileRowMenuItem {
  key: string
  label: string
  danger?: boolean
  disabled?: boolean
  onClick?: () => void
}

type TreeItem = { key: string; title: ReactNode; children?: TreeItem[] }

function errorText(e: unknown): string {
  if (e instanceof IpcError) return e.message
  if (e instanceof Error) return e.message
  return '操作失败'
}

function fileIcon(ext: string): JSX.Element {
  const kind = iconKindOf(ext)
  const style = { fontSize: 16 }
  switch (kind) {
    case 'pdf':
      return <FilePdfOutlined style={{ ...style, color: '#f5222d' }} />
    case 'word':
      return <FileWordOutlined style={{ ...style, color: '#1677ff' }} />
    case 'excel':
      return <FileExcelOutlined style={{ ...style, color: '#389e0d' }} />
    case 'ppt':
      return <FilePptOutlined style={{ ...style, color: '#d46b08' }} />
    case 'image':
      return <FileImageOutlined style={{ ...style, color: '#13c2c2' }} />
    case 'zip':
      return <FileZipOutlined style={{ ...style, color: '#722ed1' }} />
    case 'text':
      return <FileTextOutlined style={{ ...style, color: '#595959' }} />
    default:
      return <FileOutlined style={{ ...style, color: '#8c8c8c' }} />
  }
}

function statusTag(status: FileListItem['status']): ReactNode {
  if (status === 'missing') return <Tag color="red">缺失</Tag>
  if (status === 'ignored') return <Tag>已忽略</Tag>
  return <Tag color="green">正常</Tag>
}

function phaseText(phase: string): string {
  if (phase === 'walk') return '遍历目录'
  if (phase === 'hash') return '计算哈希'
  return '比对索引'
}

export default function FileExplorer({ projectId, embedded = false, onChanged }: FileExplorerProps): JSX.Element {
  const [tree, setTree] = useState<DirNode[]>([])
  const [treeLoading, setTreeLoading] = useState(true)
  const [expandedKeys, setExpandedKeys] = useState<Key[]>([])
  const [selectedKey, setSelectedKey] = useState<string>('all')

  const [tab, setTab] = useState<'all' | 'unindexed' | 'missing'>('all')
  const [keywordInput, setKeywordInput] = useState('')
  const [keyword, setKeyword] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(100)

  const [rows, setRows] = useState<FileListItem[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedRowKeys, setSelectedRowKeys] = useState<Key[]>([])

  const [unindexed, setUnindexed] = useState<UnindexedEntry[]>([])
  const [unindexedLoading, setUnindexedLoading] = useState(false)
  const [unindexedSelected, setUnindexedSelected] = useState<Key[]>([])

  const [versions, setVersions] = useState<Record<string, FileVersionGroup>>({})
  const [versionLoading, setVersionLoading] = useState<Record<string, boolean>>({})

  const [scanning, setScanning] = useState(false)
  const [scanProgress, setScanProgress] = useState<{ phase: string; scanned: number; total: number } | null>(null)

  const [archiveSources, setArchiveSources] = useState<ArchiveSource[]>([])
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [registering, setRegistering] = useState(false)
  const [dragOver, setDragOver] = useState(false)

  const [createDirOpen, setCreateDirOpen] = useState(false)
  const [createDirParent, setCreateDirParent] = useState<number | null>(null)
  const [createDirName, setCreateDirName] = useState('')
  const [renamingDir, setRenamingDir] = useState<DirNode | null>(null)
  const [renameDirValue, setRenameDirValue] = useState('')

  const [renameFile, setRenameFile] = useState<FileListItem | null>(null)
  const [renameFileValue, setRenameFileValue] = useState('')

  const [metaFile, setMetaFile] = useState<FileListItem | null>(null)
  const [metaNote, setMetaNote] = useState('')
  const [metaTags, setMetaTags] = useState<string[]>([])

  const [tagLibOpen, setTagLibOpen] = useState(false)
  const [tagOptions, setTagOptions] = useState<TagUsageItem[]>([])
  const [newTagName, setNewTagName] = useState('')

  const [completenessOpen, setCompletenessOpen] = useState(false)
  const [completeness, setCompleteness] = useState<CompletenessResult | null>(null)

  const [relocating, setRelocating] = useState<FileListItem | null>(null)
  const [relocateDirValue, setRelocateDirValue] = useState<number>(0)

  /** -1=全部文件；null=未归类；>=0=具体分类 */
  const currentDirId: number | null = selectedKey === 'all' ? -1 : selectedKey === 'none' ? null : Number(selectedKey.replace('dir:', ''))
  const currentDir = typeof currentDirId === 'number' && currentDirId >= 0 ? findNode(tree, currentDirId) : null

  const loadTree = useCallback(async (): Promise<void> => {
    setTreeLoading(true)
    try {
      const data = await callOr('dir:tree', { projectId }, [])
      setTree(data)
      setExpandedKeys(flattenTree(data).map((node) => `dir:${node.id}`))
    } finally {
      setTreeLoading(false)
    }
  }, [projectId])

  const loadFiles = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const data = await call(
        'file:list',
        {
          projectId,
          dirId: currentDirId,
          keyword: keyword.trim() === '' ? undefined : keyword.trim(),
          status: tab === 'missing' ? 'missing' : 'all',
          sort: 'mtime',
          order: 'desc',
          page,
          pageSize
        },
        { silent: true }
      )
      setRows(data.rows)
      setTotal(data.total)
    } catch (e) {
      setRows([])
      setTotal(0)
      setError(errorText(e))
    } finally {
      setLoading(false)
    }
  }, [projectId, currentDirId, keyword, tab, page, pageSize])

  const loadUnindexed = useCallback(async (): Promise<void> => {
    setUnindexedLoading(true)
    setError(null)
    try {
      const data = await call('file:listUnindexed', { projectId }, { silent: true })
      setUnindexed(data)
    } catch (e) {
      setUnindexed([])
      setError(errorText(e))
    } finally {
      setUnindexedLoading(false)
    }
  }, [projectId])

  const refresh = useCallback(async (): Promise<void> => {
    await loadTree()
    if (tab === 'unindexed') await loadUnindexed()
    else await loadFiles()
    onChanged?.()
  }, [loadTree, loadFiles, loadUnindexed, tab, onChanged])

  useEffect(() => {
    void loadTree()
  }, [loadTree])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setKeyword(keywordInput)
      setPage(1)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [keywordInput])

  useEffect(() => {
    setPage(1)
    setSelectedRowKeys([])
  }, [selectedKey, tab])

  useEffect(() => {
    if (tab === 'unindexed') void loadUnindexed()
    else void loadFiles()
  }, [tab, loadUnindexed, loadFiles])

  const loadTags = useCallback(async (): Promise<void> => {
    const data = await callOr('tag:list', {}, [])
    setTagOptions(data)
  }, [])

  useEffect(() => {
    void loadTags()
  }, [loadTags])

  // ------------------------------ 树 ------------------------------

  const openCreateDir = (parentId: number | null): void => {
    setCreateDirParent(parentId)
    setCreateDirName('')
    setCreateDirOpen(true)
  }

  const dirOpen = async (dirId: number | null): Promise<void> => {
    try {
      await call('dir:open', { projectId, dirId }, { silent: true })
    } catch (e) {
      message.error(errorText(e))
    }
  }

  const submitCreateDir = async (): Promise<void> => {
    const name = createDirName.trim()
    if (name === '') {
      message.warning('请输入分类名称')
      return
    }
    try {
      await call('dir:create', { projectId, parentId: createDirParent, name }, { silent: true })
      message.success('分类已创建')
      setCreateDirOpen(false)
      await refresh()
    } catch (e) {
      message.error(errorText(e))
    }
  }

  const submitRenameDir = async (): Promise<void> => {
    if (!renamingDir) return
    const name = renameDirValue.trim()
    if (name === '') {
      message.warning('请输入分类名称')
      return
    }
    try {
      await call('dir:rename', { projectId, dirId: renamingDir.id, name }, { silent: true })
      message.success('分类已重命名')
      setRenamingDir(null)
      await refresh()
    } catch (e) {
      message.error(errorText(e))
    }
  }

  const confirmDeleteDir = (node: DirNode): void => {
    Modal.confirm({
      title: `删除分类「${node.name}」`,
      content:
        node.fileCount > 0
          ? `该目录下还有 ${node.fileCount} 个文件，删除后目录与索引一并移除，可在回收站还原。`
          : '删除后目录与索引一并移除，可在回收站还原。',
      okText: '移入回收站',
      okType: 'danger',
      cancelText: '取消',
      onOk: async () => {
        try {
          await call('dir:delete', { projectId, dirId: node.id }, { silent: true })
          message.success('分类已删除')
          if (selectedKey === `dir:${node.id}`) setSelectedKey('all')
          await refresh()
        } catch (e) {
          message.error(errorText(e))
        }
      }
    })
  }

  const reorder = async (orderedIds: number[]): Promise<void> => {
    try {
      await call('dir:reorder', { projectId, orderedIds }, { silent: true })
      await loadTree()
    } catch (e) {
      message.error(errorText(e))
    }
  }

  const nodeMenu = (node: DirNode): MenuProps['items'] => [
    {
      key: 'child',
      label: '新建子分类',
      onClick: () => openCreateDir(node.id)
    },
    {
      key: 'rename',
      label: '重命名',
      onClick: () => {
        setRenamingDir(node)
        setRenameDirValue(node.name)
      }
    },
    {
      key: 'open',
      label: '在资源管理器中打开',
      onClick: () => void dirOpen(node.id)
    },
    { type: 'divider' },
    {
      key: 'delete',
      label: '删除',
      danger: true,
      onClick: () => confirmDeleteDir(node)
    }
  ]

  const rootMenu: MenuProps['items'] = [
    {
      key: 'child',
      label: '新建分类',
      onClick: () => openCreateDir(null)
    },
    {
      key: 'open',
      label: '在资源管理器中打开项目目录',
      onClick: () => void dirOpen(null)
    }
  ]

  const buildTreeData = (): TreeItem[] => {
    const buildNode = (node: DirNode): TreeItem => ({
      key: `dir:${node.id}`,
      title: (
        <Dropdown menu={{ items: nodeMenu(node) }} trigger={['contextMenu']}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: 210 }}>
            <FolderOutlined style={{ color: '#faad14' }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={node.name}>
              {node.name}
            </span>
            {node.required ? <span style={{ color: '#ff4d4f' }}>*</span> : null}
            <Tag style={{ marginInlineEnd: 0, lineHeight: '16px', fontSize: 11 }}>{node.fileCount}</Tag>
            {node.ready === null ? null : <Badge status={node.ready ? 'success' : 'default'} />}
          </span>
        </Dropdown>
      ),
      children: node.children.length > 0 ? node.children.map(buildNode) : undefined
    })
    return [
      {
        key: 'all',
        title: (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <FolderOpenOutlined style={{ color: '#1677ff' }} />
            <span>全部文件</span>
          </span>
        )
      },
      {
        key: 'none',
        title: (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <FolderOutlined style={{ color: '#8c8c8c' }} />
            <span>未归类</span>
          </span>
        )
      },
      ...tree.map(buildNode)
    ]
  }

  const handleDrop = (event: {
    dragNode: { key: Key }
    dropNode?: { key: Key } | null
    dropPosition: number
  }): void => {
    const dragKey = String(event.dragNode.key)
    const dropKey = String(event.dropNode?.key ?? '')
    if (!dragKey.startsWith('dir:') || !dropKey.startsWith('dir:')) return
    const dragId = Number(dragKey.slice(4))
    const dropId = Number(dropKey.slice(4))
    if (parentIdOf(tree, dragId) !== parentIdOf(tree, dropId)) {
      message.warning('暂只支持同级排序')
      return
    }
    const ids = siblingIds(tree, parentIdOf(tree, dragId)).filter((id) => id !== dragId)
    const index = ids.indexOf(dropId)
    if (index < 0) return
    ids.splice(event.dropPosition > 0 ? index + 1 : index, 0, dragId)
    void reorder(ids)
  }

  // ------------------------------ 文件操作 ------------------------------

  const openFile = async (record: FileListItem): Promise<void> => {
    try {
      await call('file:open', { projectId, fileId: record.id }, { silent: true })
    } catch (e) {
      const msg = errorText(e)
      message.error(record.status === 'missing' ? `文件已缺失，无法打开：${record.name}` : msg)
    }
  }

  const revealFile = async (record: FileListItem): Promise<void> => {
    try {
      await call('file:reveal', { projectId, fileId: record.id }, { silent: true })
    } catch (e) {
      message.error(errorText(e))
    }
  }

  const submitRenameFile = async (): Promise<void> => {
    if (!renameFile) return
    const name = renameFileValue.trim()
    if (name === '') {
      message.warning('请输入文件名')
      return
    }
    if (name === renameFile.name) {
      setRenameFile(null)
      return
    }
    try {
      await call('file:updateMeta', { projectId, fileId: renameFile.id, name }, { silent: true })
      message.success('文件已重命名')
      setRenameFile(null)
      await refresh()
    } catch (e) {
      message.error(errorText(e))
    }
  }

  const openMeta = (record: FileListItem): void => {
    setMetaFile(record)
    setMetaNote(record.note ?? '')
    setMetaTags(record.tags.map((tag) => tag.name))
  }

  const submitMeta = async (): Promise<void> => {
    if (!metaFile) return
    try {
      await call('file:updateMeta', { projectId, fileId: metaFile.id, tags: metaTags, note: metaNote.trim() === '' ? null : metaNote.trim() }, { silent: true })
      message.success('标签与备注已保存')
      setMetaFile(null)
      await refresh()
      await loadTags()
    } catch (e) {
      message.error(errorText(e))
    }
  }

  const moveToDir = (record: FileListItem): void => {
    setRelocating(record)
    setRelocateDirValue(record.nodeId ?? 0)
  }

  const submitRelocate = async (): Promise<void> => {
    if (!relocating) return
    try {
      await call('file:relocate', { projectId, fileId: relocating.id, dirId: relocateDirValue === 0 ? null : relocateDirValue }, { silent: true })
      message.success('文件已移动')
      setRelocating(null)
      await refresh()
    } catch (e) {
      message.error(errorText(e))
    }
  }

  const setCurrentVersion = async (record: FileListItem): Promise<void> => {
    try {
      await call('file:setCurrent', { projectId, fileId: record.id }, { silent: true })
      message.success('已设为当前版本')
      const key = `${record.relDir}|${record.baseName}`
      setVersions((prev) => {
        const next = { ...prev }
        delete next[key]
        return next
      })
      await refresh()
    } catch (e) {
      message.error(errorText(e))
    }
  }

  const ignoreMissing = async (ids: number[]): Promise<void> => {
    if (ids.length === 0) {
      message.warning('请先选择文件')
      return
    }
    try {
      await call('file:ignoreMissing', { projectId, fileIds: ids }, { silent: true })
      message.success(`已忽略 ${ids.length} 个缺失文件`)
      setSelectedRowKeys([])
      await refresh()
    } catch (e) {
      message.error(errorText(e))
    }
  }

  const confirmDeleteFiles = (records: FileListItem[]): void => {
    if (records.length === 0) return
    Modal.confirm({
      title: `删除 ${records.length} 个文件`,
      content: '将移入软件回收站，可在回收站还原。',
      okText: '移入回收站',
      okType: 'danger',
      cancelText: '取消',
      onOk: async () => {
        try {
          const result = await call(
            'file:delete',
            { projectId, fileIds: records.map((record) => record.id) },
            { silent: true }
          )
          if (result.failed.length > 0) {
            message.warning(`已删除 ${result.trashed} 个，${result.failed.length} 个失败：${result.failed[0].reason}`)
          } else {
            message.success(`已移入回收站：${result.trashed} 个`)
          }
          setSelectedRowKeys([])
          await refresh()
        } catch (e) {
          message.error(errorText(e))
        }
      }
    })
  }

  const rowMenu = (record: FileListItem): MenuProps['items'] => [
    { key: 'open', label: '打开', disabled: record.status === 'missing' },
    { key: 'reveal', label: '在资源管理器中定位' },
    {
      key: 'versions',
      label: '版本列表',
      disabled: record.versionCount <= 1,
      onClick: () => {
        setVersions((prev) => {
          const next = { ...prev }
          delete next[`${record.relDir}|${record.baseName}`]
          return next
        })
        void loadVersions(record)
      }
    },
    { type: 'divider' },
    { key: 'rename', label: '重命名' },
    { key: 'meta', label: '标签与备注' },
    { key: 'relocate', label: '移动到分类' },
    { type: 'divider' },
    { key: 'ignore', label: '忽略缺失', disabled: record.status !== 'missing' },
    { key: 'delete', label: '删除', danger: true }
  ]

  const handleRowAction = async (key: string, record: FileListItem): Promise<void> => {
    if (key === 'open') await openFile(record)
    else if (key === 'reveal') await revealFile(record)
    else if (key === 'rename') {
      setRenameFile(record)
      setRenameFileValue(record.name)
    } else if (key === 'meta') openMeta(record)
    else if (key === 'relocate') moveToDir(record)
    else if (key === 'ignore') await ignoreMissing([record.id])
    else if (key === 'delete') confirmDeleteFiles([record])
  }

  const loadVersions = useCallback(
    async (record: FileListItem): Promise<void> => {
      const key = `${record.relDir}|${record.baseName}`
      if (versions[key] || versionLoading[key]) return
      setVersionLoading((prev) => ({ ...prev, [key]: true }))
      try {
        const data = await call(
          'file:listVersions',
          { projectId, relDir: record.relDir, baseName: record.baseName },
          { silent: true }
        )
        setVersions((prev) => ({ ...prev, [key]: data }))
      } catch (e) {
        message.error(errorText(e))
      } finally {
        setVersionLoading((prev) => ({ ...prev, [key]: false }))
      }
    },
    [projectId, versions, versionLoading]
  )

  // ------------------------------ 归档 ------------------------------

  const pickFilesToArchive = async (): Promise<void> => {
    try {
      const result = await call('dialog:pickFiles', { filters: [] }, { silent: true })
      if (result.tokens.length === 0) return
      setArchiveSources(
        result.tokens.map((token, index) => ({
          token,
          name: result.names[index] ?? '未命名文件',
          size: result.sizes[index] ?? 0
        }))
      )
      setArchiveOpen(true)
    } catch (e) {
      message.error(errorText(e))
    }
  }

  const handleDropFiles = async (event: DragEvent<HTMLDivElement>): Promise<void> => {
    event.preventDefault()
    setDragOver(false)
    const files = Array.from(event.dataTransfer.files ?? [])
    if (files.length === 0) return
    const paths = files.map((file) => appBridge.getPathForFile(file)).filter((path) => path.length > 0)
    if (paths.length === 0) {
      message.error('无法获取拖入文件的路径，请改用「归档文件」按钮')
      return
    }
    setRegistering(true)
    try {
      const result = await call('file:registerSources', { absPaths: paths }, { silent: true })
      if (result.tokens.length === 0) return
      setArchiveSources(
        result.tokens.map((token, index) => ({
          token,
          name: result.names[index] ?? '未命名文件',
          size: result.sizes[index] ?? 0
        }))
      )
      setArchiveOpen(true)
    } catch (e) {
      message.error(errorText(e))
    } finally {
      setRegistering(false)
    }
  }

  // ------------------------------ 扫描 / 未归档 / 齐全度 ------------------------------

  const runScan = async (): Promise<void> => {
    setScanning(true)
    setScanProgress(null)
    const off = onEvent(EVENT_CHANNELS.scanProgress, (payload) => {
      if (payload.projectId !== projectId) return
      setScanProgress({ phase: payload.phase, scanned: payload.scanned, total: payload.total })
    })
    try {
      const result = await call('file:scan', { projectId, scope: 'full' }, { silent: true })
      message.success(`扫描完成：索引 ${result.indexed} 个，缺失 ${result.missing} 个，恢复 ${result.restored} 个`)
      await refresh()
    } catch (e) {
      message.error(errorText(e))
    } finally {
      off()
      setScanning(false)
      setScanProgress(null)
    }
  }

  const acceptUnindexed = async (relPaths: string[]): Promise<void> => {
    if (relPaths.length === 0) {
      message.warning('请先选择文件')
      return
    }
    try {
      const dirId = typeof currentDirId === 'number' && currentDirId >= 0 ? currentDirId : null
      const result = await call('file:acceptUnindexed', { projectId, relPaths, dirId }, { silent: true })
      message.success(`已登记 ${result.indexed} 个文件`)
      setUnindexedSelected([])
      await refresh()
    } catch (e) {
      message.error(errorText(e))
    }
  }

  const openCompleteness = async (): Promise<void> => {
    setCompletenessOpen(true)
    setCompleteness(null)
    try {
      const data = await call('file:completeness', { projectId }, { silent: true })
      setCompleteness(data)
    } catch (e) {
      message.error(errorText(e))
    }
  }

  const submitNewTag = async (): Promise<void> => {
    const name = newTagName.trim()
    if (name === '') return
    try {
      await call('tag:create', { name }, { silent: true })
      setNewTagName('')
      await loadTags()
      message.success('标签已创建')
    } catch (e) {
      message.error(errorText(e))
    }
  }

  const deleteTag = async (id: number): Promise<void> => {
    try {
      await call('tag:delete', { id }, { silent: true })
      await loadTags()
      message.success('标签已删除')
    } catch (e) {
      message.error(errorText(e))
    }
  }

  // ------------------------------ 表格 ------------------------------

  const displayRows = useMemo(() => {
    const groups = new Map<string, FileListItem[]>()
    for (const row of rows) {
      const key = `${row.relDir}|${row.baseName}`
      const list = groups.get(key) ?? []
      list.push(row)
      groups.set(key, list)
    }
    const out: FileListItem[] = []
    for (const list of groups.values()) {
      out.push(list.find((row) => row.isCurrent) ?? list[0])
    }
    return out
  }, [rows])

  const renderVersions = (record: FileListItem): ReactNode => {
    const key = `${record.relDir}|${record.baseName}`
    if (versionLoading[key] && !versions[key]) return <Spin size="small" />
    const group = versions[key]
    if (!group) return <Typography.Text type="secondary">加载中…</Typography.Text>
    return (
      <Space direction="vertical" size={4} style={{ minWidth: 320 }}>
        {group.versions.map((version) => (
          <div key={version.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Tag color={version.isCurrent ? 'blue' : 'default'}>{version.isCurrent ? '当前' : `v${version.versionCount}`}</Tag>
            <Typography.Text ellipsis style={{ maxWidth: 220 }} title={version.name}>
              {version.name}
            </Typography.Text>
            <Typography.Text type="secondary">{formatSize(version.size)}</Typography.Text>
            <Typography.Text type="secondary">{version.mtime ? formatDateTime(version.mtime) : '—'}</Typography.Text>
            {version.isCurrent ? null : (
              <Button size="small" type="link" onClick={() => void setCurrentVersion(version)}>
                设为当前
              </Button>
            )}
          </div>
        ))}
      </Space>
    )
  }

  const columns: ColumnsType<FileListItem> = [
    {
      title: '名称',
      key: 'name',
      width: 300,
      render: (_value, record) => (
        <Space size={6}>
          {fileIcon(record.ext)}
          <a
            onClick={() => void openFile(record)}
            style={{ color: record.status === 'missing' ? '#8c8c8c' : undefined }}
            title={record.name}
          >
            {record.name}
          </a>
          {record.versionCount > 1 ? (
            <Popover
              trigger="click"
              title="版本列表"
              content={renderVersions(record)}
              onOpenChange={(open) => {
                if (open) void loadVersions(record)
              }}
            >
              <Tag color="blue" style={{ cursor: 'pointer', marginInlineEnd: 0 }}>
                版本 {record.versionCount}
              </Tag>
            </Popover>
          ) : null}
        </Space>
      )
    },
    {
      title: '分类',
      key: 'dir',
      width: 140,
      ellipsis: true,
      render: (_value, record) => dirNameOf(tree, record.nodeId, record.relDir)
    },
    {
      title: '大小',
      dataIndex: 'size',
      key: 'size',
      width: 100,
      align: 'right',
      render: (value: number) => formatSize(value)
    },
    {
      title: '修改时间',
      dataIndex: 'mtime',
      key: 'mtime',
      width: 150,
      render: (value: string | null) => (value ? formatDateTime(value) : '—')
    },
    {
      title: '标签',
      dataIndex: 'tags',
      key: 'tags',
      width: 160,
      render: (tags: FileListItem['tags']) =>
        tags.length === 0 ? (
          <Typography.Text type="secondary">—</Typography.Text>
        ) : (
          <Space size={4} wrap>
            {tags.slice(0, 2).map((tag) => (
              <Tag key={tag.id} color={tag.color ?? undefined}>
                {tag.name}
              </Tag>
            ))}
            {tags.length > 2 ? <Tooltip title={tags.slice(2).map((tag) => tag.name).join('、')}>+{tags.length - 2}</Tooltip> : null}
          </Space>
        )
    },
    {
      title: '备注',
      dataIndex: 'note',
      key: 'note',
      width: 160,
      ellipsis: true,
      render: (value: string | null) =>
        value ? <Typography.Text ellipsis={{ tooltip: value }}>{value}</Typography.Text> : <Typography.Text type="secondary">—</Typography.Text>
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 90,
      render: (_value, record) => statusTag(record.status)
    },
    {
      title: '操作',
      key: 'action',
      width: 80,
      render: (_value, record) => (
        <Dropdown
          menu={{
            items: rowMenu(record),
            onClick: ({ key, domEvent }) => {
              domEvent.stopPropagation()
              void handleRowAction(key, record)
            }
          }}
        >
          <Button size="small" type="text">
            更多
          </Button>
        </Dropdown>
      )
    }
  ]

  const unindexedColumns: ColumnsType<UnindexedEntry> = [
    { title: '文件名', dataIndex: 'name', key: 'name', width: 300, ellipsis: true },
    { title: '目录', dataIndex: 'relDir', key: 'relDir', width: 220, ellipsis: true, render: (value: string) => value || '项目根目录' },
    { title: '大小', dataIndex: 'size', key: 'size', width: 110, align: 'right', render: (value: number) => formatSize(value) },
    {
      title: '修改时间',
      dataIndex: 'mtime',
      key: 'mtime',
      width: 160,
      render: (value: string | null) => (value ? formatDateTime(value) : '—')
    },
    {
      title: '操作',
      key: 'action',
      width: 120,
      render: (_value, record) => (
        <Button size="small" type="link" onClick={() => void acceptUnindexed([record.relPath])}>
          登记入库
        </Button>
      )
    }
  ]

  const completenessColumns: ColumnsType<CompletenessItem> = [
    { title: '分类', dataIndex: 'name', key: 'name', width: 200 },
    { title: '目录', dataIndex: 'relPath', key: 'relPath', ellipsis: true },
    { title: '必备', dataIndex: 'required', key: 'required', width: 70, render: (value: boolean) => (value ? '是' : '否') },
    { title: '文件数', dataIndex: 'fileCount', key: 'fileCount', width: 90, align: 'right' },
    {
      title: '状态',
      key: 'ready',
      width: 130,
      render: (_value, record) =>
        record.ready ? (
          <Tag color="green">✓ 有文件</Tag>
        ) : record.dirExists ? (
          <Tag color="orange">○ 目录为空</Tag>
        ) : (
          <Tag color="red">✗ 目录不存在</Tag>
        )
    }
  ]

  const emptyNode: ReactNode =
    tab === 'missing' ? (
      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="索引与磁盘一致，没有缺失文件">
        <Button onClick={() => setTab('all')}>查看全部文件</Button>
      </Empty>
    ) : (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={currentDir ? `「${currentDir.name}」下还没有文件` : '这个项目还没有归档文件'}
      >
        <Space direction="vertical" size={8}>
          <Typography.Text type="secondary">把文件拖到这里，或选择文件归档</Typography.Text>
          <Space>
            <Button type="primary" icon={<UploadOutlined />} onClick={() => void pickFilesToArchive()}>
              归档文件
            </Button>
            {currentDir ? (
              <Button icon={<FolderOpenOutlined />} onClick={() => void dirOpen(currentDir.id)}>
                打开文件夹
              </Button>
            ) : null}
          </Space>
        </Space>
      </Empty>
    )

  const scanPercent =
    scanProgress && scanProgress.total > 0 ? Math.min(100, Math.round((scanProgress.scanned / scanProgress.total) * 100)) : 0

  const bodyHeight = embedded ? 520 : 480

  return (
    <div style={{ display: 'flex', gap: 12, alignItems: 'stretch', minHeight: 420 }}>
      {/* 左：分类树 */}
      <div
        style={{
          flex: '0 0 260px',
          width: 260,
          borderRight: '1px solid #eef0f3',
          paddingRight: 8,
          overflow: 'auto',
          maxHeight: embedded ? 620 : 'calc(100vh - 220px)'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <Typography.Text strong>文档分类</Typography.Text>
          <Space size={4}>
            <Tooltip title="新建分类">
              <Button size="small" type="text" icon={<PlusOutlined />} onClick={() => openCreateDir(currentDir ? currentDir.id : null)} />
            </Tooltip>
            <Dropdown menu={{ items: rootMenu }} trigger={['click']}>
              <Button size="small" type="text">
                更多
              </Button>
            </Dropdown>
          </Space>
        </div>
        {treeLoading ? (
          <div style={{ padding: 24, textAlign: 'center' }}>
            <Spin size="small" />
          </div>
        ) : (
          <Tree
            blockNode
            draggable={{ icon: false }}
            expandedKeys={expandedKeys}
            onExpand={(keys) => setExpandedKeys(keys)}
            selectedKeys={[selectedKey]}
            onSelect={(keys) => {
              const key = keys.length > 0 ? String(keys[0]) : 'all'
              setSelectedKey(key)
            }}
            onDrop={(info) => handleDrop(info)}
            treeData={buildTreeData()}
          />
        )}
      </div>

      {/* 右：工具栏 + 文件表 */}
      <div
        style={{
          flex: 1,
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          border: dragOver ? '2px dashed #1677ff' : '2px dashed transparent',
          borderRadius: 6,
          padding: 2
        }}
        onDragOver={(event) => {
          event.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(event) => void handleDropFiles(event)}
      >
        <Space wrap size={8}>
          <Button type="primary" icon={<UploadOutlined />} loading={registering} onClick={() => void pickFilesToArchive()}>
            归档文件
          </Button>
          <Button icon={<FolderOpenOutlined />} onClick={() => void dirOpen(currentDir ? currentDir.id : null)}>
            打开当前分类
          </Button>
          <Button icon={<ReloadOutlined />} loading={scanning} onClick={() => void runScan()}>
            重新扫描
          </Button>
          <Button icon={<TableOutlined />} onClick={() => void openCompleteness()}>
            齐全度矩阵
          </Button>
          <Button icon={<TagsOutlined />} onClick={() => setTagLibOpen(true)}>
            标签库
          </Button>
          <Input.Search
            allowClear
            placeholder="搜索文件名或备注"
            style={{ width: 220 }}
            value={keywordInput}
            onChange={(event) => setKeywordInput(event.target.value)}
            onSearch={(value) => {
              setKeyword(value)
              setPage(1)
            }}
          />
        </Space>

        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <Tabs
            size="small"
            activeKey={tab}
            onChange={(key) => setTab(key as 'all' | 'unindexed' | 'missing')}
            items={[
              { key: 'all', label: `全部文件${tab === 'all' && total > 0 ? `（${total}）` : ''}` },
              { key: 'unindexed', label: `未归档${unindexed.length > 0 ? `（${unindexed.length}）` : ''}` },
              { key: 'missing', label: '缺失' }
            ]}
            style={{ flex: 1 }}
          />
          {selectedRowKeys.length > 0 && tab !== 'unindexed' ? (
            <Space size={6}>
              <Typography.Text type="secondary">已选 {selectedRowKeys.length} 个</Typography.Text>
              {tab === 'missing' ? (
                <Button size="small" onClick={() => void ignoreMissing(selectedRowKeys.map((key) => Number(key)))}>
                  忽略缺失
                </Button>
              ) : null}
              <Button
                size="small"
                danger
                icon={<DeleteOutlined />}
                onClick={() => confirmDeleteFiles(displayRows.filter((row) => selectedRowKeys.includes(row.id)))}
              >
                删除
              </Button>
            </Space>
          ) : null}
        </div>

        {scanning ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <Progress percent={scanPercent} size="small" status="active" style={{ flex: 1 }} />
            <Typography.Text type="secondary">
              {scanProgress ? `${phaseText(scanProgress.phase)} ${scanProgress.scanned}/${scanProgress.total}` : '正在启动扫描…'}
            </Typography.Text>
          </div>
        ) : null}

        {error ? (
          <Alert
            type="error"
            showIcon
            message={error}
            action={
              <Button size="small" onClick={() => (tab === 'unindexed' ? void loadUnindexed() : void loadFiles())}>
                重试
              </Button>
            }
          />
        ) : null}

        {tab === 'unindexed' ? (
          <>
            <Space size={8} align="center">
              <Typography.Text type="secondary">磁盘上存在但尚未登记入库的文件，可批量登记到当前分类。</Typography.Text>
              <Button
                size="small"
                type="primary"
                disabled={unindexedSelected.length === 0}
                onClick={() => void acceptUnindexed(unindexedSelected.map((key) => String(key)))}
              >
                登记入库（{unindexedSelected.length}）
              </Button>
            </Space>
            <Table<UnindexedEntry>
              rowKey="relPath"
              size="small"
              virtual
              loading={unindexedLoading}
              columns={unindexedColumns}
              dataSource={unindexed}
              scroll={{ x: 900, y: bodyHeight }}
              pagination={false}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有未归档文件" /> }}
              rowSelection={{
                selectedRowKeys: unindexedSelected,
                onChange: (keys) => setUnindexedSelected(keys)
              }}
            />
          </>
        ) : (
          <Table<FileListItem>
            rowKey="id"
            size="small"
            virtual
            loading={loading}
            columns={columns}
            dataSource={displayRows}
            scroll={{ x: 1180, y: bodyHeight }}
            pagination={{
              current: page,
              pageSize,
              total,
              size: 'small',
              showSizeChanger: true,
              pageSizeOptions: ['50', '100', '200', '500'],
              showTotal: (value) => `共 ${value} 个文件`,
              onChange: (nextPage, nextPageSize) => {
                setPage(nextPage)
                setPageSize(nextPageSize)
              }
            }}
            rowSelection={{
              selectedRowKeys,
              onChange: (keys) => setSelectedRowKeys(keys)
            }}
            onRow={(record) => ({
              onDoubleClick: (event) => {
                const target = event.target as HTMLElement
                if (target.closest('button, a, .ant-tag, .ant-dropdown-trigger')) return
                void openFile(record)
              }
            })}
            locale={{ emptyText: emptyNode }}
          />
        )}
      </div>

      {/* 新建分类 */}
      <Modal
        open={createDirOpen}
        title="新建分类"
        okText="创建"
        cancelText="取消"
        onCancel={() => setCreateDirOpen(false)}
        onOk={() => void submitCreateDir()}
      >
        <Space direction="vertical" size={8} style={{ width: '100%' }}>
          <Typography.Text type="secondary">
            父级：{createDirParent === null ? '项目根目录' : (findNode(tree, createDirParent)?.name ?? '项目根目录')}
          </Typography.Text>
          <Input
            placeholder="请输入分类名称，例如：合同 / 图纸 / 验收资料"
            value={createDirName}
            maxLength={100}
            onChange={(event) => setCreateDirName(event.target.value)}
            onPressEnter={() => void submitCreateDir()}
          />
        </Space>
      </Modal>

      {/* 重命名分类 */}
      <Modal
        open={renamingDir !== null}
        title="重命名分类"
        okText="保存"
        cancelText="取消"
        onCancel={() => setRenamingDir(null)}
        onOk={() => void submitRenameDir()}
      >
        <Input
          value={renameDirValue}
          maxLength={100}
          onChange={(event) => setRenameDirValue(event.target.value)}
          onPressEnter={() => void submitRenameDir()}
        />
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          只修改显示名称，不移动磁盘目录。
        </Typography.Text>
      </Modal>

      {/* 重命名文件 */}
      <Modal
        open={renameFile !== null}
        title="重命名文件"
        okText="保存"
        cancelText="取消"
        onCancel={() => setRenameFile(null)}
        onOk={() => void submitRenameFile()}
      >
        <Input
          value={renameFileValue}
          maxLength={100}
          onChange={(event) => setRenameFileValue(event.target.value)}
          onPressEnter={() => void submitRenameFile()}
        />
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          重命名会同步修改磁盘文件名与索引路径。
        </Typography.Text>
      </Modal>

      {/* 标签与备注 */}
      <Modal
        open={metaFile !== null}
        title={`标签与备注 · ${metaFile?.name ?? ''}`}
        okText="保存"
        cancelText="取消"
        onCancel={() => setMetaFile(null)}
        onOk={() => void submitMeta()}
      >
        <Space direction="vertical" size={10} style={{ width: '100%' }}>
          <div>
            <div style={{ marginBottom: 6 }}>标签</div>
            <Select
              mode="tags"
              style={{ width: '100%' }}
              placeholder="输入或选择标签，回车新增"
              value={metaTags}
              onChange={(value) => setMetaTags(value)}
              options={tagOptions.map((tag) => ({ label: `${tag.name}（${tag.usage}）`, value: tag.name }))}
              maxTagCount={8}
            />
          </div>
          <div>
            <div style={{ marginBottom: 6 }}>备注</div>
            <Input.TextArea
              rows={3}
              maxLength={2000}
              value={metaNote}
              onChange={(event) => setMetaNote(event.target.value)}
              placeholder="可记录版本说明、来源等"
            />
          </div>
          <Button
            size="small"
            onClick={() => {
              setTagLibOpen(true)
              void loadTags()
            }}
          >
            管理标签库
          </Button>
        </Space>
      </Modal>

      {/* 移动到分类 */}
      <Modal
        open={relocating !== null}
        title={`移动「${relocating?.name ?? ''}」到分类`}
        okText="移动"
        cancelText="取消"
        onCancel={() => setRelocating(null)}
        onOk={() => void submitRelocate()}
      >
        <TreeSelect
          style={{ width: '100%' }}
          treeData={[{ title: '项目根目录', value: 0 }, ...toSelectTree(tree)]}
          value={relocateDirValue}
          onChange={(value) => setRelocateDirValue(typeof value === 'number' ? value : 0)}
          showSearch
          treeNodeFilterProp="title"
        />
      </Modal>

      {/* 标签库 */}
      <Modal open={tagLibOpen} title="标签库" footer={null} width={520} onCancel={() => setTagLibOpen(false)}>
        <Space direction="vertical" size={10} style={{ width: '100%' }}>
          <Space.Compact style={{ width: '100%' }}>
            <Input
              placeholder="新建标签，例如：待审核 / 终版"
              value={newTagName}
              maxLength={20}
              onChange={(event) => setNewTagName(event.target.value)}
              onPressEnter={() => void submitNewTag()}
            />
            <Button type="primary" onClick={() => void submitNewTag()}>
              新建
            </Button>
          </Space.Compact>
          <div style={{ maxHeight: 320, overflow: 'auto' }}>
            {tagOptions.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有标签" />
            ) : (
              tagOptions.map((tag) => (
                <div key={tag.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 0' }}>
                  <Space>
                    <Tag color={tag.color ?? undefined}>{tag.name}</Tag>
                    <Typography.Text type="secondary">使用 {tag.usage} 次</Typography.Text>
                  </Space>
                  <Button size="small" type="link" danger onClick={() => void deleteTag(tag.id)}>
                    删除
                  </Button>
                </div>
              ))
            )}
          </div>
        </Space>
      </Modal>

      {/* 齐全度矩阵 */}
      <Modal open={completenessOpen} title="齐全度矩阵" footer={null} width={760} onCancel={() => setCompletenessOpen(false)}>
        {completeness ? (
          <Space direction="vertical" size={10} style={{ width: '100%' }}>
            <Alert
              type={completeness.readyPct === 100 ? 'success' : 'info'}
              showIcon
              message={`必备分类 ${completeness.requiredReady}/${completeness.requiredTotal}${
                completeness.readyPct === null ? '' : `（${Math.round(completeness.readyPct)}%）`
              } 已齐全`}
            />
            <Table<CompletenessItem>
              rowKey="nodeId"
              size="small"
              columns={completenessColumns}
              dataSource={completeness.items}
              pagination={false}
              scroll={{ y: 360 }}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该项目没有必备分类" /> }}
            />
          </Space>
        ) : (
          <div style={{ padding: 32, textAlign: 'center' }}>
            <Spin />
          </div>
        )}
      </Modal>

      {/* 归档 */}
      <ArchiveModal
        open={archiveOpen}
        projectId={projectId}
        dirs={tree}
        defaultDirId={typeof currentDirId === 'number' && currentDirId >= 0 ? currentDirId : null}
        sources={archiveSources}
        onClose={() => {
          setArchiveOpen(false)
          setArchiveSources([])
        }}
        onDone={() => {
          void refresh()
          setArchiveSources([])
        }}
      />

      {registering ? (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(255,255,255,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
          <Spin tip="正在读取拖入的文件…" />
        </div>
      ) : null}
    </div>
  )
}
