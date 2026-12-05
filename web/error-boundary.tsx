import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';

export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('界面渲染失败', error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return <main className="crash-panel" role="alert">
      <strong>界面未能显示</strong>
      <p>可以重新加载后继续使用。</p>
      <button className="primary" onClick={() => location.reload()}>重新加载</button>
    </main>;
  }
}