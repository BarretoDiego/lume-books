import { Component, type ReactNode } from "react";

export default class ErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed)
      return (
        <main className="empty-state" style={{ minHeight: "100vh" }}>
          <h1>Não foi possível abrir esta tela.</h1>
          <p>
            Seu acompanhamento continua salvo. Recarregue a biblioteca para
            tentar novamente.
          </p>
          <button
            className="button button-primary"
            onClick={() => window.location.reload()}
          >
            Recarregar biblioteca
          </button>
        </main>
      );
    return this.props.children;
  }
}
