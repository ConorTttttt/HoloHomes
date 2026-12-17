import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

type ErrorBoundaryState = {
  error: Error | null;
  componentStack: string | null;
};

type AppErrorBoundaryProps = {
  children: ReactNode;
};

/**
 * Top-level Error Boundary wrapping `<App />` so any uncaught runtime crash
 * renders the error message and stack trace on screen instead of a blank page.
 */
export class AppErrorBoundary extends Component<AppErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    error: null,
    componentStack: null,
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error, componentStack: null };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    this.setState({
      error,
      componentStack: info.componentStack ?? null,
    });
    console.error('[HoloHomes] Uncaught UI error:', error, info.componentStack);
  }

  render(): ReactNode {
    const { error, componentStack } = this.state;
    if (!error) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FAF9F6] p-6 text-[#231D1A]">
        <div className="w-full max-w-2xl rounded-2xl border border-[#E8E2D9] bg-white p-6 shadow-lg sm:p-8">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#FEE2E2] text-[#B91C1C]">
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="font-editorial text-xl font-semibold text-[#231D1A]">
                HoloHomes encountered a runtime error
              </h1>
              <p className="mt-1 text-sm text-[#6B625C]">
                {error.name}: {error.message || 'An unexpected error occurred while rendering the interface.'}
              </p>
            </div>
          </div>

          {(error.stack || componentStack) && (
            <pre className="mt-4 max-h-72 overflow-auto rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3.5 font-mono text-[11px] leading-relaxed text-[#4A413B] whitespace-pre-wrap break-words">
              {error.stack}
              {componentStack ? `\n\nComponent stack:${componentStack}` : ''}
            </pre>
          )}

          <div className="mt-5 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 rounded-xl bg-[#2B2320] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Reload window
            </button>
            <button
              type="button"
              onClick={() => this.setState({ error: null, componentStack: null })}
              className="rounded-xl border border-[#E8E2D9] bg-white px-4 py-2 text-xs font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
            >
              Try recovering
            </button>
          </div>
        </div>
      </div>
    );
  }
}

type MapErrorBoundaryProps = {
  children: ReactNode;
};

/**
 * Isolated Error Boundary around `<ExploreMap />` so WebGL / MapLibre failures
 * degrade gracefully without taking down the rest of the application.
 */
export class MapErrorBoundary extends Component<MapErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    error: null,
    componentStack: null,
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error, componentStack: null };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    this.setState({
      error,
      componentStack: info.componentStack ?? null,
    });
    console.warn('[HoloHomes] ExploreMap error caught by MapErrorBoundary:', error);
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) {
      return this.props.children;
    }

    return (
      <div
        data-testid="explore-map-fallback"
        className="flex h-full min-h-[340px] w-full flex-col items-center justify-center rounded-2xl border border-[#E8E2D9] bg-[#EFECE5] p-6 text-center text-[#231D1A]"
      >
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-[#B86B21] shadow-xs">
          <AlertTriangle className="h-6 w-6" aria-hidden="true" />
        </div>
        <h2 className="mt-4 font-editorial text-base font-semibold">
          Interactive map unavailable
        </h2>
        <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-[#6B625C]">
          WebGL2 rendering could not be initialized in this window. You can continue browsing, filtering, and booking stays in the list.
        </p>
        <p className="mt-2 max-w-sm rounded-lg bg-white/80 px-3 py-1.5 font-mono text-[11px] text-[#6B625C]">
          {error.message}
        </p>
        <button
          type="button"
          onClick={() => this.setState({ error: null, componentStack: null })}
          className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-[#2B2320] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Retry map
        </button>
      </div>
    );
  }
}
