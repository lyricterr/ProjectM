/**
 * 提醒中心（05 U-11）：未读在前，点击跳转关联对象。
 */
import { useCallback, useEffect, useState } from 'react'
import { Button, Badge, Empty, List, Modal, Space, Spin, Tabs, Tag, message } from 'antd'
import {
  AccountBookOutlined,
  BellOutlined,
  CheckSquareOutlined,
  FlagOutlined,
  ReloadOutlined,
  ToolOutlined
} from '@ant-design/icons'
import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import PageContainer from '@renderer/components/PageContainer'
import { call, onEvent } from '@renderer/lib/ipc'
import { useAppStore } from '@renderer/stores/app'
import type { ReminderItem } from '@shared/types/reminder'

type TabKey = 'unread' | 'read' | 'all'

const ICON: Record<ReminderItem['refType'], { icon: ReactNode; color: string }> = {
  payment: { icon: <AccountBookOutlined />, color: '#1677ff' },
  maintenance: { icon: <ToolOutlined />, color: '#fa8c16' },
  todo: { icon: <CheckSquareOutlined />, color: '#cf1322' },
  stage: { icon: <FlagOutlined />, color: '#8c8c8c' },
  system: { icon: <BellOutlined />, color: '#1677ff' }
}

function routeOf(item: ReminderItem): string {
  switch (item.refType) {
    case 'payment':
      return item.projectId
        ? `/projects/${item.projectId}?tab=payments&node=${item.refId ?? ''}`
        : '/payments'
    case 'maintenance':
      return item.projectId ? `/maintenance?project=${item.projectId}` : '/maintenance'
    case 'stage':
      return item.projectId ? `/projects/${item.projectId}?tab=stages` : '/projects'
    case 'todo':
      return item.refId ? `/todos?todo=${item.refId}` : '/todos'
    default:
      return '/todos'
  }
}

export default function RemindersPage(): JSX.Element {
  const navigate = useNavigate()
  const setUnreadReminders = useAppStore((state) => state.setUnreadReminders)
  const [tab, setTab] = useState<TabKey>('unread')
  const [rows, setRows] = useState<ReminderItem[]>([])
  const [unread, setUnread] = useState(0)
  const [loading, setLoading] = useState(false)

  const load = useCallback(
    async (key: TabKey, silent = false) => {
      if (!silent) setLoading(true)
      try {
        const data = await call('reminder:list', {
          status: key === 'all' ? 'all' : key,
          page: 1,
          pageSize: 200
        })
        setRows(data.rows)
        setUnread(data.unread)
        setUnreadReminders(data.unread)
      } catch {
        // call 已提示
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [setUnreadReminders]
  )

  useEffect(() => {
    void load(tab)
  }, [load, tab])

  useEffect(() => {
    const offNew = onEvent('evt:reminder:new', () => {
      void load(tab, true)
    })
    const offChanged = onEvent('evt:data:changed', (payload) => {
      if (payload.domain === 'reminder') void load(tab, true)
    })
    return () => {
      offNew()
      offChanged()
    }
  }, [load, tab])

  const handleOpen = async (item: ReminderItem): Promise<void> => {
    if (item.status === 'unread') {
      try {
        await call('reminder:markRead', { ids: [item.id] }, { silent: true })
        setRows((prev) =>
          prev.map((row) =>
            row.id === item.id
              ? { ...row, status: 'read', readAt: new Date().toISOString() }
              : row
          )
        )
        const next = Math.max(0, unread - 1)
        setUnread(next)
        setUnreadReminders(next)
      } catch {
        // 标记已读失败不阻塞跳转
      }
    }
    navigate(routeOf(item))
  }

  const handleMarkAllRead = async (): Promise<void> => {
    try {
      const result = await call('reminder:markAllRead', {})
      message.success(result.updated > 0 ? `已标记 ${result.updated} 条为已读` : '没有未读提醒')
      void load(tab)
    } catch {
      // call 已提示
    }
  }

  const handleClearRead = (): void => {
    Modal.confirm({
      title: '清空已读提醒',
      content: '已读提醒将从列表中移除（不影响关联记录），确定继续？',
      okText: '清空',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          const data = await call('reminder:list', { status: 'read', page: 1, pageSize: 500 })
          if (data.rows.length === 0) {
            message.info('没有可清空的已读提醒')
            return
          }
          const result = await call('reminder:dismiss', { ids: data.rows.map((row) => row.id) })
          message.success(`已清空 ${result.updated} 条已读提醒`)
          void load(tab)
        } catch {
          // call 已提示
        }
      }
    })
  }

  const renderItem = (item: ReminderItem): JSX.Element => {
    const icon = ICON[item.refType]
    const isUnread = item.status === 'unread'
    return (
      <List.Item
        key={item.id}
        style={{
          cursor: 'pointer',
          padding: '12px 8px',
          borderRadius: 6,
          background: isUnread ? '#f0f7ff' : undefined
        }}
        onClick={() => void handleOpen(item)}
      >
        <div style={{ display: 'flex', gap: 12, width: '100%' }}>
          <div style={{ fontSize: 20, color: icon.color, lineHeight: '26px' }}>{icon.icon}</div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <Space size={6} wrap>
              {isUnread ? (
                <span
                  style={{
                    display: 'inline-block',
                    width: 8,
                    height: 8,
                    borderRadius: 4,
                    background: '#1677ff'
                  }}
                />
              ) : null}
              <span style={{ fontWeight: isUnread ? 600 : 400 }}>{item.title}</span>
              {item.level !== 'info' ? (
                <Tag color={item.level === 'urgent' ? 'red' : 'orange'}>
                  {item.level === 'urgent' ? '紧急' : '重要'}
                </Tag>
              ) : null}
            </Space>
            <div style={{ color: '#595959', fontSize: 13, marginTop: 2 }}>{item.body ?? '—'}</div>
            <div style={{ color: '#8c8c8c', fontSize: 12, marginTop: 4 }}>
              {item.projectName ?? '系统提醒'} · {item.scheduledFor}
            </div>
          </div>
        </div>
      </List.Item>
    )
  }

  const emptyText =
    tab === 'unread' ? '暂无未读提醒' : tab === 'read' ? '暂无已读提醒' : '暂无提醒'

  return (
    <PageContainer
      title="提醒中心"
      subtitle="收款、维保、里程碑与待办的到期提醒"
      extra={
        <Space>
          <Button icon={<ReloadOutlined />} onClick={() => void load(tab)}>
            刷新
          </Button>
          <Button onClick={() => void handleMarkAllRead()} disabled={unread === 0}>
            全部已读
          </Button>
          <Button danger onClick={handleClearRead}>
            清空已读
          </Button>
        </Space>
      }
    >
      <Tabs
        activeKey={tab}
        onChange={(key) => setTab(key as TabKey)}
        items={[
          {
            key: 'unread',
            label: (
              <Space size={6}>
                未读
                <Badge count={unread} size="small" overflowCount={99} />
              </Space>
            )
          },
          { key: 'read', label: '已读' },
          { key: 'all', label: '全部' }
        ]}
      />
      <Spin spinning={loading}>
        {rows.length === 0 && !loading ? (
          <Empty description={emptyText} style={{ paddingTop: 60 }} />
        ) : (
          <List dataSource={rows} renderItem={renderItem} split={false} />
        )}
      </Spin>
    </PageContainer>
  )
}
