import { Component, type ErrorInfo, type ReactElement, type ReactNode } from 'react'
import { Button, Result } from 'antd'

interface Props {
  children: ReactNode
}

interface State {
  error: Error | null
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    void window.projectm.invoke('log:renderer', {
      level: 'error',
      message: error.message,
      stack: `${error.stack ?? ''}\n${info.componentStack ?? ''}`
    })
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <Result
          status="error"
          title="页面出错了"
          subTitle={this.state.error.message}
          extra={
            <Button
              type="primary"
              onClick={() => {
                this.setState({ error: null })
                window.location.hash = '#/home'
                window.location.reload()
              }}
            >
              返回首页
            </Button>
          }
        />
      )
    }
    return this.props.children as ReactElement
  }
}

export default ErrorBoundary
