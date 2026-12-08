/**
 * Isolated Admin UI Toolkit (Toast, Inline Field Validation, & API Base)
 * Kept separate from `duitku.js` so regular user bundles carry zero references
 * to Admin routes or pages.
 */
(function (global) {
  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function getApiBase() {
    if (global.DuitKuConfig && typeof global.DuitKuConfig.getApiBaseUrl === "function") {
      return global.DuitKuConfig.getApiBaseUrl();
    }
    if (global.DUITKU_API_BASE) return String(global.DUITKU_API_BASE).replace(/\/$/, "");
    if (location.protocol === "file:") return "https://api-duitku.mukutist.my.id";
    return "";
  }

  function resolveToastMeta(variantOrIcon) {
    const raw = String(variantOrIcon || "success").toLowerCase();
    if (raw === "error" || raw === "danger" || raw === "cancel") {
      return { variant: "error", title: "Gagal", icon: "error" };
    }
    if (raw === "warning" || raw === "warn" || raw === "delete") {
      return { variant: "warning", title: "Peringatan", icon: "warning" };
    }
    if (raw === "info") {
      return { variant: "info", title: "Informasi", icon: "info" };
    }
    return { variant: "success", title: "Berhasil", icon: "check_circle" };
  }

  function showToast(message, variant = "success", durationMs = 3600) {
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

    const meta = resolveToastMeta(variant);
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
        parentGroup.querySelector(".field-error-text")?.remove();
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
        if (btn.dataset.originalHtml) btn.innerHTML = btn.dataset.originalHtml;
      }
    }
  };

  let adminAudioCtx = null;
  function playNotificationSound() {
    try {
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) return false;
      if (!adminAudioCtx) adminAudioCtx = new AudioCtx();
      if (adminAudioCtx.state === "suspended") adminAudioCtx.resume().catch(() => {});
      const now = adminAudioCtx.currentTime;
      [
        { freq: 659.25, start: 0, dur: 0.14, gain: 0.16 },
        { freq: 987.77, start: 0.11, dur: 0.24, gain: 0.20 }
      ].forEach((n) => {
        const osc = adminAudioCtx.createOscillator();
        const env = adminAudioCtx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(n.freq, now + n.start);
        env.gain.setValueAtTime(0.0001, now + n.start);
        env.gain.exponentialRampToValueAtTime(n.gain, now + n.start + 0.018);
        env.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur);
        osc.connect(env);
        env.connect(adminAudioCtx.destination);
        osc.start(now + n.start);
        osc.stop(now + n.start + n.dur + 0.02);
      });
      return true;
    } catch (_) {
      return false;
    }
  }

  global.DuitKu = global.DuitKu || {
    isAuthenticated: () => false,
    escapeHtml,
    getApiBase,
    showToast,
    playNotificationSound,
    form
  };
})(window);
