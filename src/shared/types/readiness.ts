/**
 * 资料齐全度矩阵（T2-10 / F2-20，05 U-09）。
 * 口径见 02 §3.2：「已具备」= 该分类节点目录存在，且目录下（含子目录）至少有一个文件被索引或存在于磁盘。
 */

/** 单元格状态：✓ 有文件 / ○ 目录为空 / ✗ 目录不存在 */
export type ReadinessCellState = 'has_file' | 'empty' | 'missing'

export interface ReadinessMatrixCell {
  state: ReadinessCellState
  /** 该分类下命中的文件数 */
  fileCount: number
}

export interface ReadinessMatrixColumn {
  /** 节点名（同类型内唯一） */
  key: string
  /** 显示名，如「05-合同与协议」 */
  name: string
  /** 是否必备（★ 标记） */
  required: boolean
}

export interface ReadinessMatrixRow {
  projectId: number
  projectName: string
  projectCode: string | null
  status: string
  cells: Record<string, ReadinessMatrixCell>
  /** 必备分类中「已具备」的数量 */
  readyCount: number
  /** 必备分类总数 */
  requiredCount: number
  /** 齐全度百分比（0-100，四舍五入）；无必备分类时为 null，UI 显示「—」 */
  percent: number | null
}

/** 按项目类型分组的一组矩阵（列 = 该类型的分类节点） */
export interface ReadinessMatrixGroup {
  typeCode: string
  typeName: string
  columns: ReadinessMatrixColumn[]
  rows: ReadinessMatrixRow[]
  /** 底部汇总：该类型所有项目的必备分类总数 / 已具备总数 / 百分比 */
  totals: {
    requiredCount: number
    readyCount: number
    percent: number | null
  }
}

export interface ReadinessMatrix {
  groups: ReadinessMatrixGroup[]
  projectCount: number
  generatedAt: string
}

export interface ReadinessMatrixQuery {
  /** 只看某个项目 */
  projectId?: number
  /** 只看某个类型 */
  typeCode?: string
  /** 是否包含已归档项目（默认 false） */
  includeArchived?: boolean
  /** 是否只显示必备分类（默认 false：连非必备一起显示） */
  requiredOnly?: boolean
}
