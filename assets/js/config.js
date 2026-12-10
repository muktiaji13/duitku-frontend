/**
 * DuitKu Environment & Split-Domain Configuration
 * Automatically resolves API base URL across:
 * 1. Production Web (https://duitku.mukutist.my.id) -> https://api-duitku.mukutist.my.id
 * 2. Cordova Android App (file:// or https://localhost with window.cordova) -> https://api-duitku.mukutist.my.id
 * 3. Local Decoupled Web Server (http://localhost:5173) -> http://localhost:3000
 * 4. Local Unified Dev Server (http://localhost:3000) -> "" (same-origin)
 */
(function (global) {
  const PROD_API_URL = "https://api-duitku.mukutist.my.id";
  const PROD_WEB_HOST = "duitku.mukutist.my.id";
  const CUSTOM_API_KEY = "duitku_custom_api_base_v1";
  const APP_VERSION = global.DUITKU_APP_VERSION || "2.3.4";

  function detectCordova() {
    if (typeof global.__DUITKU_FORCE_CORDOVA === "boolean") {
      return global.__DUITKU_FORCE_CORDOVA;
    }
    return Boolean(
      global.cordova ||
        global.Capacitor ||
        location.protocol === "file:" ||
        (location.hostname === "localhost" && location.protocol === "https:")
    );
  }

  function resolveApiBaseUrl() {
    try {
      const custom = localStorage.getItem(CUSTOM_API_KEY);
      if (custom && custom.trim()) {
        return custom.trim().replace(/\/$/, "");
      }
    } catch (_) {}

    if (global.DUITKU_API_BASE) {
      return String(global.DUITKU_API_BASE).replace(/\/$/, "");
    }

    if (detectCordova()) {
      return PROD_API_URL;
    }

    if (location.hostname === "localhost" || location.hostname === "127.0.0.1") {
      if (location.port && location.port !== "3000") {
        return "http://localhost:3000";
      }
      return "";
    }

    // Any production / cloud frontend host (duitku.mukutist.my.id or *.vercel.app) talks to PROD_API_URL
    return PROD_API_URL;
  }

  global.DuitKuConfig = {
    PROD_API_URL,
    PROD_WEB_HOST,
    CUSTOM_API_KEY,
    APP_VERSION,
    getAppVersion() {
      return String(global.DUITKU_APP_VERSION || APP_VERSION).trim().replace(/^v/i, "");
    },
    isCordova: detectCordova,
    getApiBaseUrl: resolveApiBaseUrl
  };
})(window);
