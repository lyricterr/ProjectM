/**
 * 文件域渲染层通用小工具（纯函数，无副作用）。
 */
import type { DirNode } from '@shared/types/file'

/** 字节数 → 可读大小 */
export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  const mb = kb / 1024
  if (mb < 1024) return `${mb.toFixed(1)} MB`
  return `${(mb / 1024).toFixed(2)} GB`
}

/** 扁平化目录树（先序） */
export function flattenTree(nodes: DirNode[]): DirNode[] {
  const out: DirNode[] = []
  const walk = (list: DirNode[]): void => {
    for (const node of list) {
      out.push(node)
      if (node.children.length > 0) walk(node.children)
    }
  }
  walk(nodes)
  return out
}

export function findNode(nodes: DirNode[], id: number): DirNode | null {
  return flattenTree(nodes).find((node) => node.id === id) ?? null
}

/** 目录 id → 显示名（用于文件表「分类」列） */
export function dirNameOf(nodes: DirNode[], nodeId: number | null, relDir: string): string {
  if (nodeId === null) return relDir || '未归类'
  const node = findNode(nodes, nodeId)
  return node ? node.name : relDir || '—'
}

export interface DirSelectNode {
  title: string
  value: number
  children?: DirSelectNode[]
}

/** 目录树 → TreeSelect 数据（0 = 项目根目录） */
export function toSelectTree(nodes: DirNode[]): DirSelectNode[] {
  const build = (list: DirNode[]): DirSelectNode[] =>
    list.map((node) => {
      const children = build(node.children)
      return children.length > 0
        ? { title: node.name, value: node.id, children }
        : { title: node.name, value: node.id }
    })
  return build(nodes)
}

/** 取某个父节点下的同级 id 列表（父节点 null = 顶层） */
export function siblingIds(nodes: DirNode[], parentId: number | null): number[] {
  const list = parentId === null ? nodes : (findNode(nodes, parentId)?.children ?? [])
  return list.map((node) => node.id)
}

export function parentIdOf(nodes: DirNode[], id: number): number | null {
  const walk = (list: DirNode[], parent: number | null): number | null | undefined => {
    for (const node of list) {
      if (node.id === id) return parent
      const found = walk(node.children, node.id)
      if (found !== undefined) return found
    }
    return undefined
  }
  const result = walk(nodes, null)
  return result === undefined ? null : result
}

/** 按扩展名给文件挑一个图标名（由调用方映射成组件） */
export function iconKindOf(ext: string): 'image' | 'pdf' | 'word' | 'excel' | 'ppt' | 'zip' | 'text' | 'other' {
  const e = ext.toLowerCase()
  if (['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg', 'tif', 'tiff'].includes(e)) return 'image'
  if (e === 'pdf') return 'pdf'
  if (['doc', 'docx', 'rtf', 'wps'].includes(e)) return 'word'
  if (['xls', 'xlsx', 'csv'].includes(e)) return 'excel'
  if (['ppt', 'pptx'].includes(e)) return 'ppt'
  if (['zip', 'rar', '7z', 'gz', 'tar'].includes(e)) return 'zip'
  if (['txt', 'md', 'log', 'json', 'xml', 'html', 'htm'].includes(e)) return 'text'
  return 'other'
}
