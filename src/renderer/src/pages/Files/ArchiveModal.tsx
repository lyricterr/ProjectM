/**
 * 归档确认弹窗（05 §5.2）：目标分类 / 移动或复制 / 同名策略 / 大文件确认 / 进度 / 结果汇总。
 */
import { useEffect, useMemo, useState } from 'react'
import { Alert, Button, Modal, Progress, Radio, Select, Space, Tag, TreeSelect, Typography, message } from 'antd'
import { BIG_FILE_WARN_BYTES } from '@shared/constants'
import { ArchiveMode, ConflictPolicy, toOptions } from '@shared/enums'
import { EVENT_CHANNELS } from '@shared/ipc-channels'
import type { ArchiveResult } from '@shared/types/file'
import type { DirNode } from '@shared/types/file'
import { IpcError, call, onEvent } from '@renderer/lib/ipc'
import { formatSize, toSelectTree } from './utils'

export interface ArchiveSource {
  token: string
  name: string
  size: number
}

export interface ArchiveModalProps {
  open: boolean
  projectId: number
  dirs: DirNode[]
  defaultDirId: number | null
  sources: ArchiveSource[]
  onClose: () => void
  onDone: (result: ArchiveResult) => void
}

const MODE_OPTIONS = toOptions(ArchiveMode)
const CONFLICT_OPTIONS = toOptions(ConflictPolicy)

export default function ArchiveModal({
  open,
  projectId,
  dirs,
  defaultDirId,
  sources,
  onClose,
  onDone
}: ArchiveModalProps): JSX.Element {
  const [mode, setMode] = useState<ArchiveMode>('move')
  const [conflict, setConflict] = useState<ConflictPolicy>('keep_both')
  const [targetDirId, setTargetDirId] = useState<number>(0)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<{ index: number; total: number; fileName: string; percent: number } | null>(null)
  const [result, setResult] = useState<ArchiveResult | null>(null)
  const [bigWarn, setBigWarn] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const bigCount = useMemo(() => sources.filter((s) => s.size > BIG_FILE_WARN_BYTES).length, [sources])

  useEffect(() => {
    if (!open) return
    setMode('move')
    setConflict('keep_both')
    setTargetDirId(defaultDirId ?? 0)
    setRunning(false)
    setProgress(null)
    setResult(null)
    setBigWarn(sources.some((s) => s.size > BIG_FILE_WARN_BYTES))
    setError(null)
    call('settings:get', {}, { silent: true })
      .then((settings) => {
        setMode(settings.archiveMode)
        setConflict(settings.conflictPolicy)
      })
      .catch(() => undefined)
    // 只在打开时重置，sources/defaultDirId 变化由调用方重建弹窗
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    const off = onEvent(EVENT_CHANNELS.archiveProgress, (payload) => {
      setProgress({ index: payload.index, total: payload.total, fileName: payload.fileName, percent: payload.percent })
    })
    return off
  }, [open])

  const targetName = useMemo(() => {
    if (targetDirId === 0) return '项目根目录'
    const flat: DirNode[] = []
    const walk = (list: DirNode[]): void => {
      for (const node of list) {
        flat.push(node)
        walk(node.children)
      }
    }
    walk(dirs)
    return flat.find((node) => node.id === targetDirId)?.name ?? '项目根目录'
  }, [dirs, targetDirId])

  const treeData = useMemo(
    () => [{ title: '项目根目录', value: 0 }, ...toSelectTree(dirs)],
    [dirs]
  )

  const doArchive = async (): Promise<void> => {
    if (sources.length === 0) return
    setRunning(true)
    setError(null)
    setProgress(null)
    try {
      const data = await call(
        'file:archive',
        {
          projectId,
          dirId: targetDirId === 0 ? null : targetDirId,
          tokens: sources.map((s) => s.token),
          mode,
          onConflict: conflict,
          confirmLarge: true
        },
        { silent: true }
      )
      setResult(data)
      if (data.archived.length > 0) {
        message.success(`已归档 ${data.archived.length} 个文件`)
      } else if (data.failed.length > 0) {
        message.error('归档失败，请查看结果中的原因')
      } else {
        message.info('没有文件被归档')
      }
      onDone(data)
    } catch (e) {
      const msg = e instanceof IpcError ? e.message : e instanceof Error ? e.message : '归档失败'
      setError(msg)
      message.error(msg)
    } finally {
      setRunning(false)
    }
  }

  const submit = (): void => {
    if (bigCount > 0 && !bigWarn) {
      setBigWarn(true)
      return
    }
    if (bigWarn && bigCount > 0) {
      setBigWarn(false)
      Modal.confirm({
        title: '存在超大文件',
        content: `有 ${bigCount} 个文件超过 500MB，归档可能需要较长时间，是否继续？`,
        okText: '继续归档',
        cancelText: '取消',
        onOk: () => doArchive()
      })
      return
    }
    void doArchive()
  }

  const failedReasons = result ? result.failed.filter((item) => item.reason) : []

  return (
    <Modal
      open={open}
      title={`归档 ${sources.length} 个文件到「${targetName}」`}
      width={560}
      onCancel={running ? undefined : onClose}
      maskClosable={!running}
      closable={!running}
      footer={
        result
          ? [
              <Button key="close" type="primary" onClick={onClose}>
                完成
              </Button>
            ]
          : [
              <Button key="cancel" onClick={onClose} disabled={running}>
                取消
              </Button>,
              <Button key="ok" type="primary" loading={running} onClick={submit}>
                开始归档
              </Button>
            ]
      }
    >
      <Space direction="vertical" size={14} style={{ width: '100%' }}>
        {result ? null : (
          <div>
            {sources.slice(0, 5).map((source) => (
              <div key={source.token} style={{ display: 'flex', justifyContent: 'space-between', padding: '2px 0' }}>
                <Typography.Text ellipsis style={{ maxWidth: 380 }} title={source.name}>
                  {source.name}
                </Typography.Text>
                <Typography.Text type="secondary">{formatSize(source.size)}</Typography.Text>
              </div>
            ))}
            {sources.length > 5 ? (
              <Typography.Text type="secondary">… 还有 {sources.length - 5} 个文件</Typography.Text>
            ) : null}
          </div>
        )}

        {result ? null : (
          <>
            <div>
              <div style={{ marginBottom: 6 }}>归档方式</div>
              <Radio.Group
                optionType="button"
                options={MODE_OPTIONS}
                value={mode}
                onChange={(e) => setMode(e.target.value as ArchiveMode)}
                disabled={running}
              />
            </div>
            <div>
              <div style={{ marginBottom: 6 }}>目标分类</div>
              <TreeSelect
                style={{ width: '100%' }}
                treeData={treeData}
                value={targetDirId}
                onChange={(value) => setTargetDirId(typeof value === 'number' ? value : 0)}
                disabled={running}
                showSearch
                treeNodeFilterProp="title"
                placeholder="请选择目标分类"
              />
            </div>
            <div>
              <div style={{ marginBottom: 6 }}>同名文件处理</div>
              <Select
                style={{ width: '100%' }}
                options={CONFLICT_OPTIONS}
                value={conflict}
                onChange={(value) => setConflict(value)}
                disabled={running}
              />
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                保留两者会生成「文件名_v2.扩展名」；覆盖不进回收站且不可恢复。
              </Typography.Text>
            </div>
          </>
        )}

        {bigWarn && bigCount > 0 && !result ? (
          <Alert
            type="warning"
            showIcon
            message={`有 ${bigCount} 个文件超过 500MB`}
            description="大文件归档耗时较长且不计算哈希，点击「开始归档」后可再次确认。"
          />
        ) : null}

        {running ? (
          <div>
            <Progress percent={progress?.percent ?? 0} status="active" />
            <Typography.Text type="secondary">
              {progress ? `正在处理（${progress.index}/${progress.total}）：${progress.fileName}` : '正在准备归档…'}
            </Typography.Text>
          </div>
        ) : null}

        {error ? <Alert type="error" showIcon message={error} /> : null}

        {result ? (
          <Space direction="vertical" size={8} style={{ width: '100%' }}>
            <Alert
              type={result.failed.length > 0 ? 'warning' : 'success'}
              showIcon
              message={`成功 ${result.archived.length} 个 / 跳过 ${result.skipped.length} 个 / 失败 ${result.failed.length} 个`}
            />
            {result.archived.length > 0 ? (
              <div>
                {result.archived.slice(0, 5).map((item) => (
                  <div key={`${item.token}-${item.relPath ?? ''}`}>
                    <Tag color="green">成功</Tag>
                    {item.fileName}
                  </div>
                ))}
                {result.archived.length > 5 ? (
                  <Typography.Text type="secondary">… 共 {result.archived.length} 个</Typography.Text>
                ) : null}
              </div>
            ) : null}
            {result.skipped.length > 0 ? (
              <div>
                {result.skipped.slice(0, 5).map((item) => (
                  <div key={`skip-${item.token}-${item.fileName}`}>
                    <Tag>跳过</Tag>
                    {item.fileName}
                    {item.reason ? <Typography.Text type="secondary">（{item.reason}）</Typography.Text> : null}
                  </div>
                ))}
              </div>
            ) : null}
            {failedReasons.length > 0 ? (
              <div>
                {failedReasons.slice(0, 5).map((item) => (
                  <div key={`fail-${item.token}-${item.fileName}`}>
                    <Tag color="red">失败</Tag>
                    {item.fileName || '未知文件'}
                    <Typography.Text type="secondary">（{item.reason}）</Typography.Text>
                  </div>
                ))}
                {failedReasons.length > 5 ? (
                  <Typography.Text type="secondary">… 共 {failedReasons.length} 个失败</Typography.Text>
                ) : null}
              </div>
            ) : null}
          </Space>
        ) : null}
      </Space>
    </Modal>
  )
}
