import { StrictMode, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import ErrorBoundary from "./ErrorBoundary";
import "./styles.css";
import "./shelf.css";
import "./technical-covers.css";
import "./sidebar.css";
import './device.css';
import './catalog-layout.css';
import {startPwa} from './PwaPanel';

const SimulatorPage=lazy(()=>import("./SimulatorPage"));
const isSimulator=location.pathname==="/simulador"||location.pathname.startsWith("/simulador/");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      {isSimulator?<Suspense fallback={<main className="main-content">Abrindo o simulador…</main>}><SimulatorPage/></Suspense>:<App />}
    </ErrorBoundary>
  </StrictMode>,
);
void startPwa();
