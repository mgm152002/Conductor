import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangleIcon } from '../ui/icons';

// Agent-made visuals (forms, charts, diagrams, files) render untrusted
// content. If one throws while rendering, only that block shows an error
// card with its source; the rest of the reply and the app keep working.

interface Props { label: string; source: string; children?: ReactNode }
interface State { error: Error | null }

export class VisualErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.warn(`[conductor] a ${this.props.label} block could not be shown:`, error, info.componentStack);
  }

  override componentDidUpdate(previous: Props): void {
    // New content (e.g. the reply finished streaming) gets a fresh try.
    if (this.state.error !== null && previous.source !== this.props.source) this.setState({ error: null });
  }

  override render(): ReactNode {
    if (this.state.error === null) return this.props.children;
    return (
      <figure className="my-1 bg-transparent" aria-label={`${this.props.label} that could not be shown`}>
        <figcaption className="flex items-center gap-1.5 px-1 py-1.5 text-2xs font-medium text-muted-foreground">
          <AlertTriangleIcon size={12} className="text-warning" />
          <span className="min-w-0 flex-1 truncate">This {this.props.label} could not be shown: {this.state.error.message}</span>
        </figcaption>
        <div className="overflow-hidden rounded-xl border border-border bg-code">
          <div className="border-b border-border px-3 py-1 font-mono text-3xs text-muted-foreground">{this.props.label}</div>
          <pre className="max-h-64 overflow-auto px-3 py-2.5 font-mono text-xs leading-relaxed">{this.props.source}</pre>
        </div>
      </figure>
    );
  }
}
