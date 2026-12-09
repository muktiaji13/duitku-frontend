/**
 * DuitKu Core Frontend Engine (Offline-First Sync Queue + Split-Domain Ready)
 * - Offline-First Outbox Queue (`duitku_sync_outbox_v1`): writes locally first, queues upload,
 *   sends idempotent UUIDs to `/api/sync`, and deletes queue items immediately upon confirmation
 *   so local & TiDB never duplicate.
 * - Top-right color-coded Toast Notification system (success, error, warning, info)
 * - Inline Form Field Validation helper (red border + message below input)
 * - Shared App Shell with live Offline/Sync Queue status indicator
 */
(function (global) {
  const STORAGE_KEY = "duitku_tidb_state_cache_v2";
  const TOKEN_KEY = "duitku_auth_token_v1";
  const OUTBOX_KEY = "duitku_sync_outbox_v1";
  const SEEN_NOTIFS_KEY = "duitku_seen_system_notifs_v1";
  const PUSH_ENDPOINT_KEY = "duitku_push_endpoint_v1";
  const DISMISSED_APK_VER_KEY = "duitku_dismissed_apk_version_v1";
  const SESSION_APK_PROMPT_KEY = "duitku_session_apk_prompted_v1";

  const EMPTY_STATE = {
    user: {
      id: null,
      name: "Pengguna",
      shortName: "Pengguna",
      email: "",
      avatarUrl: "",
      authProvider: "local",
      emailVerified: true,
      role: "Personal",
      status: "Aktif",
      walletsConnected: 0,
      monthlyIncomeTarget: 0,
      supportEmail: "support_duitku@mukutist.my.id"
    },
    transactions: [],
    budgets: [],
    notifications: [],
    socialSummary: {
      publicUuid: "",
      username: "",
      verifiedRole: null,
      systemRole: "USER",
      isPrivate: true,
      pendingFollowRequests: 0
    }
  };

  let memoryState = null;
  let lastRenderOptions = null;
  let isFlushingQueue = false;

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function generateUUID() {
    if (global.crypto && typeof global.crypto.randomUUID === "function") {
      return global.crypto.randomUUID();
    }
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === "x" ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function isBrowserOnline() {
    return navigator.onLine !== false;
  }

  function getToken() {
    try {
      return localStorage.getItem(TOKEN_KEY) || "";
    } catch (_) {
      return "";
    }
  }

  function isAuthenticated() {
    return Boolean(getToken());
  }

  function isAuthPage() {
    const p = (location.pathname || "").toLowerCase();
    return (
      p.endsWith("/login.html") ||
      p.endsWith("login.html") ||
      p === "/login" ||
      p.endsWith("/register.html") ||
      p.endsWith("register.html") ||
      p === "/register"
    );
  }

  if (!isAuthPage() && !isAuthenticated()) {
    location.replace("login.html");
  }

  function setAuthSession(token, state) {
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      if (state) saveState(state);
      syncNativeAndroidNotifyAuth();
    } catch (_) {}
  }

  function clearAuthSession() {
    memoryState = null;
    try {
      if (global.DuitKuNativeNotify && typeof global.DuitKuNativeNotify.clearAuth === "function") {
        global.DuitKuNativeNotify.clearAuth().catch(() => {});
      }
      const prevEndpoint = localStorage.getItem(PUSH_ENDPOINT_KEY);
      if (prevEndpoint && getToken() && isBrowserOnline()) {
        fetch(`${getApiBase()}/api/state/push/unsubscribe`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${getToken()}`
          },
          body: JSON.stringify({ endpoint: prevEndpoint })
        }).catch(() => {});
      }
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(OUTBOX_KEY);
      localStorage.removeItem(PUSH_ENDPOINT_KEY);
    } catch (_) {}
  }

  function logout() {
    try {
      if (global.DuitKuNativeGoogle && typeof global.DuitKuNativeGoogle.signOut === "function") {
        global.DuitKuNativeGoogle.signOut().catch(() => {});
      }
    } catch (_) {}
    clearAuthSession();
    location.replace("login.html");
  }

  function loadState() {
    if (memoryState) return memoryState;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.transactions) && Array.isArray(parsed.budgets)) {
          memoryState = parsed;
          return memoryState;
        }
      }
    } catch (_) {}
    memoryState = clone(EMPTY_STATE);
    return memoryState;
  }

  function saveState(state) {
    memoryState = state;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {}
  }

  /* =========================================================
   * OFFLINE OUTBOX QUEUE MANAGEMENT (ANTI-DUPLICATE)
   * ========================================================= */
  function loadOutbox() {
    try {
      const raw = localStorage.getItem(OUTBOX_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (_) {}
    return [];
  }

  function saveOutbox(queue) {
    try {
      localStorage.setItem(OUTBOX_KEY, JSON.stringify(queue));
    } catch (_) {}
    updateSyncIndicators();
  }

  function getPendingQueueCount() {
    return loadOutbox().length;
  }

  /**
   * Enqueues a mutation into local outbox with smart coalescing so redundant
   * offline edits/deletes collapse cleanly before hitting the server.
   */
  function enqueueSyncOp({ entity, action, recordId, payload }) {
    const queue = loadOutbox();

    if (entity === "transaction" || entity === "budget") {
      const existingCreateIdx = queue.findIndex(
        (op) => op.entity === entity && op.recordId === recordId && op.action === "create"
      );

      if (action === "update" && existingCreateIdx >= 0) {
        queue[existingCreateIdx].payload = {
          ...queue[existingCreateIdx].payload,
          ...payload
        };
        saveOutbox(queue);
        return queue;
      }

      if (action === "delete" && existingCreateIdx >= 0) {
        // Item was created offline and deleted before uploading -> cancel both!
        queue.splice(existingCreateIdx, 1);
        saveOutbox(queue);
        return queue;
      }

      const existingUpdateIdx = queue.findIndex(
        (op) => op.entity === entity && op.recordId === recordId && op.action === "update"
      );
      if (action === "update" && existingUpdateIdx >= 0) {
        queue[existingUpdateIdx].payload = {
          ...queue[existingUpdateIdx].payload,
          ...payload
        };
        saveOutbox(queue);
        return queue;
      }
      if (action === "delete" && existingUpdateIdx >= 0) {
        queue.splice(existingUpdateIdx, 1);
      }
    } else if (entity === "profile" && action === "update") {
      const prevIdx = queue.findIndex((op) => op.entity === "profile" && op.action === "update");
      if (prevIdx >= 0) {
        queue[prevIdx].payload = { ...queue[prevIdx].payload, ...payload };
        saveOutbox(queue);
        return queue;
      }
    }

    queue.push({
      opId: `op-${generateUUID()}`,
      entity,
      action,
      recordId: recordId || entity,
      payload: payload || {},
      queuedAt: Date.now()
    });

    saveOutbox(queue);
    return queue;
  }

  /**
   * Re-applies any remaining unuploaded outbox items over a fresh server snapshot
   * so in-flight local edits never disappear.
   */
  function applyQueueOverlay(baseState, queue) {
    if (!queue || queue.length === 0) return baseState;
    const next = clone(baseState);

    queue.forEach((op) => {
      const p = op.payload || {};
      if (op.entity === "transaction") {
        if (op.action === "create") {
          const exists = next.transactions.some((t) => t.id === op.recordId);
          if (!exists) next.transactions.unshift({ id: op.recordId, ...p });
        } else if (op.action === "update") {
          const tx = next.transactions.find((t) => t.id === op.recordId);
          if (tx) Object.assign(tx, p);
        } else if (op.action === "delete") {
          next.transactions = next.transactions.filter((t) => t.id !== op.recordId);
        }
      } else if (op.entity === "budget") {
        if (op.action === "create") {
          const exists = next.budgets.some((b) => b.id === op.recordId);
          if (!exists) next.budgets.push({ id: op.recordId, ...p });
        } else if (op.action === "update") {
          const b = next.budgets.find((item) => item.id === op.recordId);
          if (b) Object.assign(b, p);
        } else if (op.action === "delete") {
          next.budgets = next.budgets.filter((item) => item.id !== op.recordId);
        }
      } else if (op.entity === "profile" && op.action === "update") {
        if (p.name) {
          next.user.name = p.name;
          next.user.shortName = p.name.split(/\s+/)[0] || p.name;
        }
        if (p.role !== undefined) next.user.role = p.role;
        if (p.monthlyIncomeTarget !== undefined) next.user.monthlyIncomeTarget = p.monthlyIncomeTarget;
      }
    });

    const uniqueWallets = new Set(next.transactions.map((t) => t.wallet).filter(Boolean));
    next.user.walletsConnected = uniqueWallets.size;
    return next;
  }

  function getApiBase() {
    if (global.DuitKuConfig && typeof global.DuitKuConfig.getApiBaseUrl === "function") {
      return global.DuitKuConfig.getApiBaseUrl();
    }
    if (global.DUITKU_API_BASE) return String(global.DUITKU_API_BASE).replace(/\/$/, "");
    if (location.protocol === "file:") return "https://api-duitku.mukutist.my.id";
    return "";
  }

  function getGoogleOAuthUrl() {
    const base = getApiBase();
    if (global.DuitKuConfig?.isCordova()) {
      return `${base}/api/auth/google`;
    }
    const returnTo = `${location.origin}/login.html`;
    return `${base}/api/auth/google?return_to=${encodeURIComponent(returnTo)}`;
  }

  let cachedGoogleClientId = "";

  function waitForCordovaReady(timeoutMs = 3500) {
    if (global.DuitKuNativeGoogle) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      document.addEventListener("deviceready", finish, { once: true });
      setTimeout(finish, timeoutMs);
    });
  }

  function bindGoogleLoginButton(el) {
    if (!el) return;
    if (!global.DuitKuConfig?.isCordova()) {
      el.href = getGoogleOAuthUrl();
      return;
    }

    el.href = "#";
    el.addEventListener("click", async (e) => {
      e.preventDefault();
      if (!isBrowserOnline()) {
        showToast("Login Google membutuhkan koneksi internet.", "warning");
        return;
      }

      form.setButtonLoading(el, true, "Membuka Akun Google...");
      try {
        await waitForCordovaReady();

        if (!cachedGoogleClientId) {
          const cfg = await api.getAuthConfig();
          cachedGoogleClientId = String(cfg?.googleClientId || "").trim();
        }
        if (!cachedGoogleClientId) {
          throw new Error("Konfigurasi Google Client ID belum tersedia dari server.");
        }

        if (!global.DuitKuNativeGoogle || typeof global.DuitKuNativeGoogle.signIn !== "function") {
          throw new Error("Modul login Google Android belum siap. Pastikan menggunakan APK terbaru.");
        }

        const googleAcc = await global.DuitKuNativeGoogle.signIn(cachedGoogleClientId);
        if (!googleAcc || !googleAcc.idToken) {
          throw new Error("Token akun Google tidak diterima dari perangkat.");
        }

        form.setButtonLoading(el, true, "Masuk ke DuitKu...");
        const res = await api.loginWithNativeGoogle({
          idToken: googleAcc.idToken,
          displayName: googleAcc.displayName || "",
          photoUrl: googleAcc.photoUrl || ""
        });

        showToast(res.message || "Berhasil masuk dengan akun Google!", "success");
        setTimeout(() => {
          location.replace("index.html");
        }, 300);
      } catch (err) {
        form.setButtonLoading(el, false);
        if (err && err.cancelled) {
          return;
        }
        const msg =
          typeof err === "string"
            ? err
            : err?.message || "Gagal masuk dengan akun Google di perangkat.";
        showToast(msg, "error", 5500);
      }
    });
  }

  async function apiRequest(endpoint, options = {}) {
    const base = getApiBase();
    const token = getToken();
    const headers = {
      "Content-Type": "application/json",
      ...(options.headers || {})
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    let res;
    try {
      res = await fetch(`${base}${endpoint}`, {
        ...options,
        headers
      });
    } catch (_networkErr) {
      const netErr = new Error("Tidak ada koneksi ke server API DuitKu.");
      netErr.isOfflineError = true;
      throw netErr;
    }

    let data = {};
    try {
      data = await res.json();
    } catch (_) {}

    if (res.status === 401 && !endpoint.startsWith("/api/auth/")) {
      clearAuthSession();
      if (!isAuthPage()) location.replace("login.html");
      const authErr = new Error(data.error || "Sesi berakhir, silakan masuk kembali.");
      authErr.status = 401;
      throw authErr;
    }

    if (!res.ok) {
      const err = new Error(data.error || `Permintaan gagal (${res.status})`);
      err.status = res.status;
      err.fields = data.fields || null;
      throw err;
    }

    return data;
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const rawData = atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  /* =========================================================
   * NOTIFICATION SOUND CHIME + NATIVE ANDROID HEADS-UP BRIDGE
   * ========================================================= */
  let sharedAudioCtx = null;

  function unlockAudioContextOnce() {
    try {
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) return;
      if (!sharedAudioCtx) {
        sharedAudioCtx = new AudioCtx();
      }
      if (sharedAudioCtx.state === "suspended") {
        sharedAudioCtx.resume().catch(() => {});
      }
    } catch (_) {}
  }
  document.addEventListener("pointerdown", unlockAudioContextOnce, { passive: true });

  function playNotificationSound() {
    try {
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) return false;
      if (!sharedAudioCtx) {
        sharedAudioCtx = new AudioCtx();
      }
      if (sharedAudioCtx.state === "suspended") {
        sharedAudioCtx.resume().catch(() => {});
      }
      const now = sharedAudioCtx.currentTime;

      // Crisp two-note crystal chime (E5 -> B5)
      const notes = [
        { freq: 659.25, start: 0, dur: 0.14, gain: 0.16 },
        { freq: 987.77, start: 0.11, dur: 0.24, gain: 0.20 }
      ];
      notes.forEach((n) => {
        const osc = sharedAudioCtx.createOscillator();
        const env = sharedAudioCtx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(n.freq, now + n.start);
        env.gain.setValueAtTime(0.0001, now + n.start);
        env.gain.exponentialRampToValueAtTime(n.gain, now + n.start + 0.018);
        env.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur);
        osc.connect(env);
        env.connect(sharedAudioCtx.destination);
        osc.start(now + n.start);
        osc.stop(now + n.start + n.dur + 0.02);
      });
      return true;
    } catch (_) {
      return false;
    }
  }

  function getSeenNotificationIds() {
    try {
      const raw = localStorage.getItem(SEEN_NOTIFS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.map(String);
      }
    } catch (_) {}
    return [];
  }

  function syncNativeAndroidNotifyAuth() {
    try {
      if (!global.DuitKuNativeNotify || typeof global.DuitKuNativeNotify.configureAuth !== "function") {
        return;
      }
      const token = getToken();
      if (!token) return;
      global.DuitKuNativeNotify.configureAuth({
        apiBaseUrl: getApiBase() || "https://api-duitku.mukutist.my.id",
        token,
        seenIds: getSeenNotificationIds()
      }).catch(() => {});
    } catch (_) {}
  }

  /**
   * Registers Service Worker (`sw.js`) & subscribes device to RFC 8030 Web Push
   * or configures Native Android `IMPORTANCE_HIGH` Heads-Up Notification channel + permission.
   */
  async function ensureDevicePushRegistered(vapidPublicKeyOverride = "") {
    if (!isAuthenticated() || isAuthPage()) return false;

    // 1. Cordova Android Native Heads-Up + Background Poller Plugin
    if (global.DuitKuNativeNotify && typeof global.DuitKuNativeNotify.requestPermission === "function") {
      const granted = await global.DuitKuNativeNotify.requestPermission();
      syncNativeAndroidNotifyAuth();
      return Boolean(granted);
    }

    // Fallback for legacy Cordova local-notification plugin if present
    const localNotif = global.cordova?.plugins?.notification?.local;
    if (localNotif && typeof localNotif.requestPermission === "function") {
      localNotif.requestPermission(() => {});
      return true;
    }

    if (!isBrowserOnline()) return false;

    if (
      location.protocol === "file:" ||
      !("serviceWorker" in navigator) ||
      !("PushManager" in global) ||
      !("Notification" in global) ||
      Notification.permission !== "granted"
    ) {
      return false;
    }

    try {
      let vapidKey = vapidPublicKeyOverride || loadState()?.vapidPublicKey || "";
      if (!vapidKey) {
        const keyRes = await apiRequest("/api/state/push/vapid-public-key", { method: "GET" });
        vapidKey = keyRes?.publicKey || "";
      }
      if (!vapidKey) return false;

      const reg = await navigator.serviceWorker.register("sw.js");
      await navigator.serviceWorker.ready;

      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidKey)
        });
      }

      const subJson = sub.toJSON();
      const cachedEndpoint = localStorage.getItem(PUSH_ENDPOINT_KEY);
      if (subJson?.endpoint && cachedEndpoint !== subJson.endpoint) {
        await apiRequest("/api/state/push/subscribe", {
          method: "POST",
          body: JSON.stringify({ subscription: subJson })
        });
        localStorage.setItem(PUSH_ENDPOINT_KEY, subJson.endpoint);
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  /**
   * Dispatches a real OS / Device System Notification:
   * - On Cordova Android: Native `IMPORTANCE_HIGH` Heads-Up Pop-Up Banner at top of screen + System Sound + Vibration
   * - On Web / PWA: OS Notification + Synthesized Chime Sound
   */
  function dispatchNativeDeviceNotification(n) {
    const tag = `duitku-notif-${n.id}`;
    const title = n.title || "DuitKu";
    const body = n.message || "";

    // 1. Cordova Android Native Heads-Up Plugin (`IMPORTANCE_HIGH` + Sound + Vibration)
    if (global.DuitKuNativeNotify && typeof global.DuitKuNativeNotify.show === "function") {
      global.DuitKuNativeNotify.show({
        id: n.id,
        title,
        text: body,
        force: Boolean(n.force)
      }).catch(() => {});
      return;
    }

    // 2. Legacy Cordova local-notification fallback
    const localNotif = global.cordova?.plugins?.notification?.local;
    if (localNotif && typeof localNotif.schedule === "function") {
      localNotif.schedule({
        id: 20000 + (Math.abs(Number(n.id) || 1) % 10000),
        title,
        text: body,
        sound: true,
        priority: 2,
        foreground: true,
        wakeup: true,
        vibrate: true,
        color: "#163D32"
      });
      return;
    }

    // 3. Web / PWA OS System Notification + Chime Sound
    playNotificationSound();
    if ("Notification" in global && Notification.permission === "granted") {
      if ("serviceWorker" in navigator) {
        navigator.serviceWorker.ready
          .then((reg) =>
            reg.showNotification(title, {
              body,
              tag,
              vibrate: [0, 260, 120, 260],
              renotify: true,
              silent: false,
              data: { id: n.id, url: "/index.html" }
            })
          )
          .catch(() => {
            try {
              new Notification(title, { body, tag, silent: false });
            } catch (_) {}
          });
      } else {
        try {
          new Notification(title, { body, tag, silent: false });
        } catch (_) {}
      }
    }
  }

  function announceIncomingNotifications(state) {
    const list = Array.isArray(state?.notifications) ? state.notifications : [];
    if (!list.length || isAuthPage()) return;
    let seen = [];
    try {
      const raw = localStorage.getItem(SEEN_NOTIFS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) seen = parsed;
      }
    } catch (_) {}
    const seenSet = new Set(seen.map(String));
    let changed = false;
    list.slice(0, 3).forEach((n) => {
      const key = String(n.id);
      if (!seenSet.has(key)) {
        seenSet.add(key);
        changed = true;
        dispatchNativeDeviceNotification(n);
        showToast(`${n.title} — ${n.message}`, n.variant || "info", 5200);
      }
    });
    if (changed) {
      try {
        const trimmed = Array.from(seenSet).slice(-100);
        localStorage.setItem(SEEN_NOTIFS_KEY, JSON.stringify(trimmed));
      } catch (_) {}
    }
  }

  function broadcastStateUpdate(state) {
    saveState(state);
    announceIncomingNotifications(state);
    if (state?.vapidPublicKey) {
      ensureDevicePushRegistered(state.vapidPublicKey).catch(() => {});
    }
    if (lastRenderOptions) {
      renderAppShell(lastRenderOptions, true);
    }
    global.dispatchEvent(new CustomEvent("duitku:state-updated", { detail: state }));
  }

  /**
   * Uploads all queued offline mutations to `/api/sync` and deletes confirmed
   * items from the queue so local & database never duplicate.
   */
  async function flushSyncQueue(showSuccessToast = false) {
    if (!isAuthenticated() || isFlushingQueue || !isBrowserOnline()) {
      updateSyncIndicators();
      return { synced: 0, pending: getPendingQueueCount() };
    }

    const snapshotQueue = loadOutbox();
    if (snapshotQueue.length === 0) {
      updateSyncIndicators();
      return { synced: 0, pending: 0 };
    }

    isFlushingQueue = true;
    updateSyncIndicators();

    try {
      const res = await apiRequest("/api/sync", {
        method: "POST",
        body: JSON.stringify({ operations: snapshotQueue })
      });

      const processedSet = new Set(res.processedOpIds || snapshotQueue.map((o) => o.opId));
      const latestQueue = loadOutbox().filter((op) => !processedSet.has(op.opId));
      saveOutbox(latestQueue);

      if (res.state) {
        const mergedState = applyQueueOverlay(res.state, latestQueue);
        broadcastStateUpdate(mergedState);
      }

      if (showSuccessToast && processedSet.size > 0) {
        showToast(`${processedSet.size} catatan offline berhasil tersimpan ke akunmu!`, "success");
      }

      isFlushingQueue = false;
      updateSyncIndicators();

      // If more ops arrived while flushing, flush the remainder
      if (latestQueue.length > 0 && isBrowserOnline()) {
        return flushSyncQueue(false);
      }

      return { synced: processedSet.size, pending: latestQueue.length };
    } catch (err) {
      isFlushingQueue = false;
      updateSyncIndicators();
      if (!err.isOfflineError) {
        console.warn("[DuitKu Sync Queue Error]:", err.message);
      }
      return { synced: 0, pending: getPendingQueueCount(), error: err };
    }
  }

  const api = {
    async getAuthConfig() {
      return apiRequest("/api/auth/config", { method: "GET" });
    },

    async login(credentials) {
      const res = await apiRequest("/api/auth/login", {
        method: "POST",
        body: JSON.stringify(credentials)
      });
      setAuthSession(res.token, res.state);
      return res;
    },

    async loginWithNativeGoogle(payload) {
      const res = await apiRequest("/api/auth/google/native", {
        method: "POST",
        body: JSON.stringify(payload)
      });
      setAuthSession(res.token, res.state);
      return res;
    },

    async requestRegisterOtp(payload) {
      return apiRequest("/api/auth/register/request-otp", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    },

    async resendRegisterOtp(email) {
      return apiRequest("/api/auth/register/resend-otp", {
        method: "POST",
        body: JSON.stringify({ email })
      });
    },

    async verifyRegisterOtp(payload) {
      const res = await apiRequest("/api/auth/register/verify-otp", {
        method: "POST",
        body: JSON.stringify(payload)
      });
      setAuthSession(res.token, res.state);
      return res;
    },

    async requestForgotPasswordOtp(email) {
      return apiRequest("/api/auth/forgot-password/request-otp", {
        method: "POST",
        body: JSON.stringify({ email })
      });
    },

    async confirmForgotPasswordOtp(payload) {
      return apiRequest("/api/auth/forgot-password/reset", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    },

    async syncState() {
      if (!isAuthenticated()) return loadState();
      if (!isBrowserOnline()) {
        updateSyncIndicators();
        return loadState();
      }

      // 1. Always flush local offline outbox queue BEFORE pulling server state
      if (getPendingQueueCount() > 0) {
        await flushSyncQueue(true);
        if (getPendingQueueCount() === 0) {
          return loadState();
        }
      }

      // 2. Pull latest canonical state from TiDB
      const serverState = await apiRequest("/api/state", { method: "GET" });
      const merged = applyQueueOverlay(serverState, loadOutbox());
      broadcastStateUpdate(merged);
      return merged;
    },

    async addTransaction(tx) {
      const id = `tx-${generateUUID()}`;
      const now = new Date();
      const cleanTx = {
        id,
        title: String(tx.title || "").trim(),
        merchant: String(tx.merchant || tx.wallet || "Dompet Utama").trim(),
        category: String(tx.category || "Lainnya").trim(),
        type: tx.type === "income" ? "income" : "expense",
        amount: Math.round(Number(tx.amount) || 0),
        wallet: String(tx.wallet || "Dompet Utama").trim(),
        date: String(tx.date || localDateISO(now)).trim(),
        time: String(tx.time || now.toTimeString().slice(0, 5)).trim(),
        icon: safeIconName(tx.icon || getCategoryIcon(tx.category, tx.type))
      };

      // Local-first write
      const state = clone(loadState());
      state.transactions.unshift(cleanTx);
      const uniqueWallets = new Set(state.transactions.map((t) => t.wallet).filter(Boolean));
      state.user.walletsConnected = uniqueWallets.size;

      enqueueSyncOp({
        entity: "transaction",
        action: "create",
        recordId: id,
        payload: cleanTx
      });
      broadcastStateUpdate(state);

      const syncResult = await flushSyncQueue(false);
      return {
        id,
        queuedOffline: syncResult.pending > 0,
        state: loadState()
      };
    },

    async updateTransaction(id, patch) {
      const state = clone(loadState());
      const tx = state.transactions.find((t) => t.id === id);
      if (!tx) throw new Error("Transaksi tidak ditemukan.");

      Object.assign(tx, patch);
      enqueueSyncOp({
        entity: "transaction",
        action: "update",
        recordId: id,
        payload: patch
      });
      broadcastStateUpdate(state);

      const syncResult = await flushSyncQueue(false);
      return { queuedOffline: syncResult.pending > 0, state: loadState() };
    },

    async deleteTransaction(id) {
      const state = clone(loadState());
      state.transactions = state.transactions.filter((t) => t.id !== id);
      const uniqueWallets = new Set(state.transactions.map((t) => t.wallet).filter(Boolean));
      state.user.walletsConnected = uniqueWallets.size;

      enqueueSyncOp({
        entity: "transaction",
        action: "delete",
        recordId: id,
        payload: {}
      });
      broadcastStateUpdate(state);

      const syncResult = await flushSyncQueue(false);
      return { queuedOffline: syncResult.pending > 0, state: loadState() };
    },

    async addBudget(budget) {
      const id = `b-${generateUUID()}`;
      const cleanBudget = {
        id,
        category: String(budget.category || budget.title || "").trim(),
        title: String(budget.title || budget.category || "").trim(),
        subtitle: String(budget.subtitle || budget.ruleGroup || "50% Kebutuhan Pokok").trim(),
        limit: Math.round(Number(budget.limit) || 0),
        baseSpent: Math.max(0, Math.round(Number(budget.baseSpent) || 0)),
        icon: safeIconName(budget.icon, "pie_chart"),
        ruleGroup: String(budget.ruleGroup || "50% Kebutuhan Pokok").trim(),
        isSavingsGoal: Boolean(budget.isSavingsGoal),
        locked: false
      };

      const state = clone(loadState());
      state.budgets.push(cleanBudget);

      enqueueSyncOp({
        entity: "budget",
        action: "create",
        recordId: id,
        payload: cleanBudget
      });
      broadcastStateUpdate(state);

      const syncResult = await flushSyncQueue(false);
      return { id, queuedOffline: syncResult.pending > 0, state: loadState() };
    },

    async updateBudget(id, patch) {
      const state = clone(loadState());
      const b = state.budgets.find((item) => item.id === id);
      if (!b) throw new Error("Pos anggaran tidak ditemukan.");

      Object.assign(b, patch);
      enqueueSyncOp({
        entity: "budget",
        action: "update",
        recordId: id,
        payload: patch
      });
      broadcastStateUpdate(state);

      const syncResult = await flushSyncQueue(false);
      return { queuedOffline: syncResult.pending > 0, state: loadState() };
    },

    async deleteBudget(id) {
      const state = clone(loadState());
      state.budgets = state.budgets.filter((item) => item.id !== id);

      enqueueSyncOp({
        entity: "budget",
        action: "delete",
        recordId: id,
        payload: {}
      });
      broadcastStateUpdate(state);

      const syncResult = await flushSyncQueue(false);
      return { queuedOffline: syncResult.pending > 0, state: loadState() };
    },

    async updateProfile(profile) {
      const state = clone(loadState());
      state.user.name = profile.name;
      state.user.shortName = profile.name.split(/\s+/)[0] || profile.name;
      state.user.role = profile.role || "Personal";
      state.user.monthlyIncomeTarget = Number(profile.monthlyIncomeTarget) || 0;

      enqueueSyncOp({
        entity: "profile",
        action: "update",
        recordId: "profile",
        payload: profile
      });
      broadcastStateUpdate(state);

      const syncResult = await flushSyncQueue(false);
      return { queuedOffline: syncResult.pending > 0, state: loadState() };
    },

    async updateAvatar(avatarDataUrl) {
      const res = await apiRequest("/api/profile/avatar", {
        method: "PUT",
        body: JSON.stringify({ avatarDataUrl: avatarDataUrl || "" })
      });
      if (res && res.state) {
        broadcastStateUpdate(res.state);
      }
      return res;
    },

    async getAppRelease() {
      return apiRequest("/api/app-release", { method: "GET" });
    },

    social: {
      async getMe() {
        return apiRequest("/api/social/me", { method: "GET" });
      },
      async updateMe(payload) {
        const res = await apiRequest("/api/social/me", {
          method: "PUT",
          body: JSON.stringify(payload || {})
        });
        if (res && res.state) broadcastStateUpdate(res.state);
        return res;
      },
      async search(query, limit = 20) {
        const q = encodeURIComponent(String(query || "").trim());
        return apiRequest(`/api/social/search?q=${q}&limit=${limit}`, { method: "GET" });
      },
      async getProfile(identifier) {
        return apiRequest(`/api/social/profiles/${encodeURIComponent(identifier)}`, { method: "GET" });
      },
      async getRequests() {
        return apiRequest("/api/follow/requests", { method: "GET" });
      },
      async sendFollowRequest(targetUuid) {
        return apiRequest("/api/follow/request", {
          method: "POST",
          body: JSON.stringify({ targetUuid })
        });
      },
      async acceptRequest(followerUuid) {
        const res = await apiRequest(`/api/follow/requests/${encodeURIComponent(followerUuid)}/accept`, {
          method: "POST"
        });
        if (res && res.state) broadcastStateUpdate(res.state);
        return res;
      },
      async rejectRequest(followerUuid) {
        const res = await apiRequest(`/api/follow/requests/${encodeURIComponent(followerUuid)}/reject`, {
          method: "POST"
        });
        if (res && res.state) broadcastStateUpdate(res.state);
        return res;
      },
      async cancelRequest(targetUuid) {
        return apiRequest(`/api/follow/request/${encodeURIComponent(targetUuid)}`, {
          method: "DELETE"
        });
      },
      async unfollow(targetUuid) {
        return apiRequest(`/api/follow/following/${encodeURIComponent(targetUuid)}`, {
          method: "DELETE"
        });
      },
      async removeFollower(followerUuid) {
        return apiRequest(`/api/follow/followers/${encodeURIComponent(followerUuid)}`, {
          method: "DELETE"
        });
      },
      async getFollowers(identifier, limit = 50) {
        return apiRequest(`/api/follow/${encodeURIComponent(identifier)}/followers?limit=${limit}`, {
          method: "GET"
        });
      },
      async getFollowing(identifier, limit = 50) {
        return apiRequest(`/api/follow/${encodeURIComponent(identifier)}/following?limit=${limit}`, {
          method: "GET"
        });
      },
      async getPrivacy() {
        return apiRequest("/api/privacy", { method: "GET" });
      },
      async updatePrivacy(payload) {
        const res = await apiRequest("/api/privacy", {
          method: "PUT",
          body: JSON.stringify(payload || {})
        });
        if (res && res.state) broadcastStateUpdate(res.state);
        return res;
      },
      async getBlocks() {
        return apiRequest("/api/blocks", { method: "GET" });
      },
      async block(targetUuid, reason = "") {
        const res = await apiRequest("/api/blocks", {
          method: "POST",
          body: JSON.stringify({ targetUuid, reason })
        });
        if (res && res.state) broadcastStateUpdate(res.state);
        return res;
      },
      async unblock(targetUuid) {
        return apiRequest(`/api/blocks/${encodeURIComponent(targetUuid)}`, {
          method: "DELETE"
        });
      }
    },

    chat: {
      async getConfig() {
        return apiRequest("/api/chat/config", { method: "GET" });
      },
      async mintToken() {
        return apiRequest("/api/chat/token", { method: "POST" });
      },
      async registerDevice(payload) {
        return apiRequest("/api/chat/devices/register", {
          method: "POST",
          body: JSON.stringify(payload || {})
        });
      },
      async replenishPreKeys(deviceUuid, oneTimePreKeys) {
        return apiRequest(`/api/chat/devices/${encodeURIComponent(deviceUuid)}/prekeys`, {
          method: "POST",
          body: JSON.stringify({ oneTimePreKeys: oneTimePreKeys || [] })
        });
      },
      async listDevices() {
        return apiRequest("/api/chat/devices", { method: "GET" });
      },
      async revokeDevice(deviceUuid) {
        return apiRequest(`/api/chat/devices/${encodeURIComponent(deviceUuid)}`, {
          method: "DELETE"
        });
      },
      async getKeyBundles(targetIdentifier, claimOpk = false) {
        const q = claimOpk ? "?claimOpk=1" : "";
        return apiRequest(`/api/chat/keys/${encodeURIComponent(targetIdentifier)}${q}`, {
          method: "GET"
        });
      },
      async getKeyBackup() {
        return apiRequest("/api/chat/keys/backup/me", { method: "GET" });
      },
      async putKeyBackup(payload) {
        return apiRequest("/api/chat/keys/backup/me", {
          method: "PUT",
          body: JSON.stringify(payload || {})
        });
      },
      async deleteKeyBackup() {
        return apiRequest("/api/chat/keys/backup/me", { method: "DELETE" });
      },
      async listConversations() {
        return apiRequest("/api/chat/conversations", { method: "GET" });
      },
      async getConversation(convUuid) {
        return apiRequest(`/api/chat/conversations/${encodeURIComponent(convUuid)}`, {
          method: "GET"
        });
      },
      async openConversation(targetIdentifier, options = {}) {
        return apiRequest("/api/chat/conversations", {
          method: "POST",
          body: JSON.stringify({
            targetUuid: targetIdentifier,
            ...(options || {})
          })
        });
      },
      async notifyMessage(convUuid, payload = {}) {
        return apiRequest(`/api/chat/conversations/${encodeURIComponent(convUuid)}/notify-message`, {
          method: "POST",
          body: JSON.stringify(payload || {})
        });
      },
      async markRead(convUuid) {
        return apiRequest(`/api/chat/conversations/${encodeURIComponent(convUuid)}/read`, {
          method: "POST"
        });
      },
      async setMute(convUuid, muted) {
        return apiRequest(`/api/chat/conversations/${encodeURIComponent(convUuid)}/mute`, {
          method: "PUT",
          body: JSON.stringify({ muted: Boolean(muted) })
        });
      },
      async deleteConversation(convUuid) {
        return apiRequest(`/api/chat/conversations/${encodeURIComponent(convUuid)}`, {
          method: "DELETE"
        });
      },
      async listRequests() {
        return apiRequest("/api/chat-requests", { method: "GET" });
      },
      async acceptRequest(convUuid) {
        return apiRequest(`/api/chat-requests/${encodeURIComponent(convUuid)}/accept`, {
          method: "POST"
        });
      },
      async rejectRequest(convUuid) {
        return apiRequest(`/api/chat-requests/${encodeURIComponent(convUuid)}/reject`, {
          method: "POST"
        });
      }
    },

    reports: {
      async submit(payload) {
        return apiRequest("/api/reports", {
          method: "POST",
          body: JSON.stringify(payload || {})
        });
      },
      async listMine() {
        return apiRequest("/api/reports/mine", { method: "GET" });
      },
      async listMyRestrictions() {
        return apiRequest("/api/reports/my-restrictions", { method: "GET" });
      },
      async appealRestriction(restrictionUuid, appealNote) {
        return apiRequest(
          `/api/reports/my-restrictions/${encodeURIComponent(restrictionUuid)}/appeal`,
          {
            method: "POST",
            body: JSON.stringify({ appealNote })
          }
        );
      }
    },

    media: {
      async createUploadIntent(payload) {
        return apiRequest("/api/media/upload-intent", {
          method: "POST",
          body: JSON.stringify(payload || {})
        });
      },
      async confirmUpload(mediaUuid, payload) {
        return apiRequest(`/api/media/${encodeURIComponent(mediaUuid)}/confirm`, {
          method: "POST",
          body: JSON.stringify(payload || {})
        });
      },
      async getAttachment(mediaUuid) {
        return apiRequest(`/api/media/${encodeURIComponent(mediaUuid)}`, {
          method: "GET"
        });
      },
      async batchStatus(conversationUuid, mediaUuids = []) {
        return apiRequest("/api/media/batch-status", {
          method: "POST",
          body: JSON.stringify({ conversationUuid, mediaUuids })
        });
      },
      async deleteAttachment(mediaUuid) {
        return apiRequest(`/api/media/${encodeURIComponent(mediaUuid)}`, {
          method: "DELETE"
        });
      }
    },

    stories: {
      async getFeed() {
        return apiRequest("/api/stories/feed", { method: "GET" });
      },
      async getUserStories(identifier) {
        return apiRequest(`/api/stories/user/${encodeURIComponent(identifier)}`, {
          method: "GET"
        });
      },
      async createMediaUploadIntent(payload) {
        return apiRequest("/api/stories/media/upload-intent", {
          method: "POST",
          body: JSON.stringify(payload || {})
        });
      },
      async create(payload) {
        return apiRequest("/api/stories", {
          method: "POST",
          body: JSON.stringify(payload || {})
        });
      },
      async markViewed(storyUuid) {
        return apiRequest(`/api/stories/${encodeURIComponent(storyUuid)}/view`, {
          method: "POST"
        });
      },
      async getViewers(storyUuid) {
        return apiRequest(`/api/stories/${encodeURIComponent(storyUuid)}/viewers`, {
          method: "GET"
        });
      },
      async remove(storyUuid) {
        return apiRequest(`/api/stories/${encodeURIComponent(storyUuid)}`, {
          method: "DELETE"
        });
      }
    },

    async changePassword(payload) {
      return apiRequest("/api/profile/password", {
        method: "PUT",
        body: JSON.stringify(payload)
      });
    },

    async clearData(includeBudgets = false) {
      // Clear local outbox for cleared entities first
      const remainingQueue = loadOutbox().filter((op) => {
        if (op.entity === "transaction") return false;
        if (includeBudgets && op.entity === "budget") return false;
        return true;
      });
      saveOutbox(remainingQueue);

      const res = await apiRequest("/api/state/clear", {
        method: "POST",
        body: JSON.stringify({ includeBudgets })
      });
      if (res.state) broadcastStateUpdate(res.state);
      return res;
    },

    async markNotificationsRead(notificationIds = []) {
      const state = clone(loadState());
      const ids = Array.isArray(notificationIds) && notificationIds.length
        ? notificationIds.map(Number).filter(Boolean)
        : (state.notifications || []).map((n) => Number(n.id)).filter(Boolean);
      if (!ids.length) return state;

      state.notifications = (state.notifications || []).filter((n) => !ids.includes(Number(n.id)));
      broadcastStateUpdate(state);

      if (isBrowserOnline()) {
        try {
          await apiRequest("/api/state/notifications/read", {
            method: "POST",
            body: JSON.stringify({ notificationIds: ids })
          });
        } catch (_) {}
      }
      return state;
    }
  };

  function getSyncStatusMeta() {
    const pending = getPendingQueueCount();
    const online = isBrowserOnline();
    if (!online) {
      return {
        dotCls: "bg-[#f59e0b]",
        textCls: "text-[#b45309]",
        label: "Mode Offline"
      };
    }
    if (isFlushingQueue || pending > 0) {
      return {
        dotCls: "bg-[#3b82f6] animate-pulse",
        textCls: "text-[#2563eb]",
        label: "Menyimpan..."
      };
    }
    return {
      dotCls: "bg-secondary",
      textCls: "text-secondary",
      label: "Aktif"
    };
  }

  function updateSyncIndicators() {
    const meta = getSyncStatusMeta();
    document.querySelectorAll("[data-sync-dot]").forEach((el) => {
      el.className = `w-1.5 h-1.5 rounded-full inline-block ${meta.dotCls}`;
    });
    document.querySelectorAll("[data-sync-label]").forEach((el) => {
      el.className = `font-label-sm text-label-sm font-medium ${meta.textCls}`;
      el.textContent = meta.label;
    });
    global.dispatchEvent(
      new CustomEvent("duitku:sync-status", {
        detail: {
          online: isBrowserOnline(),
          pendingCount: getPendingQueueCount(),
          flushing: isFlushingQueue,
          label: meta.label
        }
      })
    );
  }

  // Automatic Network Recovery Listeners (Browser + Cordova)
  global.addEventListener("online", () => {
    updateSyncIndicators();
    if (getPendingQueueCount() > 0) {
      showToast("Koneksi kembali terhubung! Mengunggah antrean data lokal...", "info");
      flushSyncQueue(true);
    } else if (isAuthenticated() && !isAuthPage()) {
      api.syncState().catch(() => {});
    }
  });

  global.addEventListener("offline", () => {
    updateSyncIndicators();
    showToast("Mode Offline aktif. Catatan baru disimpan lokal & otomatis diunggah saat online.", "warning", 4200);
  });

  /* =========================================================
   * TOP-RIGHT TOAST NOTIFICATION SYSTEM
   * ========================================================= */
  function resolveToastMeta(variantOrIcon) {
    const raw = String(variantOrIcon || "success").toLowerCase();
    if (raw === "error" || raw === "danger" || raw === "cloud_off" || raw === "cancel") {
      return { variant: "error", title: "Gagal", icon: "error" };
    }
    if (raw === "warning" || raw === "warn" || raw === "delete") {
      return { variant: "warning", title: "Peringatan", icon: raw === "delete" ? "delete" : "warning" };
    }
    if (
      raw === "info" ||
      raw === "calendar_month" ||
      raw === "notifications_paused" ||
      raw === "download_done" ||
      raw === "photo_library"
    ) {
      return { variant: "info", title: "Informasi", icon: raw === "info" ? "info" : raw };
    }
    return {
      variant: "success",
      title: "Berhasil",
      icon: raw === "success" ? "check_circle" : /^[a-z0-9_]+$/.test(raw) ? raw : "check_circle"
    };
  }

  function showToast(message, variantOrIcon = "success", durationMs = 3400) {
    let stack = document.getElementById("duitku-toast-stack");
    if (!stack) {
      stack = document.createElement("div");
      stack.id = "duitku-toast-stack";
      stack.setAttribute("aria-live", "polite");
      document.body.appendChild(stack);
    }

    while (stack.children.length >= 4) {
      stack.firstElementChild.remove();
    }

    const meta = resolveToastMeta(variantOrIcon);
    const item = document.createElement("div");
    item.className = `duitku-toast-item duitku-toast-${meta.variant}`;

    item.innerHTML = `
      <span class="material-symbols-outlined text-[21px] shrink-0 mt-0.5 toast-icon icon-filled">${escapeHtml(meta.icon)}</span>
      <div class="flex-1 min-w-0">
        <p class="font-label-md text-label-md font-bold leading-tight">${escapeHtml(meta.title)}</p>
        <p class="font-body-sm text-body-sm mt-0.5 leading-snug break-words opacity-95">${escapeHtml(message)}</p>
      </div>
      <button type="button" aria-label="Tutup notifikasi" class="toast-close-btn shrink-0 w-6 h-6 rounded-md flex items-center justify-center opacity-60 hover:opacity-100 transition-opacity">
        <span class="material-symbols-outlined text-[16px]">close</span>
      </button>
      <div class="toast-progress" style="animation-duration: ${durationMs}ms;"></div>
    `;

    const dismiss = () => {
      if (item._dismissed) return;
      item._dismissed = true;
      item.classList.add("toast-leaving");
      setTimeout(() => item.remove(), 240);
    };

    item.querySelector(".toast-close-btn").addEventListener("click", dismiss);
    stack.appendChild(item);
    setTimeout(dismiss, durationMs);
  }

  /* =========================================================
   * INLINE FIELD ERROR VALIDATION SYSTEM
   * ========================================================= */
  const form = {
    isValidEmail(val) {
      return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(val || "").trim());
    },

    findHighlightContainer(el) {
      if (!el) return null;
      return el.closest("[data-field-box]") || el;
    },

    setFieldError(inputOrId, errorMessage) {
      const el = typeof inputOrId === "string" ? document.getElementById(inputOrId) : inputOrId;
      if (!el) return;

      const box = this.findHighlightContainer(el);
      if (box) {
        box.classList.remove("input-invalid");
        void box.offsetWidth;
        box.classList.add("input-invalid");
      }
      el.setAttribute("aria-invalid", "true");

      const parentGroup = el.closest("[data-field-group]") || (box ? box.parentElement : el.parentElement);
      if (!parentGroup) return;

      let errEl = parentGroup.querySelector(".field-error-text");
      if (!errEl) {
        errEl = document.createElement("p");
        errEl.className = "field-error-text";
        parentGroup.appendChild(errEl);
      }
      errEl.innerHTML = `<span class="material-symbols-outlined text-[14px] shrink-0">error</span><span>${escapeHtml(errorMessage)}</span>`;
    },

    clearFieldError(inputOrId) {
      const el = typeof inputOrId === "string" ? document.getElementById(inputOrId) : inputOrId;
      if (!el) return;

      const box = this.findHighlightContainer(el);
      if (box) box.classList.remove("input-invalid");
      el.removeAttribute("aria-invalid");

      const parentGroup = el.closest("[data-field-group]") || (box ? box.parentElement : el.parentElement);
      if (parentGroup) {
        const errEl = parentGroup.querySelector(".field-error-text");
        if (errEl) errEl.remove();
      }
    },

    clearAllErrors(formEl) {
      const root = typeof formEl === "string" ? document.getElementById(formEl) : formEl;
      if (!root) return;
      root.querySelectorAll(".input-invalid").forEach((el) => el.classList.remove("input-invalid"));
      root.querySelectorAll("[aria-invalid]").forEach((el) => el.removeAttribute("aria-invalid"));
      root.querySelectorAll(".field-error-text").forEach((el) => el.remove());
    },

    applyApiErrors(fieldMap, serverFields) {
      if (!serverFields || typeof serverFields !== "object") return false;
      let applied = false;
      Object.entries(serverFields).forEach(([key, msg]) => {
        const targetId = fieldMap[key] || key;
        const el = document.getElementById(targetId);
        if (el) {
          this.setFieldError(el, msg);
          if (!applied && typeof el.focus === "function") el.focus();
          applied = true;
        }
      });
      return applied;
    },

    bindAutoClear(rootEl = document) {
      const container = typeof rootEl === "string" ? document.getElementById(rootEl) : rootEl;
      if (!container) return;
      container.querySelectorAll("input, select, textarea").forEach((input) => {
        if (input._autoClearBound) return;
        input._autoClearBound = true;
        input.addEventListener("input", () => this.clearFieldError(input));
        input.addEventListener("change", () => this.clearFieldError(input));
      });
    },

    setButtonLoading(btnOrId, isLoading, loadingText = "Memproses...") {
      const btn = typeof btnOrId === "string" ? document.getElementById(btnOrId) : btnOrId;
      if (!btn) return;
      if (isLoading) {
        if (!btn.dataset.originalHtml) btn.dataset.originalHtml = btn.innerHTML;
        btn.disabled = true;
        btn.classList.add("opacity-80", "cursor-not-allowed");
        btn.innerHTML = `<span class="btn-spinner"></span><span>${escapeHtml(loadingText)}</span>`;
      } else {
        btn.disabled = false;
        btn.classList.remove("opacity-80", "cursor-not-allowed");
        if (btn.dataset.originalHtml) {
          btn.innerHTML = btn.dataset.originalHtml;
        }
      }
    }
  };

  /* =========================================================
   * FORMATTING, CSV SANITIZER & ANALYTICS HELPERS
   * ========================================================= */
  function localDateISO(d = new Date()) {
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function formatRupiah(amount, withPrefix = true) {
    const num = Number(amount) || 0;
    const sign = num < 0 ? "-" : "";
    const formatted = new Intl.NumberFormat("id-ID").format(Math.abs(num));
    return withPrefix ? `${sign}Rp ${formatted}` : `${sign}${formatted}`;
  }

  function formatRupiahCompact(amount, withPrefix = true) {
    const formatted = new Intl.NumberFormat("id-ID").format(Math.abs(Number(amount) || 0));
    return withPrefix ? `Rp${formatted}` : formatted;
  }

  function formatDateID(dateStr) {
    if (!dateStr) return "-";
    const parts = String(dateStr).slice(0, 10).split("-");
    if (parts.length !== 3) return dateStr;
    const months = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
    const mIdx = parseInt(parts[1], 10) - 1;
    const day = parseInt(parts[2], 10);
    return `${day} ${months[mIdx] || parts[1]} ${parts[0]}`;
  }

  function getTimeGreeting() {
    const hr = new Date().getHours();
    if (hr >= 4 && hr < 11) return "Selamat pagi";
    if (hr >= 11 && hr < 15) return "Selamat siang";
    if (hr >= 15 && hr < 18) return "Selamat sore";
    return "Selamat malam";
  }

  function getCurrentMonthYearID(d = new Date()) {
    return d.toLocaleDateString("id-ID", { month: "long", year: "numeric" });
  }

  function getGroupLabel(dateStr) {
    const clean = String(dateStr || "").slice(0, 10);
    const now = new Date();
    const todayStr = localDateISO(now);
    const yest = new Date(now);
    yest.setDate(yest.getDate() - 1);
    const yestStr = localDateISO(yest);

    if (clean === todayStr) return `Hari Ini • ${formatDateID(clean)}`;
    if (clean === yestStr) return `Kemarin • ${formatDateID(clean)}`;
    return `Riwayat • ${formatDateID(clean)}`;
  }

  function sanitizeCsvCell(val) {
    let str = String(val ?? "");
    if (/^[=+\-@\t\r]/.test(str)) {
      str = `'${str}`;
    }
    return `"${str.replace(/"/g, '""')}"`;
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("Gagal membaca data file ekspor."));
      reader.readAsDataURL(blob);
    });
  }

  /**
   * Universal cross-platform file saver:
   * - Cordova Android APK: Writes directly to phone `Download/DuitKu/<fileName>` via `MediaStore.Downloads`
   *   (`window.DuitKuNativeShare.saveFile`), bypassing Android WebView's broken `<a href="blob:..." download>`.
   * - Web Browser (Mobile Chrome / Safari / Desktop): Uses `<a download>` with a safe 20s delayed `revokeObjectURL`.
   */
  async function saveBlobToDevice(blob, fileName, mimeType = "application/octet-stream") {
    if (global.DuitKuConfig?.isCordova?.() && !global.DuitKuNativeShare) {
      await waitForCordovaReady(1500);
    }

    if (
      global.DuitKuNativeShare &&
      typeof global.DuitKuNativeShare.saveFile === "function"
    ) {
      const base64Data = await blobToDataUrl(blob);
      const nativeRes = await global.DuitKuNativeShare.saveFile({
        base64Data,
        fileName,
        mimeType
      });
      return {
        method: nativeRes?.viaChooser ? "cordova_chooser" : "cordova_downloads",
        fileName: nativeRes?.fileName || fileName,
        displayPath: nativeRes?.displayPath || `Download/DuitKu/${fileName}`
      };
    }

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch (_) {}
    }, 20000);

    return {
      method: "browser_download",
      fileName,
      displayPath: fileName
    };
  }

  async function downloadTransactionsCsv(transactions, filenamePrefix = "DuitKu_Laporan") {
    const rows = ["Tanggal,Jam,Kategori,Tipe,Keterangan,Dompet,Nominal"];
    (transactions || []).forEach((d) => {
      rows.push(
        [
          sanitizeCsvCell(d.date),
          sanitizeCsvCell(d.time || ""),
          sanitizeCsvCell(d.category),
          sanitizeCsvCell(d.type === "income" ? "Pemasukan" : "Pengeluaran"),
          sanitizeCsvCell(d.title || ""),
          sanitizeCsvCell(d.wallet || ""),
          Number(d.amount) || 0
        ].join(",")
      );
    });
    // Prepend UTF-8 BOM (\uFEFF) + CRLF so Excel / WPS Office / Google Sheets parse columns cleanly
    const csvContent = `\uFEFF${rows.join("\r\n")}`;
    const fileName = `${filenamePrefix}_${localDateISO()}.csv`;
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    return saveBlobToDevice(blob, fileName, "text/csv");
  }

  function computeSummary(state) {
    const txs = Array.isArray(state.transactions) ? state.transactions : [];
    const budgets = Array.isArray(state.budgets) ? state.budgets : [];

    let totalIncome = 0;
    let totalExpense = 0;
    txs.forEach((tx) => {
      if (tx.type === "income") totalIncome += Number(tx.amount) || 0;
      else totalExpense += Number(tx.amount) || 0;
    });

    const totalBalance = totalIncome - totalExpense;
    const expenseBudgets = budgets.filter((b) => !b.isSavingsGoal);
    const totalBudgetLimit = expenseBudgets.reduce((sum, b) => sum + Number(b.limit || 0), 0);

    const budgetsWithStats = budgets.map((b) => {
      const txList = txs.filter((tx) => {
        if (b.isSavingsGoal) {
          return tx.category && tx.category.toLowerCase() === (b.category || "").toLowerCase();
        }
        return tx.type === "expense" && (tx.category || "").toLowerCase() === (b.category || "").toLowerCase();
      });
      const txSpent = txList.reduce((sum, tx) => sum + (Number(tx.amount) || 0), 0);
      const spent = txSpent + (Number(b.baseSpent) || 0);
      const limitNum = Number(b.limit) || 0;
      const pct = limitNum > 0 ? Math.round((spent / limitNum) * 100) : 0;
      const remaining = limitNum - spent;
      return {
        ...b,
        spent,
        pct,
        remaining,
        txCount: txList.length
      };
    });

    const totalBudgetSpent = budgetsWithStats
      .filter((b) => !b.isSavingsGoal)
      .reduce((sum, b) => sum + b.spent, 0);

    const budgetUsagePct = totalBudgetLimit > 0 ? Math.round((totalBudgetSpent / totalBudgetLimit) * 100) : 0;

    return {
      totalIncome,
      totalExpense,
      totalBalance,
      totalBudgetLimit,
      totalBudgetSpent,
      budgetRemaining: Math.max(0, totalBudgetLimit - totalBudgetSpent),
      budgetUsagePct,
      budgetsWithStats
    };
  }

  function computeCashflowSeries(transactions, mode = "month") {
    const txs = Array.isArray(transactions) ? transactions : [];
    const now = new Date();
    const shortMonths = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

    if (mode === "week") {
      const dayNames = ["Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min"];
      const currentDay = now.getDay();
      const diffToMonday = currentDay === 0 ? -6 : 1 - currentDay;
      const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diffToMonday);

      const dateKeys = [];
      for (let i = 0; i < 7; i++) {
        const d = new Date(monday);
        d.setDate(monday.getDate() + i);
        dateKeys.push(localDateISO(d));
      }

      const income = [0, 0, 0, 0, 0, 0, 0];
      const expense = [0, 0, 0, 0, 0, 0, 0];
      txs.forEach((tx) => {
        const idx = dateKeys.indexOf(String(tx.date || "").slice(0, 10));
        if (idx >= 0) {
          if (tx.type === "income") income[idx] += Number(tx.amount) || 0;
          else expense[idx] += Number(tx.amount) || 0;
        }
      });

      return { labels: dayNames, income, expense };
    }

    if (mode === "last_3_months" || mode === "year") {
      const count = mode === "last_3_months" ? 3 : 6;
      const labels = [];
      const monthKeys = [];
      for (let i = count - 1; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
        monthKeys.push(ym);
        labels.push(mode === "last_3_months" ? `${shortMonths[d.getMonth()]} ${d.getFullYear()}` : shortMonths[d.getMonth()]);
      }

      const income = new Array(count).fill(0);
      const expense = new Array(count).fill(0);
      txs.forEach((tx) => {
        const ym = String(tx.date || "").slice(0, 7);
        const idx = monthKeys.indexOf(ym);
        if (idx >= 0) {
          if (tx.type === "income") income[idx] += Number(tx.amount) || 0;
          else expense[idx] += Number(tx.amount) || 0;
        }
      });

      return { labels, income, expense };
    }

    let targetYM = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const hasCurrentMonth = txs.some((t) => String(t.date || "").startsWith(targetYM));
    if (!hasCurrentMonth && txs.length > 0) {
      targetYM = String(txs[0].date || "").slice(0, 7) || targetYM;
    }

    const labels = ["Mgg 1", "Mgg 2", "Mgg 3", "Mgg 4"];
    const income = [0, 0, 0, 0];
    const expense = [0, 0, 0, 0];

    txs.forEach((tx) => {
      const dStr = String(tx.date || "").slice(0, 10);
      if (!dStr.startsWith(targetYM)) return;
      const day = parseInt(dStr.slice(8, 10), 10) || 1;
      const bucket = day <= 7 ? 0 : day <= 14 ? 1 : day <= 21 ? 2 : 3;
      if (tx.type === "income") income[bucket] += Number(tx.amount) || 0;
      else expense[bucket] += Number(tx.amount) || 0;
    });

    return { labels, income, expense, targetYM };
  }

  function getCategoryIcon(category, type) {
    const map = {
      "Makanan": "restaurant",
      "Makanan & Minuman": "restaurant",
      "Transport": "directions_car",
      "Transportasi": "directions_car",
      "Tagihan & Utilitas": "bolt",
      "Tagihan": "bolt",
      "Belanja": "shopping_bag",
      "Hiburan": "local_cafe",
      "Kesehatan": "medical_services",
      "Pendidikan": "menu_book",
      "Tabungan": "savings",
      "Gaji": "payments",
      "Bisnis / Usaha": "storefront",
      "Freelance": "work",
      "Investasi": "trending_up",
      "Bonus / Hadiah": "redeem",
      "Hadiah": "redeem"
    };
    return map[category] || (type === "income" ? "account_balance_wallet" : "receipt_long");
  }

  function safeIconName(icon, fallback = "receipt_long") {
    const clean = String(icon || "").trim();
    return /^[a-z0-9_]{1,40}$/.test(clean) ? clean : fallback;
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function renderVerifiedBadge(verifiedRole) {
    const role = String(verifiedRole || "").trim().toUpperCase();
    if (role === "SUPER_ADMIN" || role === "ADMIN") {
      return `<span class="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-primary-container text-secondary-container font-label-sm text-[10px] font-bold shrink-0" title="Identitas Resmi Terverifikasi"><span class="material-symbols-outlined text-[13px] icon-filled">verified</span><span>Resmi</span></span>`;
    }
    if (role === "MODERATOR") {
      return `<span class="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-secondary-container text-primary font-label-sm text-[10px] font-bold shrink-0" title="Moderator Terverifikasi"><span class="material-symbols-outlined text-[13px] icon-filled">verified_user</span><span>Moderator</span></span>`;
    }
    return "";
  }

  /* =========================================================
   * SHARED APP SHELL (SIDEBAR, HEADER, BOTTOM NAV)
   * ========================================================= */
  function renderAppShell(options, skipSync = false) {
    lastRenderOptions = options || {};
    const activePage = lastRenderOptions.activePage || "dashboard";
    const pageTitle = lastRenderOptions.pageTitle || "Beranda";
    const state = loadState();
    const summary = computeSummary(state);
    const syncMeta = getSyncStatusMeta();

    const shortName = escapeHtml(state.user.shortName || (state.user.name || "Pengguna").split(" ")[0]);
    const fullName = escapeHtml(state.user.name || "Pengguna");
    const role = escapeHtml(state.user.role || "Personal");

    const unreadNotifs = Array.isArray(state.notifications) ? state.notifications : [];
    const warnBudget = summary.budgetsWithStats
      .filter((b) => !b.isSavingsGoal && b.pct >= 80)
      .sort((a, b) => b.pct - a.pct)[0];

    const hasAlert = Boolean(warnBudget) || unreadNotifs.length > 0;
    const notifBadgeHtml = unreadNotifs.length > 0
      ? `<span class="font-label-sm text-label-sm px-2 py-0.5 rounded-full bg-primary-container text-on-primary font-semibold">${unreadNotifs.length} Baru</span>`
      : warnBudget
      ? '<span class="font-label-sm text-label-sm px-2 py-0.5 rounded-full bg-error-container text-on-error-container font-semibold">Perhatian</span>'
      : '<span class="font-label-sm text-label-sm px-2 py-0.5 rounded-full bg-secondary-container text-on-secondary-container font-semibold">Aman</span>';

    const inboxNotifsHtml = unreadNotifs.length > 0
      ? `<div class="flex flex-col gap-1.5 mb-2.5">
           ${unreadNotifs
             .slice(0, 4)
             .map((n) => {
               const v = String(n.variant || "info").toLowerCase();
               const pillCls =
                 v === "error"
                   ? "bg-error-container/60 text-on-error-container"
                   : v === "warning"
                   ? "bg-[#fef3c7] text-[#92400e]"
                   : v === "success"
                   ? "bg-secondary-container/70 text-primary"
                   : "bg-[#dbeafe]/70 text-[#1e3a8a]";
               return `<div class="p-2.5 rounded-lg ${pillCls} text-body-sm">
                 <p class="font-semibold leading-snug">${escapeHtml(n.title)}</p>
                 <p class="mt-0.5 text-[12px] opacity-90 leading-snug">${escapeHtml(n.message)}</p>
               </div>`;
             })
             .join("")}
           <button id="mark-notifs-read-btn" type="button" class="w-full py-1.5 rounded-lg bg-surface-container hover:bg-surface-container-high text-primary font-label-sm text-label-sm font-semibold transition-colors">
             Tandai Sudah Dibaca
           </button>
         </div>`
      : "";

    const notifBodyHtml = warnBudget
      ? `<p class="font-semibold text-primary">Pos ${escapeHtml(warnBudget.title)} (${warnBudget.pct}%)</p>
         <p class="mt-0.5">Sisa anggaran ${formatRupiah(Math.max(0, warnBudget.remaining))} dari kuota ${formatRupiah(warnBudget.limit)}.</p>`
      : summary.totalBudgetLimit === 0
      ? `<p class="font-semibold text-primary">Belum Ada Batas Anggaran</p>
         <p class="mt-0.5">Atur batas anggaran per kategori agar pengeluaran bulanan lebih terukur.</p>`
      : `<p class="font-semibold text-primary">Anggaran Terkendali</p>
         <p class="mt-0.5">Pemakaian total ${summary.budgetUsagePct}% dengan sisa kuota ${formatRupiah(summary.budgetRemaining)}.</p>`;

    const pendingFollowCount = Math.max(0, Number(state.socialSummary?.pendingFollowRequests) || 0);
    const unreadChatCount = Math.max(0, Number(state.socialSummary?.unreadChatCount) || 0);
    const pendingChatReqCount = Math.max(0, Number(state.socialSummary?.pendingChatRequests) || 0);
    const totalChatBadge = unreadChatCount + pendingChatReqCount;
    const totalSocialHeaderBadge = pendingFollowCount + totalChatBadge;

    const desktopNavItems = [
      { id: "dashboard", label: "Beranda", href: "index.html", icon: "grid_view" },
      { id: "transaksi", label: "Transaksi", href: "transaksi.html", icon: "receipt_long" },
      { id: "statistik", label: "Statistik & Analisis", href: "statistik.html", icon: "monitoring" },
      { id: "anggaran", label: "Anggaran", href: "anggaran.html", icon: "pie_chart" },
      { id: "sosial", label: "Sosial & Teman", href: "sosial.html", icon: "group", badge: pendingFollowCount },
      { id: "chat", label: "Chat Privat (E2EE)", href: "chat.html", icon: "forum", badge: totalChatBadge },
      { id: "pengaturan", label: "Pengaturan", href: "pengaturan.html", icon: "settings" }
    ];

    const mobileNavItems = [
      { id: "dashboard", label: "Beranda", href: "index.html", icon: "home" },
      { id: "transaksi", label: "Transaksi", href: "transaksi.html", icon: "receipt_long" },
      { id: "tambah", label: "Tambah", href: "tambah-transaksi.html", icon: "add", center: true },
      { id: "statistik", label: "Statistik", href: "statistik.html", icon: "bar_chart" },
      {
        id: "profil",
        label: "Profil",
        href: activePage === "pengaturan" ? "pengaturan.html" : "anggaran.html",
        icon: "manage_accounts",
        match: ["anggaran", "pengaturan"]
      }
    ];

    const sidebarEl = document.getElementById("app-sidebar");
    if (sidebarEl) {
      sidebarEl.className =
        "hidden lg:flex fixed left-0 top-0 h-full w-64 bg-surface-container-lowest z-50 flex-col justify-between shadow-[0_1px_8px_rgba(0,0,0,0.04)]";
      sidebarEl.innerHTML = `
        <div class="flex flex-col">
          <div class="px-space-lg pt-space-lg pb-space-md">
            <a href="index.html" class="flex items-center gap-space-sm group">
              <div class="w-10 h-10 rounded-xl bg-primary-container flex items-center justify-center group-hover:scale-105 transition-transform">
                <span class="material-symbols-outlined text-secondary-container text-[22px]">account_balance_wallet</span>
              </div>
              <div>
                <span class="font-headline-md text-headline-md font-bold tracking-tight text-primary leading-none block">DuitKu</span>
                <span class="font-label-sm text-label-sm text-on-surface-variant font-medium block mt-space-xs">Uangmu, Kendalimu</span>
              </div>
            </a>
          </div>
          <div class="px-space-md py-space-sm">
            <a href="tambah-transaksi.html" class="w-full flex items-center justify-center gap-space-sm bg-primary-container text-on-primary font-label-md text-label-md py-3 px-space-md rounded-xl shadow-[0_8px_16px_rgba(22,61,50,0.15)] hover:bg-primary transition-all duration-200 active:scale-[0.98]">
              <span class="material-symbols-outlined text-[18px]">add_circle</span>
              <span>Tambah Transaksi</span>
            </a>
          </div>
          <nav class="px-space-md py-space-sm flex flex-col gap-1">
            ${desktopNavItems
              .map((item) => {
                const isActive = item.id === activePage;
                const cls = isActive
                  ? "bg-secondary-container text-primary font-semibold"
                  : "text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface";
                return `
                <a href="${item.href}" ${isActive ? 'aria-current="page"' : ""} class="flex items-center justify-between gap-space-sm px-3.5 py-2.5 rounded-xl transition-all duration-150 ${cls}">
                  <span class="flex items-center gap-space-sm min-w-0">
                    <span class="material-symbols-outlined text-[20px]">${item.icon}</span>
                    <span class="font-body-md text-body-md truncate">${item.label}</span>
                  </span>
                  ${
                    item.badge > 0
                      ? `<span class="min-w-[20px] h-5 px-1.5 rounded-full bg-secondary text-on-secondary font-label-sm text-[11px] font-bold flex items-center justify-center">${item.badge}</span>`
                      : ""
                  }
                </a>`;
              })
              .join("")}
          </nav>
        </div>
        <div class="p-space-md flex items-center gap-1.5">
          <a href="pengaturan.html" class="flex-1 min-w-0 bg-surface-container-low hover:bg-surface-container rounded-xl p-space-sm flex items-center gap-space-sm transition-colors">
            <div class="relative flex-shrink-0">
              ${
                state.user.avatarUrl
                  ? `<img src="${escapeHtml(state.user.avatarUrl)}" alt="${shortName}" referrerpolicy="no-referrer" class="w-9 h-9 rounded-full object-cover bg-primary-container" />`
                  : `<div class="w-9 h-9 rounded-full bg-primary-container flex items-center justify-center">
                      <span class="material-symbols-outlined text-secondary-container text-[18px]">person</span>
                    </div>`
              }
              <span class="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-secondary ring-2 ring-surface-container-lowest"></span>
            </div>
            <div class="min-w-0 flex-1">
              <p class="font-label-md text-label-md text-primary font-bold truncate" data-user-short-name>${shortName}</p>
              <p class="font-body-sm text-body-sm text-on-surface-variant truncate">${role}</p>
              <div class="flex items-center gap-1 mt-0.5">
                <span data-sync-dot class="w-1.5 h-1.5 rounded-full inline-block ${syncMeta.dotCls}"></span>
                <span data-sync-label class="font-label-sm text-label-sm font-medium ${syncMeta.textCls}">${escapeHtml(syncMeta.label)}</span>
              </div>
            </div>
          </a>
          <button id="sidebar-logout-btn" title="Keluar Akun" aria-label="Keluar Akun" type="button" class="w-10 h-10 shrink-0 rounded-xl bg-surface-container-low hover:bg-error-container text-on-surface-variant hover:text-on-error-container flex items-center justify-center transition-colors">
            <span class="material-symbols-outlined text-[19px]">logout</span>
          </button>
        </div>
      `;

      const logoutBtn = document.getElementById("sidebar-logout-btn");
      if (logoutBtn) logoutBtn.addEventListener("click", logout);
    }

    const headerEl = document.getElementById("app-header");
    if (headerEl) {
      const todayLabel = new Date().toLocaleDateString("id-ID", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric"
      });
      headerEl.className =
        "fixed top-0 left-0 lg:left-64 right-0 h-16 bg-surface/85 backdrop-blur-xl shadow-[0_1px_8px_rgba(0,0,0,0.04)] z-40 flex items-center justify-between px-margin lg:px-gutter-desktop pt-safe";
      headerEl.innerHTML = `
        <div class="flex items-center gap-space-sm lg:hidden">
          ${
            activePage === "tambah"
              ? `<button id="mobile-back-btn" type="button" class="w-9 h-9 rounded-full flex items-center justify-center text-primary hover:bg-surface-container transition-colors" aria-label="Kembali">
                  <span class="material-symbols-outlined text-[22px]">arrow_back</span>
                </button>`
              : `<a href="index.html" class="w-9 h-9 rounded-xl bg-primary-container flex items-center justify-center">
                  <span class="material-symbols-outlined text-secondary-container text-[20px]">account_balance_wallet</span>
                </a>`
          }
          <div class="flex items-center gap-1.5">
            <span class="font-headline-sm text-headline-sm text-primary font-bold tracking-tight">DuitKu</span>
            <span class="text-outline-variant">•</span>
            <span class="font-body-sm text-body-sm text-on-surface-variant truncate max-w-[100px] sm:max-w-[160px]">${escapeHtml(pageTitle)}</span>
          </div>
        </div>
        <div class="hidden lg:flex items-center gap-space-md flex-1 max-w-md">
          <form class="relative w-full" id="global-search-form" novalidate>
            <span class="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-variant text-[20px]">search</span>
            <input id="global-search-input" class="w-full bg-surface-container-lowest text-on-surface font-body-md text-body-md placeholder:text-on-surface-variant pl-10 pr-space-md py-2 rounded-lg outline-none focus:ring-2 focus:ring-secondary-container/50 transition-all" placeholder="Cari transaksi, dompet, kategori..." type="text" />
          </form>
        </div>
        <div class="flex items-center gap-space-sm lg:gap-space-md">
          <div class="hidden xl:flex items-center gap-space-xs text-on-surface-variant">
            <span class="material-symbols-outlined text-[18px]">calendar_today</span>
            <span class="font-label-md text-label-md">${todayLabel}</span>
          </div>
          <a href="tambah-transaksi.html" class="hidden sm:flex items-center gap-space-xs bg-secondary-container text-primary font-label-md text-label-md py-2 px-space-md rounded-lg hover:bg-secondary-fixed transition-colors duration-150">
            <span class="material-symbols-outlined text-[18px]">post_add</span>
            <span>Tambah Catatan</span>
          </a>
          <a href="sosial.html" id="header-social-btn" title="Sosial &amp; Chat Privat" aria-label="Sosial &amp; Chat Privat" class="w-10 h-10 rounded-lg ${
            activePage === "sosial" || activePage === "chat"
              ? "bg-primary-container text-secondary-container shadow-sm"
              : "bg-surface-container-lowest text-on-surface-variant hover:text-primary hover:bg-surface-container"
          } flex items-center justify-center transition-all relative">
            <span class="material-symbols-outlined text-[20px] ${activePage === "sosial" || activePage === "chat" ? "icon-filled" : ""}">group</span>
            ${
              totalSocialHeaderBadge > 0
                ? `<span id="header-social-badge" class="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-secondary text-on-secondary font-label-sm text-[10px] font-bold flex items-center justify-center">${totalSocialHeaderBadge}</span>`
                : ""
            }
          </a>
          <div class="relative">
            <button id="notif-toggle-btn" aria-label="Notifikasi" class="w-10 h-10 rounded-lg bg-surface-container-lowest flex items-center justify-center text-on-surface-variant hover:text-on-surface hover:bg-surface-container transition-all relative" type="button">
              <span class="material-symbols-outlined text-[20px]">notifications</span>
              ${
                unreadNotifs.length > 0
                  ? `<span class="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-error text-on-error font-label-sm text-[10px] font-bold flex items-center justify-center">${unreadNotifs.length}</span>`
                  : hasAlert
                  ? '<span class="absolute top-2 right-2 w-2 h-2 rounded-full bg-error"></span>'
                  : '<span class="absolute top-2 right-2 w-2 h-2 rounded-full bg-secondary"></span>'
              }
            </button>
            <div id="notif-popover" class="hidden absolute right-0 mt-2 w-80 bg-surface-container-lowest rounded-xl shadow-xl p-space-md border border-outline-variant/20 z-50">
              <div class="flex items-center justify-between mb-2">
                <span class="font-label-md text-label-md text-primary font-bold">Notifikasi</span>
                ${notifBadgeHtml}
              </div>
              ${inboxNotifsHtml}
              <div class="p-2.5 rounded-lg bg-surface-container-low text-body-sm text-on-surface-variant">
                ${notifBodyHtml}
              </div>
              <a href="anggaran.html" class="mt-2.5 block text-center font-label-sm text-label-sm text-secondary font-bold hover:underline">Kelola Batas Anggaran →</a>
            </div>
          </div>
          <a href="pengaturan.html" title="${fullName}" class="w-9 h-9 rounded-full bg-primary flex items-center justify-center hover:opacity-90 transition-opacity overflow-hidden">
            ${
              state.user.avatarUrl
                ? `<img src="${escapeHtml(state.user.avatarUrl)}" alt="${fullName}" referrerpolicy="no-referrer" class="w-full h-full object-cover" />`
                : `<span class="material-symbols-outlined text-on-primary text-[18px]">person</span>`
            }
          </a>
        </div>
      `;

      const backBtn = document.getElementById("mobile-back-btn");
      if (backBtn) {
        backBtn.addEventListener("click", () => {
          if (history.length > 1) history.back();
          else location.href = "index.html";
        });
      }

      const globalForm = document.getElementById("global-search-form");
      const globalInput = document.getElementById("global-search-input");
      if (globalForm && globalInput) {
        globalForm.addEventListener("submit", (e) => {
          e.preventDefault();
          const q = globalInput.value.trim();
          if (activePage === "transaksi") {
            const pageSearch = document.getElementById("tx-search-input");
            if (pageSearch) {
              pageSearch.value = q;
              pageSearch.dispatchEvent(new Event("input"));
            }
          } else {
            location.href = q ? `transaksi.html?q=${encodeURIComponent(q)}` : "transaksi.html";
          }
        });
      }

      const notifBtn = document.getElementById("notif-toggle-btn");
      const notifPop = document.getElementById("notif-popover");
      if (notifBtn && notifPop) {
        notifBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          notifPop.classList.toggle("hidden");
        });
        notifPop.addEventListener("click", (e) => {
          e.stopPropagation();
        });
        const markReadBtn = document.getElementById("mark-notifs-read-btn");
        if (markReadBtn) {
          markReadBtn.addEventListener("click", async () => {
            await api.markNotificationsRead();
            showToast("Notifikasi ditandai sudah dibaca.", "info");
          });
        }
        if (!document._notifOutsideBound) {
          document._notifOutsideBound = true;
          document.addEventListener("click", () => {
            document.getElementById("notif-popover")?.classList.add("hidden");
          });
        }
      }
    }

    const mobileNavEl = document.getElementById("app-mobile-nav");
    if (mobileNavEl) {
      mobileNavEl.className =
        "lg:hidden fixed bottom-0 inset-x-0 z-50 pb-safe bg-surface-container-lowest/95 backdrop-blur-xl shadow-[0_-4px_20px_rgba(16,44,38,0.06)] border-t border-primary/5";
      mobileNavEl.innerHTML = `
        <div class="flex items-center justify-around h-16 px-space-xs relative">
          ${mobileNavItems
            .map((item) => {
              if (item.center) {
                return `
                <div class="relative flex items-center justify-center -top-4">
                  <a href="${item.href}" aria-label="Tambah Transaksi" class="flex items-center justify-center w-[52px] h-[52px] rounded-full bg-primary-container text-secondary-container shadow-[0_8px_16px_rgba(22,61,50,0.25)] hover:bg-tertiary transition-transform active:scale-95">
                    <span class="material-symbols-outlined text-[28px]">add</span>
                  </a>
                </div>`;
              }
              const isActive = item.match ? item.match.includes(activePage) : item.id === activePage;
              const cls = isActive
                ? "text-primary-container font-semibold"
                : "text-on-surface-variant hover:text-on-surface";
              return `
              <a href="${item.href}" ${isActive ? 'aria-current="page"' : ""} class="flex flex-col items-center justify-center min-w-[48px] min-h-[44px] transition-colors ${cls}">
                <span class="material-symbols-outlined text-[22px] ${isActive ? "icon-filled" : ""}">${item.icon}</span>
                <span class="font-label-sm text-label-sm mt-0.5">${item.label}</span>
              </a>`;
            })
            .join("")}
        </div>
      `;
    }

    if (!skipSync && !isAuthPage() && isAuthenticated() && isBrowserOnline()) {
      api.syncState().catch((err) => {
        if (!err.isOfflineError) {
          showToast(err.message || "Gagal menyinkronkan data dari server.", "warning");
        }
      });
    }
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      document.querySelectorAll("[data-modal]").forEach((m) => {
        if (!m.classList.contains("hidden")) {
          m.classList.add("hidden");
          m.classList.remove("flex");
        }
      });
    }
  });

  /* =========================================================
   * CORDOVA ANDROID APK UPDATE POP-UP (3s LOCK + CHECKBOX)
   * ========================================================= */
  let apkUpdateCheckStarted = false;
  let apkModalCanClose = false;

  function parseSemverParts(ver) {
    const clean = String(ver || "")
      .trim()
      .replace(/^v/i, "")
      .replace(/[^0-9.]/g, "");
    if (!clean) return [];
    const parts = clean.split(".").map((n) => parseInt(n, 10) || 0);
    while (parts.length < 3) parts.push(0);
    return parts;
  }

  function compareSemverClient(verA, verB) {
    const pa = parseSemverParts(verA);
    const pb = parseSemverParts(verB);
    if (!pa.length && !pb.length) return 0;
    if (!pa.length) return -1;
    if (!pb.length) return 1;
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i += 1) {
      const da = pa[i] || 0;
      const db = pb[i] || 0;
      if (da > db) return 1;
      if (da < db) return -1;
    }
    return 0;
  }

  function openExternalDownloadUrl(url) {
    const safeUrl = /^https:\/\/[^\s"'<>]+$/i.test(String(url || "").trim())
      ? String(url).trim()
      : "https://github.com/muktiaji13/duitku-cordova/releases/latest";
    try {
      if (global.cordova && global.cordova.InAppBrowser && typeof global.cordova.InAppBrowser.open === "function") {
        global.cordova.InAppBrowser.open(safeUrl, "_system");
        return;
      }
    } catch (_) {}
    const win = global.open(safeUrl, "_system");
    if (!win) {
      location.href = safeUrl;
    }
  }

  function renderCordovaUpdateModal(releaseInfo, currentVersion) {
    if (document.getElementById("duitku-apk-update-modal")) return;

    const latestVer = String(releaseInfo.latestVersion || "").replace(/^v/i, "");
    const curVer = String(currentVersion || "").replace(/^v/i, "");
    const notesText =
      String(releaseInfo.releaseNotes || "").trim() ||
      "Pembaruan aplikasi DuitKu Android tersedia dengan peningkatan performa, tampilan, dan fitur terbaru.";

    apkModalCanClose = false;

    const overlay = document.createElement("div");
    overlay.id = "duitku-apk-update-modal";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.className =
      "fixed inset-0 z-[95] bg-primary/60 backdrop-blur-sm flex items-center justify-center p-4";

    overlay.innerHTML = `
      <div class="bg-surface-container-lowest rounded-2xl max-w-sm w-full p-space-lg shadow-2xl border border-secondary-container/60 flex flex-col gap-3.5 animate-modal-in">
        <div class="flex items-start gap-3">
          <div class="w-12 h-12 rounded-2xl bg-primary-container text-secondary-container flex items-center justify-center shrink-0 shadow-sm">
            <span class="material-symbols-outlined text-[26px]">system_update</span>
          </div>
          <div class="min-w-0 flex-1">
            <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-secondary-container text-primary font-label-sm text-[11px] font-bold">
              Versi Baru v${escapeHtml(latestVer)}
            </span>
            <h3 class="font-headline-sm text-headline-sm text-primary font-bold mt-1 leading-snug">
              Update Aplikasi DuitKu Tersedia!
            </h3>
            <p class="font-label-sm text-label-sm text-on-surface-variant mt-0.5">
              Versi terpasang di HP kamu: <strong class="text-primary">v${escapeHtml(curVer)}</strong>
            </p>
          </div>
        </div>

        <div class="rounded-xl bg-surface-container-low p-3 text-body-sm text-on-surface-variant leading-relaxed max-h-36 overflow-y-auto whitespace-pre-line">${escapeHtml(notesText)}</div>

        <label for="apk-update-dont-show" class="flex items-start gap-2.5 p-2.5 rounded-xl bg-surface-container-low/60 hover:bg-surface-container-low cursor-pointer select-none transition-colors">
          <input id="apk-update-dont-show" type="checkbox" class="mt-0.5 w-4 h-4 accent-[#163d32] rounded cursor-pointer shrink-0" />
          <span class="font-label-sm text-label-sm text-on-surface leading-snug">
            Jangan tampilkan pop-up ini lagi sampai update versi berikutnya rilis
          </span>
        </label>

        <div class="grid grid-cols-2 gap-2.5 pt-1">
          <button id="apk-update-close-btn" type="button" disabled class="min-h-[46px] px-3 py-2.5 rounded-xl bg-surface-container text-outline font-label-md text-label-md font-bold flex items-center justify-center transition-all opacity-60 cursor-not-allowed">
            Tunggu 3d...
          </button>
          <button id="apk-update-download-btn" type="button" class="min-h-[46px] px-3 py-2.5 rounded-xl bg-primary-container hover:bg-primary text-on-primary font-label-md text-label-md font-bold flex items-center justify-center gap-1.5 shadow-md transition-all active:scale-95">
            <span class="material-symbols-outlined text-[18px]">download</span>
            <span>Update APK</span>
          </button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    const closeBtn = document.getElementById("apk-update-close-btn");
    const downloadBtn = document.getElementById("apk-update-download-btn");
    const dontShowCheckbox = document.getElementById("apk-update-dont-show");

    let remainingSec = 3;
    const countdownTimer = setInterval(() => {
      remainingSec -= 1;
      if (remainingSec > 0) {
        if (closeBtn) closeBtn.textContent = `Tunggu ${remainingSec}d...`;
      } else {
        clearInterval(countdownTimer);
        apkModalCanClose = true;
        if (closeBtn) {
          closeBtn.disabled = false;
          closeBtn.textContent = "Nanti Saja";
          closeBtn.className =
            "min-h-[46px] px-3 py-2.5 rounded-xl bg-surface-container hover:bg-surface-container-high text-primary font-label-md text-label-md font-bold flex items-center justify-center transition-all cursor-pointer";
        }
      }
    }, 1000);

    const dismissModal = () => {
      if (!apkModalCanClose) return;
      clearInterval(countdownTimer);
      try {
        sessionStorage.setItem(SESSION_APK_PROMPT_KEY, latestVer);
        if (dontShowCheckbox && dontShowCheckbox.checked) {
          localStorage.setItem(DISMISSED_APK_VER_KEY, latestVer);
        }
      } catch (_) {}
      overlay.remove();
    };

    closeBtn?.addEventListener("click", dismissModal);
    downloadBtn?.addEventListener("click", () => {
      try {
        sessionStorage.setItem(SESSION_APK_PROMPT_KEY, latestVer);
        if (dontShowCheckbox && dontShowCheckbox.checked) {
          localStorage.setItem(DISMISSED_APK_VER_KEY, latestVer);
        }
      } catch (_) {}
      openExternalDownloadUrl(releaseInfo.downloadUrl);
    });
  }

  async function checkCordovaAppUpdate(forceRecheck = false) {
    if (!forceRecheck && apkUpdateCheckStarted) return null;
    const isCordovaEnv = Boolean(
      global.DuitKuConfig && typeof global.DuitKuConfig.isCordova === "function" && global.DuitKuConfig.isCordova()
    );
    if (!isCordovaEnv || !isBrowserOnline()) return null;

    apkUpdateCheckStarted = true;
    try {
      const currentVersion =
        (global.DuitKuConfig && typeof global.DuitKuConfig.getAppVersion === "function"
          ? global.DuitKuConfig.getAppVersion()
          : "2.1.0") || "2.1.0";

      const info = await api.getAppRelease();
      if (!info || !info.enabled || !info.latestVersion) return null;

      // Only prompt when server latestVersion is strictly newer than installed APK version
      if (compareSemverClient(info.latestVersion, currentVersion) <= 0) {
        return null;
      }

      // Check persistent "Don't show again until next version" preference
      let dismissedVer = "";
      let sessionPromptedVer = "";
      try {
        dismissedVer = localStorage.getItem(DISMISSED_APK_VER_KEY) || "";
        sessionPromptedVer = sessionStorage.getItem(SESSION_APK_PROMPT_KEY) || "";
      } catch (_) {}

      if (dismissedVer && compareSemverClient(info.latestVersion, dismissedVer) <= 0) {
        return null;
      }
      if (!forceRecheck && sessionPromptedVer === String(info.latestVersion).replace(/^v/i, "")) {
        return null;
      }

      renderCordovaUpdateModal(info, currentVersion);
      return info;
    } catch (_) {
      return null;
    }
  }

  // Real-Time Notification Watcher (Cordova Android + Active Browser Tabs)
  async function pollRealtimeNotifications() {
    if (!isAuthenticated() || isAuthPage() || !isBrowserOnline()) return;
    try {
      const res = await apiRequest("/api/state/notifications/poll", { method: "GET" });
      const incoming = Array.isArray(res?.notifications) ? res.notifications : [];
      const curState = clone(loadState());
      const curIds = (curState.notifications || []).map((n) => n.id).join(",");
      const nextIds = incoming.map((n) => n.id).join(",");
      if (curIds !== nextIds) {
        curState.notifications = incoming;
        broadcastStateUpdate(curState);
      }
    } catch (_) {}
  }

  if (!isAuthPage()) {
    setInterval(pollRealtimeNotifications, 15000);

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        pollRealtimeNotifications();
      }
    });

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.addEventListener("message", (event) => {
        if (event.data?.type === "DUITKU_PUSH_RECEIVED") {
          pollRealtimeNotifications();
        }
      });
    }

    // Request device notification permission once on first user gesture if still 'default'
    const requestPermOnFirstGesture = async () => {
      document.removeEventListener("click", requestPermOnFirstGesture);
      if (!isAuthenticated()) return;
      if ("Notification" in global && Notification.permission === "default") {
        try {
          const perm = await Notification.requestPermission();
          if (perm === "granted") {
            await ensureDevicePushRegistered();
          }
        } catch (_) {}
      } else if ("Notification" in global && Notification.permission === "granted") {
        ensureDevicePushRegistered().catch(() => {});
      }
    };
    document.addEventListener("click", requestPermOnFirstGesture, { once: true });
  }

  // Trigger Cordova APK update check automatically once DOM is ready (both login & main app pages)
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      checkCordovaAppUpdate(false);
    });
  } else {
    checkCordovaAppUpdate(false);
  }

  // Sync in-app state whenever the native background poller catches a new notification
  global.addEventListener("duitku:native-notif-arrived", () => {
    if (isAuthenticated() && !isAuthPage() && isBrowserOnline()) {
      api.syncState().catch(() => {});
    }
  });

  // Cordova Android hardware backbutton & resume notification sync
  document.addEventListener(
    "deviceready",
    () => {
      syncNativeAndroidNotifyAuth();
      ensureDevicePushRegistered().catch(() => {});
      checkCordovaAppUpdate(false);
      document.addEventListener(
        "resume",
        () => {
          syncNativeAndroidNotifyAuth();
          pollRealtimeNotifications();
        },
        false
      );
      document.addEventListener(
        "backbutton",
        (e) => {
          const apkModal = document.getElementById("duitku-apk-update-modal");
          if (apkModal) {
            e.preventDefault();
            if (apkModalCanClose) {
              document.getElementById("apk-update-close-btn")?.click();
            }
            return;
          }
          const openModal = Array.from(document.querySelectorAll("[data-modal]")).find(
            (m) => !m.classList.contains("hidden")
          );
          if (openModal) {
            e.preventDefault();
            openModal.classList.add("hidden");
            openModal.classList.remove("flex");
            return;
          }
          const isHome =
            location.pathname.endsWith("index.html") ||
            location.pathname.endsWith("login.html") ||
            location.pathname === "/";
          if (!isHome && history.length > 1) {
            e.preventDefault();
            history.back();
          } else if (navigator.app && typeof navigator.app.exitApp === "function") {
            navigator.app.exitApp();
          }
        },
        false
      );
    },
    false
  );

  global.DuitKu = {
    STORAGE_KEY,
    TOKEN_KEY,
    OUTBOX_KEY,
    isAuthenticated,
    isBrowserOnline,
    getApiBase,
    getGoogleOAuthUrl,
    bindGoogleLoginButton,
    getPendingQueueCount,
    flushSyncQueue,
    setAuthSession,
    clearAuthSession,
    logout,
    api,
    form,
    loadState,
    saveState,
    localDateISO,
    formatRupiah,
    formatRupiahCompact,
    formatDateID,
    getTimeGreeting,
    getCurrentMonthYearID,
    getGroupLabel,
    sanitizeCsvCell,
    saveBlobToDevice,
    downloadTransactionsCsv,
    computeSummary,
    computeCashflowSeries,
    getCategoryIcon,
    safeIconName,
    escapeHtml,
    renderVerifiedBadge,
    showToast,
    playNotificationSound,
    ensureDevicePushRegistered,
    checkCordovaAppUpdate,
    compareSemverClient,
    renderAppShell
  };
})(window);
