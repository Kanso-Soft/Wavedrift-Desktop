import { Component, type ErrorInfo, type ReactNode } from "react";
import { tr } from "./lib/i18n";

interface Props {
  children: ReactNode;
}
interface State {
  error: Error | null;
}

// React 19 fully unmounts #root on an uncaught error — without this, a
// crash anywhere in the tree is a frozen dark screen with no way back
// short of restarting the app.
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Unhandled render error:", error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex h-screen w-screen flex-col items-center justify-center gap-4 bg-[var(--bg-canvas,#0a0b16)] p-8 text-[var(--text-primary,#e8e9f7)] select-none">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border-0 bg-red-500/15 text-red-400 font-bold text-lg shadow-sm">!</div>
          <h2 className="font-display text-lg font-semibold text-white">{tr("Что-то пошло не так")}</h2>
          <p className="max-w-md text-center font-mono text-sm text-[var(--text-muted,#9498c0)]">{this.state.error.message}</p>
          <button
            className="rounded-xl border-0 bg-[var(--accent)] text-[#0b0f19] px-5 py-2.5 text-sm font-bold shadow-md hover:brightness-110 active:scale-95 transition-all cursor-pointer"
            onClick={() => location.reload()}
          >
            {tr("Перезагрузить интерфейс")}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
