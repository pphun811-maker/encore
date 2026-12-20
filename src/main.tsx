import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@applemusic-like-lyrics/core/style.css";
import {
  applyAccentToDocument,
  readStoredAccentColor,
} from "./lib/accentColors";
import { App } from "./App";
import "./index.css";

applyAccentToDocument(readStoredAccentColor());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
