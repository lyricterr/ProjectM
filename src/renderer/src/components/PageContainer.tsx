import type { ReactNode } from 'react'

interface Props {
  title: ReactNode
  /** 标题下的说明文字（可选） */
  subtitle?: ReactNode
  extra?: ReactNode
  children?: ReactNode
  /** 是否使用默认内边距（表格类页面为 true） */
  padded?: boolean
}

export function PageContainer({ title, subtitle, extra, children, padded = true }: Props): ReactNode {
  return (
    <div className={padded ? 'pm-page' : 'pm-page pm-page-flush'}>
      <div className="pm-page-header">
        <div className="pm-page-heading">
          <h2 className="pm-page-title">{title}</h2>
          {subtitle ? <div className="pm-page-subtitle">{subtitle}</div> : null}
        </div>
        {extra ? <div className="pm-page-extra">{extra}</div> : null}
      </div>
      {children}
    </div>
  )
}

export default PageContainer
