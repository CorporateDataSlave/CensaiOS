import React from 'react';
import { reportError } from '../../lib/selfFix/reporter.js';
import { logFailure } from '../../lib/appLog/browserLog.js';
import { Icon } from '../Icons.jsx';
import { windowDisplayName, isDownloadFailure } from './windowDisplayName.js';

// One window that crashes stays inside its own frame: it says what happened
// in plain words, offers the one step that can help, and keeps the program's
// own message folded away for anyone who needs it.
export class WindowLazyErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null, tries: 0 };
    this.tryAgain = () => this.setState((s) => ({ error: null, tries: s.tries + 1 }));
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    logFailure('error-boundary: a window crashed while drawing', error, 'error-boundary', 'error');
    reportError({ kind: 'window-crash', error, windowKind: this.props.win?.kind || this.props.type || null, componentStack: info?.componentStack });
    // Show it in the Inbox window as a board error.
    window.dispatchEvent(new CustomEvent('censai:board-error', {
      detail: { message: `${this.props.type || 'A window'} crashed: ${error?.message || error}`, detail: error?.stack || '' },
    }));
  }

  componentDidUpdate(prevProps) {
    const previousKey = `${prevProps.win?.id || ''}:${prevProps.type || ''}`;
    const nextKey = `${this.props.win?.id || ''}:${this.props.type || ''}`;
    if (this.state.error && previousKey !== nextKey) {
      this.setState({ error: null, tries: 0 });
    }
  }

  render() {
    const { error, tries } = this.state;
    if (!error) return <React.Fragment key={tries}>{this.props.children}</React.Fragment>;

    const name = windowDisplayName(this.props.win, this.props.type);
    const download = isDownloadFailure(error);
    const message = error?.message || String(error);
    return (
      <div className="hb-win-state" role="alert" data-failed={download ? 'download' : 'crash'}>
        <div className="hb-empty">
          <span className="hb-empty-icon hb-win-state-icon" aria-hidden="true"><Icon.Alert size={20} /></span>
          <div className="hb-empty-title">{download ? `Could not load ${name}` : `${name} stopped working`}</div>
          <div className="hb-empty-text">
            {download
              ? 'Its code did not download, usually because the app was just updated or the connection dropped. Reload the app to get the newest version. Your board is saved.'
              : 'Something inside this window failed while drawing. The rest of your board is fine. Try opening it again; if it keeps happening, close the window and open a new one.'}
          </div>
          <div className="hb-empty-actions">
            {download
              ? <button type="button" className="hb-win-state-btn" onClick={() => window.location.reload()}><Icon.Refresh size={14} /> Reload the app</button>
              : <button type="button" className="hb-win-state-btn" onClick={this.tryAgain}><Icon.Refresh size={14} /> Try again</button>}
            {/* A second failure in a row may be code that never loaded, which only a reload fetches again. */}
            {!download && tries > 0 && (
              <button type="button" className="hb-win-state-btn" data-quiet onClick={() => window.location.reload()}>Reload the app</button>
            )}
          </div>
          <details className="hb-win-state-details">
            <summary>What went wrong</summary>
            <div className="hb-empty-detail">{message}</div>
          </details>
        </div>
      </div>
    );
  }
}
