import { Component, type ErrorInfo, type ReactNode } from 'react';

/**
 * What shows when drawing a screen fails, instead of an empty window. "Start again" loads the
 * page afresh; a load goes on in main and shows again.
 */
export class Crashed extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(err: unknown, info: ErrorInfo) {
    const what = err instanceof Error ? (err.stack ?? err.message) : String(err);
    void window.api.log('error', `screen crashed: ${what}\nin:${info.componentStack ?? ''}`);
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      // The mark tells `--smoke-test` that this isn't the app (`rendererDrew` in main).
      <main className="panel panel--center" role="alert" data-crashed>
        <div className="hero" aria-hidden>
          🙈
        </div>
        <h1>Oops! Something got mixed up</h1>
        <p>Your music is safe. Leave your card where it is, and press the button.</p>
        <button className="button button--go" autoFocus onClick={() => window.location.reload()}>
          Start again
        </button>
        <p className="muted">If you see this a lot, tell a grown-up.</p>
      </main>
    );
  }
}
