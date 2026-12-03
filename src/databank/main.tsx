import { MotionProvider, ToastProvider } from "@stratagem/design-system";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { StoreProvider } from "./store";
import "./app.css";

// Entry point of the databank window. The providers are the design system's (motion, toasts)
// and this app's store, mounted once around everything.
const root = document.getElementById("root");
if (!root) throw new Error("index.html is missing #root");

createRoot(root).render(
  <StrictMode>
    <MotionProvider>
      <ToastProvider>
        <StoreProvider>
          <App />
        </StoreProvider>
      </ToastProvider>
    </MotionProvider>
  </StrictMode>,
);
