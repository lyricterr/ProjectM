/**
 * 项目详情 → 文档面板（P-04 区块）：
 * 复用文档中心的分类树 + 文件表，固定 projectId，无项目选择器。
 * props 由 B 组（项目详情）使用，字段不可改：{ projectId, onChanged? }。
 */
import FileExplorer from './FileExplorer'

export interface ProjectFilesPanelProps {
  projectId: number
  onChanged?: () => void
}

export default function ProjectFilesPanel({ projectId, onChanged }: ProjectFilesPanelProps): JSX.Element {
  return <FileExplorer projectId={projectId} embedded onChanged={onChanged} />
}
