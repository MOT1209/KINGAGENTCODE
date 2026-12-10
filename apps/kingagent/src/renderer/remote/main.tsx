import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { Lang } from "../../shared/i18n";
import { I18nProvider } from "../src/i18n";
import { RemoteApp } from "./RemoteApp";
import "../src/styles.css";
import "./remote.css";

/** The phone's language: Arabic, German or English. */
const lang: Lang = /^ar\b/i.test(navigator.language) ? "ar" : /^de\b/i.test(navigator.language) ? "de" : "en";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider lang={lang} fontScale={1}>
      <RemoteApp />
    </I18nProvider>
  </StrictMode>,
);
