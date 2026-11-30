/**
 * Popup entrypoint.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { initPopupView } from "../ui/popup/popup-view.js";

// Dismiss popup cleanly when user switches windows (e.g. Alt+Tab on Windows) while
// preserving native <select> dropdown interaction inside the popup.
window.addEventListener("blur", () => {
  if (document.activeElement?.tagName === "SELECT") {
    return;
  }
  window.close();
});

void initPopupView();
