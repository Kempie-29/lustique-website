import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/components.css";
import "./styles/dashboard-mobile.css";

// Gate JS-only enhancements (photo blur-up) so content always shows without, or
// with stale, JavaScript — mirrors the live `html.js` class.
document.documentElement.classList.add("js");

// PWA shell (public/sw.js): registered after load, production only. The site
// works without it — an offline failure here is silently ignored.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(() => {});
  });
}

createRoot(document.getElementById("root")!).render(<App />);