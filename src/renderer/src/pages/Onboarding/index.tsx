/**
 * 首次启动向导（T0-05）：欢迎 → 项目根目录 → 备份目录 → 完成。
 */
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Alert,
  Button,
  Col,
  Descriptions,
  Input,
  InputNumber,
  Result,
  Row,
  Space,
  Steps,
  Typography,
  message
} from 'antd'
import { CheckCircleTwoTone, FolderOpenOutlined } from '@ant-design/icons'
import { call } from '@renderer/lib/ipc'
import { useAppStore } from '@renderer/stores/app'
import type { AppSettings, CheckRootResult } from '@shared/types/settings'
import { APP_NAME } from '@shared/constants'

export default function OnboardingPage(): JSX.Element {
  const navigate = useNavigate()
  const setFirstRun = useAppStore((state) => state.setFirstRun)
  const [step, setStep] = useState(0)
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [root, setRoot] = useState('')
  const [backupDir, setBackupDir] = useState('')
  const [backupKeep, setBackupKeep] = useState(7)
  const [skipBackup, setSkipBackup] = useState(false)
  const [checking, setChecking] = useState(false)
  const [checkResult, setCheckResult] = useState<CheckRootResult | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void (async () => {
      try {
        const current = await call('settings:get', {}, { silent: true })
        setSettings(current)
        if (current.projectRoot) {
          setRoot(current.projectRoot)
        }
        setBackupDir(current.backupDir)
        setBackupKeep(current.backupKeep || 7)
      } catch (err) {
        setError(err instanceof Error ? err.message : '读取设置失败')
      }
    })()
  }, [])

  const pickFolder = async (target: 'root' | 'backup'): Promise<void> => {
    try {
      const result = await call('dialog:pickFolder', {
        title: target === 'root' ? '选择项目根目录' : '选择备份目录'
      })
      if (!result.path) return
      if (target === 'root') {
        setRoot(result.path)
        setCheckResult(null)
        await checkRoot(result.path)
      } else {
        setBackupDir(result.path)
        setSkipBackup(false)
      }
    } catch {
      /* 已提示 */
    }
  }

  const checkRoot = async (path = root): Promise<void> => {
    if (!path.trim()) {
      message.error('请选择项目根目录')
      return
    }
    setChecking(true)
    try {
      const result = await call('settings:checkRoot', { path: path.trim() })
      setCheckResult(result)
    } catch {
      setCheckResult(null)
    } finally {
      setChecking(false)
    }
  }

  const finish = async (): Promise<void> => {
    if (!root.trim()) {
      message.error('请选择项目根目录')
      setStep(1)
      return
    }
    const finalBackup = skipBackup ? backupDir || settings?.backupDir || '' : backupDir.trim()
    if (!skipBackup && !finalBackup) {
      message.error('请选择备份目录，或勾选跳过')
      setStep(2)
      return
    }
    setSubmitting(true)
    try {
      await call('settings:completeWizard', {
        projectRoot: root.trim(),
        backupDir: finalBackup || settings?.backupDir || ''
      })
      if (backupKeep !== (settings?.backupKeep ?? 7)) {
        await call('settings:update', { patch: { backupKeep } })
      }
      setFirstRun(false)
      message.success('初始化完成，开始使用吧')
      navigate('/home', { replace: true })
    } catch {
      /* 已提示 */
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div style={{ maxWidth: 820, margin: '48px auto', padding: '0 24px' }}>
      <Typography.Title level={2} style={{ textAlign: 'center', marginBottom: 4 }}>
        欢迎使用 {APP_NAME}
      </Typography.Title>
      <Typography.Paragraph type="secondary" style={{ textAlign: 'center', marginBottom: 24 }}>
        几步完成初始化：选择项目根目录，之后所有项目文件夹都会创建在这里。
      </Typography.Paragraph>

      <Steps
        current={step}
        size="small"
        style={{ marginBottom: 28 }}
        items={[{ title: '欢迎' }, { title: '项目根目录' }, { title: '备份目录' }, { title: '完成' }]}
      />

      {error ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          message="初始化失败"
          description={error}
          action={
            <Button size="small" onClick={() => window.location.reload()}>
              重新加载
            </Button>
          }
        />
      ) : null}

      {step === 0 ? (
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Alert
            type="info"
            showIcon
            message="把你的项目资料集中管理"
            description={
              <ul style={{ margin: '6px 0 0 16px', padding: 0 }}>
                <li>每个项目一个独立文件夹，自动生成标准化目录骨架</li>
                <li>里程碑、收款、维保、待办统一跟踪，逾期自动提醒</li>
                <li>所有数据保存在本机，不上传云端</li>
              </ul>
            }
          />
          <Alert
            type="success"
            showIcon
            message="接下来需要选择：项目根目录（必需）与备份目录（可选）"
          />
        </Space>
      ) : null}

      {step === 1 ? (
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Typography.Text strong>选择项目根目录</Typography.Text>
          <Typography.Text type="secondary">
            建议选择空间充足的非系统盘目录（如 D:\ProjectM_Data），不要选择盘符根目录或 OneDrive 同步目录。
          </Typography.Text>
          <Row gutter={8}>
            <Col flex="auto">
              <Input
                value={root}
                placeholder="例如：D:\ProjectM_Data"
                onChange={(event) => {
                  setRoot(event.target.value)
                  setCheckResult(null)
                }}
                onBlur={() => {
                  if (root.trim()) void checkRoot()
                }}
              />
            </Col>
            <Col>
              <Button icon={<FolderOpenOutlined />} onClick={() => void pickFolder('root')}>
                浏览…
              </Button>
            </Col>
            <Col>
              <Button loading={checking} onClick={() => void checkRoot()}>
                校验目录
              </Button>
            </Col>
          </Row>
          {checkResult ? (
            checkResult.ok ? (
              <Alert
                type={checkResult.warnings.length > 0 ? 'warning' : 'success'}
                showIcon
                message={checkResult.warnings.length > 0 ? '可以使用，但请注意以下提醒' : '目录校验通过'}
                description={
                  checkResult.warnings.length > 0 ? (
                    <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>
                      {checkResult.warnings.map((warning) => (
                        <li key={warning}>{warning}</li>
                      ))}
                      {checkResult.suggestion ? <li>建议：{checkResult.suggestion}</li> : null}
                    </ul>
                  ) : (
                    '该目录可用于存放项目文件夹。'
                  )
                }
              />
            ) : (
              <Alert
                type="error"
                showIcon
                message="目录不可用"
                description={
                  <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>
                    {checkResult.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                    {checkResult.suggestion ? <li>建议：{checkResult.suggestion}</li> : null}
                  </ul>
                }
              />
            )
          ) : null}
        </Space>
      ) : null}

      {step === 2 ? (
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Typography.Text strong>选择备份目录（可跳过）</Typography.Text>
          <Typography.Text type="secondary">
            设置后可按计划自动备份数据库；稍后也能在「设置」中修改。
          </Typography.Text>
          <Row gutter={8}>
            <Col flex="auto">
              <Input
                value={backupDir}
                disabled={skipBackup}
                placeholder="例如：E:\ProjectM_Backup"
                onChange={(event) => setBackupDir(event.target.value)}
              />
            </Col>
            <Col>
              <Button icon={<FolderOpenOutlined />} disabled={skipBackup} onClick={() => void pickFolder('backup')}>
                浏览…
              </Button>
            </Col>
          </Row>
          <Space size={16} wrap>
            <Space size={6}>
              <Typography.Text>保留备份份数</Typography.Text>
              <InputNumber
                min={1}
                max={100}
                value={backupKeep}
                onChange={(value) => setBackupKeep(value ?? 7)}
                style={{ width: 100 }}
              />
            </Space>
            <Button type={skipBackup ? 'primary' : 'default'} onClick={() => setSkipBackup((prev) => !prev)}>
              {skipBackup ? '已选择跳过备份' : '暂时跳过备份'}
            </Button>
            {settings?.backupDir ? (
              <Button type="link" onClick={() => { setBackupDir(settings.backupDir); setSkipBackup(false) }}>
                使用默认目录：{settings.backupDir}
              </Button>
            ) : null}
          </Space>
        </Space>
      ) : null}

      {step === 3 ? (
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Result
            icon={<CheckCircleTwoTone twoToneColor="#52c41a" />}
            title="准备就绪"
            subTitle="点击「完成初始化」后将写入设置并进入首页。"
          />
          <Descriptions bordered size="small" column={1}>
            <Descriptions.Item label="项目根目录">{root || '--'}</Descriptions.Item>
            <Descriptions.Item label="备份目录">
              {skipBackup ? `跳过（默认：${settings?.backupDir || '未设置'}）` : backupDir || '--'}
            </Descriptions.Item>
            <Descriptions.Item label="保留备份份数">{backupKeep} 份</Descriptions.Item>
          </Descriptions>
          <Alert type="info" showIcon message="稍后可在「设置」中随时修改项目根目录、备份与提醒策略。" />
        </Space>
      ) : null}

      <div style={{ marginTop: 28, display: 'flex', justifyContent: 'space-between' }}>
        <Button disabled={step === 0 || submitting} onClick={() => setStep((prev) => prev - 1)}>
          上一步
        </Button>
        <Space>
          {step < 3 ? (
            <Button
              type="primary"
              onClick={() => {
                if (step === 1) {
                  if (!root.trim()) {
                    message.error('请选择项目根目录')
                    return
                  }
                  if (!checkResult) {
                    void checkRoot()
                    return
                  }
                  if (!checkResult.ok) {
                    message.error('请先选择一个可用的项目根目录')
                    return
                  }
                }
                setStep((prev) => prev + 1)
              }}
            >
              下一步
            </Button>
          ) : (
            <Button type="primary" loading={submitting} onClick={() => void finish()}>
              完成初始化
            </Button>
          )}
        </Space>
      </div>
    </div>
  )
}
