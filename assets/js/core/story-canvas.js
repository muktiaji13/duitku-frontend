/**
 * DuitKu Phases 5 & 6 — 8-Template HD (1080x1920) Story & Financial Expense Recap Canvas Engine
 * - Computes local-timezone Expense Recaps (`TODAY`, `YESTERDAY`, `LAST_WEEK`, `LAST_MONTH`) 100% client-side
 * - Renders all 8 templates across 6 curated themes onto taint-free 1080x1920 <canvas>
 * - Shares rendered PNG cards directly to WhatsApp via:
 *     1. Cordova Android Native (`window.DuitKuNativeShare.shareImage` FileProvider Intent)
 *     2. Mobile Web Share API Level 2 (`navigator.share({ files: [pngFile] })`)
 *     3. Desktop Clipboard PNG (`ClipboardItem`) + HD PNG Download + `wa.me` launcher
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(root || globalThis);
  } else {
    root.DuitKuStoryEngine = factory(root);
  }
})(typeof globalThis !== "undefined" ? globalThis : typeof window !== "undefined" ? window : this, function (global) {
  "use strict";

  const CANVAS_W = 1080;
  const CANVAS_H = 1920;
  const MAX_STORY_PHOTO_DIM = 1280;
  const MAX_STORY_PHOTO_BYTES = 4 * 1024 * 1024;

  const THEMES = {
    emerald_mint: {
      key: "emerald_mint",
      label: "Zamrud DuitKu",
      bgStops: ["#0b261e", "#163d32", "#1f5c4a"],
      glow: "rgba(110, 231, 183, 0.22)",
      cardBg: "rgba(255, 255, 255, 0.10)",
      cardBorder: "rgba(179, 240, 202, 0.26)",
      textPrimary: "#ffffff",
      textSecondary: "#d1fae5",
      textMuted: "rgba(209, 250, 229, 0.72)",
      accent: "#6ee7b7",
      accentText: "#0b261e",
      barTrack: "rgba(255, 255, 255, 0.14)"
    },
    midnight_gold: {
      key: "midnight_gold",
      label: "Malam Emas",
      bgStops: ["#090d16", "#111827", "#1e293b"],
      glow: "rgba(251, 191, 36, 0.20)",
      cardBg: "rgba(255, 255, 255, 0.08)",
      cardBorder: "rgba(251, 191, 36, 0.28)",
      textPrimary: "#f8fafc",
      textSecondary: "#fde68a",
      textMuted: "rgba(248, 250, 252, 0.68)",
      accent: "#fbbf24",
      accentText: "#111827",
      barTrack: "rgba(255, 255, 255, 0.13)"
    },
    ocean_breeze: {
      key: "ocean_breeze",
      label: "Samudra Biru",
      bgStops: ["#082f49", "#0c4a6e", "#0369a1"],
      glow: "rgba(125, 211, 252, 0.24)",
      cardBg: "rgba(255, 255, 255, 0.11)",
      cardBorder: "rgba(186, 230, 253, 0.28)",
      textPrimary: "#ffffff",
      textSecondary: "#e0f2fe",
      textMuted: "rgba(224, 242, 254, 0.74)",
      accent: "#7dd3fc",
      accentText: "#082f49",
      barTrack: "rgba(255, 255, 255, 0.15)"
    },
    sunset_coral: {
      key: "sunset_coral",
      label: "Senja Koral",
      bgStops: ["#431407", "#7c2d12", "#c2410c"],
      glow: "rgba(253, 186, 116, 0.24)",
      cardBg: "rgba(255, 255, 255, 0.11)",
      cardBorder: "rgba(254, 215, 170, 0.28)",
      textPrimary: "#ffffff",
      textSecondary: "#ffedd5",
      textMuted: "rgba(255, 237, 213, 0.75)",
      accent: "#fdba74",
      accentText: "#431407",
      barTrack: "rgba(255, 255, 255, 0.15)"
    },
    royal_violet: {
      key: "royal_violet",
      label: "Ungu Royal",
      bgStops: ["#2e1065", "#4c1d95", "#6d28d9"],
      glow: "rgba(216, 180, 254, 0.24)",
      cardBg: "rgba(255, 255, 255, 0.11)",
      cardBorder: "rgba(233, 213, 255, 0.28)",
      textPrimary: "#ffffff",
      textSecondary: "#f3e8ff",
      textMuted: "rgba(243, 232, 255, 0.74)",
      accent: "#d8b4fe",
      accentText: "#2e1065",
      barTrack: "rgba(255, 255, 255, 0.15)"
    },
    slate_minimal: {
      key: "slate_minimal",
      label: "Minimalis Terang",
      bgStops: ["#f1f5f9", "#e2e8f0", "#cbd5e1"],
      glow: "rgba(22, 61, 50, 0.10)",
      cardBg: "rgba(255, 255, 255, 0.85)",
      cardBorder: "rgba(15, 23, 42, 0.12)",
      textPrimary: "#0f172a",
      textSecondary: "#163d32",
      textMuted: "rgba(15, 23, 42, 0.62)",
      accent: "#163d32",
      accentText: "#ffffff",
      barTrack: "rgba(15, 23, 42, 0.10)"
    }
  };

  const TEMPLATE_LABELS = {
    EXPENSE_RECAP: "Rekap Pengeluaran",
    QUOTE: "Kutipan",
    TEXT_STATUS: "Status Teks",
    DAILY_ACTIVITY: "Aktivitas Harian",
    MUSIC_CARD: "Kartu Musik",
    PROFILE_CARD: "Kartu Profil",
    ANNOUNCEMENT: "Pengumuman",
    PHOTO_STORY: "Story Foto"
  };

  const MONTHS_ID_SHORT = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
  const MONTHS_ID_FULL = [
    "Januari",
    "Februari",
    "Maret",
    "April",
    "Mei",
    "Juni",
    "Juli",
    "Agustus",
    "September",
    "Oktober",
    "November",
    "Desember"
  ];

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function toLocalYmd(dateObj) {
    return `${dateObj.getFullYear()}-${pad2(dateObj.getMonth() + 1)}-${pad2(dateObj.getDate())}`;
  }

  function formatShortDateId(dateObj) {
    return `${dateObj.getDate()} ${MONTHS_ID_SHORT[dateObj.getMonth()]} ${dateObj.getFullYear()}`;
  }

  function formatRupiah(amount) {
    const clean = Math.max(0, Math.round(Number(amount) || 0));
    return `Rp ${clean.toLocaleString("id-ID")}`;
  }

  /**
   * Computes exact local-timezone date range & aggregated expense metrics for:
   * - `TODAY` (Hari Ini)
   * - `YESTERDAY` (Kemarin)
   * - `LAST_WEEK` (Minggu Kemarin: previous full Monday..Sunday calendar week)
   * - `LAST_MONTH` (Bulan Kemarin: previous full calendar month 1st..lastDay)
   */
  function computeExpenseRecap(transactions = [], periodKey = "TODAY", displayMode = "FULL", refNow = null) {
    const now = refNow instanceof Date ? new Date(refNow.getTime()) : new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const cleanPeriod = ["TODAY", "YESTERDAY", "LAST_WEEK", "LAST_MONTH"].includes(periodKey)
      ? periodKey
      : "TODAY";
    const cleanMode = displayMode === "PERCENT_ONLY" ? "PERCENT_ONLY" : "FULL";

    let startDate;
    let endDate;
    let periodLabel;

    if (cleanPeriod === "TODAY") {
      startDate = today;
      endDate = today;
      periodLabel = `Hari Ini • ${formatShortDateId(today)}`;
    } else if (cleanPeriod === "YESTERDAY") {
      const y = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
      startDate = y;
      endDate = y;
      periodLabel = `Kemarin • ${formatShortDateId(y)}`;
    } else if (cleanPeriod === "LAST_WEEK") {
      // Monday = 1 .. Sunday = 7 (JS getDay(): Sunday=0, Monday=1..Saturday=6)
      const jsDay = today.getDay();
      const offsetSinceMonday = jsDay === 0 ? 6 : jsDay - 1;
      const thisMonday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - offsetSinceMonday);
      const prevMonday = new Date(thisMonday.getFullYear(), thisMonday.getMonth(), thisMonday.getDate() - 7);
      const prevSunday = new Date(prevMonday.getFullYear(), prevMonday.getMonth(), prevMonday.getDate() + 6);
      startDate = prevMonday;
      endDate = prevSunday;
      periodLabel = `Minggu Kemarin • ${prevMonday.getDate()} ${MONTHS_ID_SHORT[prevMonday.getMonth()]} – ${formatShortDateId(prevSunday)}`;
    } else {
      const prevMonthFirst = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      const prevMonthLast = new Date(today.getFullYear(), today.getMonth(), 0);
      startDate = prevMonthFirst;
      endDate = prevMonthLast;
      periodLabel = `Bulan Kemarin • ${MONTHS_ID_FULL[prevMonthFirst.getMonth()]} ${prevMonthFirst.getFullYear()}`;
    }

    const startYmd = toLocalYmd(startDate);
    const endYmd = toLocalYmd(endDate);

    const list = Array.isArray(transactions) ? transactions : [];
    let totalAmount = 0;
    let txCount = 0;
    const byCat = new Map();

    for (const tx of list) {
      if (!tx || tx.type !== "expense") continue;
      const d = String(tx.date || tx.tx_date || "").trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
      if (d < startYmd || d > endYmd) continue;

      const amt = Math.max(0, Number(tx.amount) || 0);
      totalAmount += amt;
      txCount += 1;
      const cat = String(tx.category || "Lainnya").trim() || "Lainnya";
      byCat.set(cat, (byCat.get(cat) || 0) + amt);
    }

    const sortedCats = Array.from(byCat.entries()).sort((a, b) => b[1] - a[1]);
    const topSlice = sortedCats.slice(0, 3);
    if (sortedCats.length > 3) {
      const restSum = sortedCats.slice(3).reduce((acc, item) => acc + item[1], 0);
      if (restSum > 0) topSlice.push(["Lainnya", restSum]);
    }

    const topCategories = topSlice.map(([name, amt]) => {
      const pct = totalAmount > 0 ? Math.max(1, Math.round((amt / totalAmount) * 100)) : 0;
      return {
        name,
        pct: Math.min(100, pct),
        amountDisplay: cleanMode === "PERCENT_ONLY" ? `${Math.min(100, pct)}%` : formatRupiah(amt)
      };
    });

    return {
      periodKey: cleanPeriod,
      periodLabel,
      startYmd,
      endYmd,
      displayMode: cleanMode,
      rawTotalAmount: totalAmount,
      totalDisplay: cleanMode === "PERCENT_ONLY" ? "Nominal Disembunyikan" : formatRupiah(totalAmount),
      txCount,
      topCategories
    };
  }

  /* ==========================================================================
   * Canvas 2D Drawing Primitives (1080x1920 HD)
   * ========================================================================== */

  function drawRoundedRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  function wrapCanvasText(ctx, text, maxWidth, maxLines = 6) {
    const clean = String(text || "").replace(/\r\n/g, "\n").trim();
    if (!clean) return [];
    const paragraphs = clean.split("\n");
    const lines = [];

    for (const para of paragraphs) {
      const words = para.split(/\s+/).filter(Boolean);
      if (!words.length) {
        lines.push("");
        continue;
      }
      let current = words[0];
      for (let i = 1; i < words.length; i++) {
        const candidate = `${current} ${words[i]}`;
        if (ctx.measureText(candidate).width <= maxWidth) {
          current = candidate;
        } else {
          lines.push(current);
          current = words[i];
          if (lines.length >= maxLines) break;
        }
      }
      if (lines.length < maxLines) {
        lines.push(current);
      }
      if (lines.length >= maxLines) break;
    }

    if (lines.length > maxLines) {
      return lines.slice(0, maxLines);
    }
    return lines;
  }

  const IMAGE_CACHE = new Map();
  const INFLIGHT_IMAGE_LOADS = new Map();
  const MAX_IMAGE_CACHE_ENTRIES = 24;

  function cacheDecodedImage(url, img) {
    if (!url || !img) return;
    if (IMAGE_CACHE.has(url)) {
      IMAGE_CACHE.delete(url);
    } else if (IMAGE_CACHE.size >= MAX_IMAGE_CACHE_ENTRIES) {
      const oldestKey = IMAGE_CACHE.keys().next().value;
      if (oldestKey) IMAGE_CACHE.delete(oldestKey);
    }
    IMAGE_CACHE.set(url, img);
  }

  function evictCachedImage(url) {
    if (!url) return;
    IMAGE_CACHE.delete(url);
    INFLIGHT_IMAGE_LOADS.delete(url);
  }

  function isImageTaintFree(img) {
    try {
      const probe = document.createElement("canvas");
      probe.width = 1;
      probe.height = 1;
      const pctx = probe.getContext("2d");
      pctx.drawImage(img, 0, 0, 1, 1);
      pctx.getImageData(0, 0, 1, 1);
      return true;
    } catch (_) {
      return false;
    }
  }

  async function loadCorsSafeImage(url) {
    if (!url || typeof Image === "undefined") return null;
    if (IMAGE_CACHE.has(url)) {
      return IMAGE_CACHE.get(url);
    }
    if (INFLIGHT_IMAGE_LOADS.has(url)) {
      return INFLIGHT_IMAGE_LOADS.get(url);
    }

    const loaderPromise = (async () => {
      try {
        if (url.startsWith("blob:") || url.startsWith("data:")) {
          const localImg = await new Promise((resolve) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => resolve(null);
            img.src = url;
          });
          if (localImg) cacheDecodedImage(url, localImg);
          return localImg;
        }

        // Primary CORS-safe fetch (no-referrer ensures Google OAuth lh3.googleusercontent.com avatars succeed)
        if (typeof fetch === "function") {
          try {
            const res = await fetch(url, { mode: "cors", referrerPolicy: "no-referrer" });
            if (res.ok) {
              const blob = await res.blob();
              const objUrl = URL.createObjectURL(blob);
              const fetchedImg = await new Promise((resolve) => {
                const img = new Image();
                img.onload = () => {
                  URL.revokeObjectURL(objUrl);
                  resolve(img);
                };
                img.onerror = () => {
                  URL.revokeObjectURL(objUrl);
                  resolve(null);
                };
                img.src = objUrl;
              });
              if (fetchedImg) {
                cacheDecodedImage(url, fetchedImg);
                return fetchedImg;
              }
            }
          } catch (_) {
            // Fall through to anonymous HTMLImageElement loader below
          }
        }

        // Fallback anonymous Image element with taint verification
        const anonImg = await new Promise((resolve) => {
          const img = new Image();
          img.crossOrigin = "anonymous";
          img.referrerPolicy = "no-referrer";
          img.onload = () => resolve(img);
          img.onerror = () => resolve(null);
          img.src = url;
        });
        if (anonImg && isImageTaintFree(anonImg)) {
          cacheDecodedImage(url, anonImg);
          return anonImg;
        }
        return null;
      } catch (_) {
        return null;
      } finally {
        INFLIGHT_IMAGE_LOADS.delete(url);
      }
    })();

    INFLIGHT_IMAGE_LOADS.set(url, loaderPromise);
    return loaderPromise;
  }

  function drawCoverImage(ctx, img, dx, dy, dw, dh) {
    const iw = img.naturalWidth || img.width || dw;
    const ih = img.naturalHeight || img.height || dh;
    const scale = Math.max(dw / iw, dh / ih);
    const sw = dw / scale;
    const sh = dh / scale;
    const sx = (iw - sw) / 2;
    const sy = (ih - sh) / 2;
    ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
  }

  function getInitials(name) {
    const parts = String(name || "D K")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (!parts.length) return "DK";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }

  async function renderStoryToCanvas(canvas, spec = {}, options = {}) {
    if (!canvas) throw new Error("Elemen canvas tidak ditemukan.");
    const rawScale = Number(options?.previewScale);
    const scale = Number.isFinite(rawScale) && rawScale > 0 ? Math.min(1, Math.max(0.25, rawScale)) : 1;
    const targetW = Math.round(CANVAS_W * scale);
    const targetH = Math.round(CANVAS_H * scale);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);

    const templateType = String(spec.templateType || "TEXT_STATUS").toUpperCase();
    const theme = THEMES[spec.themeKey] || THEMES.emerald_mint;
    const payload = spec.payload || {};
    const author = spec.author || {};
    const showProfileHeader =
      spec.showProfileHeader !== undefined
        ? Boolean(spec.showProfileHeader)
        : payload.showProfileHeader !== false;
    const showWatermark =
      spec.showWatermark !== undefined
        ? Boolean(spec.showWatermark)
        : payload.showWatermark !== false;
    const fontStack = "'Plus Jakarta Sans', system-ui, -apple-system, sans-serif";

    // 1. Base Gradient Background
    const bgGrad = ctx.createLinearGradient(0, 0, CANVAS_W, CANVAS_H);
    bgGrad.addColorStop(0, theme.bgStops[0]);
    bgGrad.addColorStop(0.52, theme.bgStops[1]);
    bgGrad.addColorStop(1, theme.bgStops[2]);
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

    // Soft ambient radial glows
    const radTop = ctx.createRadialGradient(180, 220, 40, 180, 220, 620);
    radTop.addColorStop(0, theme.glow);
    radTop.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = radTop;
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

    const radBot = ctx.createRadialGradient(900, 1660, 40, 900, 1660, 560);
    radBot.addColorStop(0, theme.glow);
    radBot.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = radBot;
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

    // Special full-bleed background for PHOTO_STORY
    const photoSrc = spec.localPhotoPreviewUrl || spec.mediaReadUrl || null;
    if (templateType === "PHOTO_STORY" && photoSrc) {
      const photoImg = await loadCorsSafeImage(photoSrc);
      if (photoImg) {
        drawCoverImage(ctx, photoImg, 0, 0, CANVAS_W, CANVAS_H);
        const scrim = ctx.createLinearGradient(0, 0, 0, CANVAS_H);
        scrim.addColorStop(0, "rgba(10, 15, 22, 0.55)");
        scrim.addColorStop(0.35, "rgba(10, 15, 22, 0.12)");
        scrim.addColorStop(0.68, "rgba(10, 15, 22, 0.45)");
        scrim.addColorStop(1, "rgba(10, 15, 22, 0.88)");
        ctx.fillStyle = scrim;
        ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      }
    }

    const isPhoto = templateType === "PHOTO_STORY";
    const fgPrimary = isPhoto ? "#ffffff" : theme.textPrimary;
    const fgSecondary = isPhoto ? "#d1fae5" : theme.textSecondary;
    const fgMuted = isPhoto ? "rgba(255,255,255,0.78)" : theme.textMuted;

    // 2. Top Header Pill (Author Avatar + @username + Template Badge) — Optional Toggle
    const authorHandle = author.username ? `@${author.username}` : "@pengguna";
    const tplLabel = TEMPLATE_LABELS[templateType] || "DuitKu Story";
    if (showProfileHeader) {
      const avatarSrc = author.avatarUrl || payload.avatarUrl || "";
      const headerAvatarImg = avatarSrc ? await loadCorsSafeImage(avatarSrc) : null;

      ctx.save();
      drawRoundedRect(ctx, 76, 92, CANVAS_W - 152, 102, 51);
      ctx.fillStyle = isPhoto ? "rgba(15, 23, 42, 0.52)" : theme.cardBg;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = isPhoto ? "rgba(255,255,255,0.22)" : theme.cardBorder;
      ctx.stroke();

      // Mini avatar circle (renders actual profile photo when available, otherwise initials)
      if (headerAvatarImg) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(132, 143, 33, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();
        drawCoverImage(ctx, headerAvatarImg, 132 - 33, 143 - 33, 66, 66);
        ctx.restore();

        ctx.beginPath();
        ctx.arc(132, 143, 33.5, 0, Math.PI * 2);
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = theme.accent;
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(132, 143, 33, 0, Math.PI * 2);
        ctx.fillStyle = theme.accent;
        ctx.fill();
        ctx.fillStyle = theme.accentText;
        ctx.font = `700 24px ${fontStack}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(getInitials(author.displayName || authorHandle), 132, 144);
      }

      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = fgPrimary;
      ctx.font = `700 30px ${fontStack}`;
      ctx.fillText(
        String(author.displayName || "Pengguna DuitKu").slice(0, 22),
        182,
        135
      );
      ctx.fillStyle = fgMuted;
      ctx.font = `600 23px ${fontStack}`;
      ctx.fillText(
        author.verifiedRole ? `${authorHandle} • Terverifikasi` : authorHandle,
        182,
        166
      );

      // Right template pill
      ctx.font = `700 22px ${fontStack}`;
      const pillW = Math.min(280, ctx.measureText(tplLabel.toUpperCase()).width + 48);
      drawRoundedRect(ctx, CANVAS_W - 104 - pillW, 117, pillW, 52, 26);
      ctx.fillStyle = theme.accent;
      ctx.fill();
      ctx.fillStyle = theme.accentText;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(tplLabel.toUpperCase(), CANVAS_W - 104 - pillW / 2, 143);
      ctx.restore();
    }

    // 3. Template-Specific Body Content (optically balanced when header/watermark toggled off)
    const bodyOffsetY = isPhoto
      ? !showWatermark
        ? 44
        : 0
      : showProfileHeader && showWatermark
      ? 0
      : !showProfileHeader && showWatermark
      ? -36
      : showProfileHeader && !showWatermark
      ? 24
      : 14;

    ctx.save();
    if (bodyOffsetY !== 0) {
      ctx.translate(0, bodyOffsetY);
    }
    if (templateType === "EXPENSE_RECAP") {
      drawRoundedRect(ctx, 76, 260, CANVAS_W - 152, 1380, 56);
      ctx.fillStyle = theme.cardBg;
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = theme.cardBorder;
      ctx.stroke();

      // Period label badge
      ctx.fillStyle = theme.accent;
      ctx.font = `700 26px ${fontStack}`;
      ctx.textAlign = "left";
      ctx.fillText(
        String(payload.periodLabel || "Rekap Pengeluaran").toUpperCase(),
        136,
        348
      );

      ctx.fillStyle = fgMuted;
      ctx.font = `600 28px ${fontStack}`;
      ctx.fillText("Total Pengeluaran Tercatat", 136, 418);

      // Giant Total Display
      const totalStr =
        payload.displayMode === "PERCENT_ONLY"
          ? "Rp ••••••••"
          : String(payload.totalDisplay || "Rp 0");
      ctx.fillStyle = fgPrimary;
      ctx.font = `800 84px ${fontStack}`;
      ctx.fillText(totalStr.slice(0, 18), 136, 514);

      // Tx count chip
      const txCount = Number(payload.txCount || 0);
      const countText = `${txCount} Transaksi Pengeluaran${
        payload.displayMode === "PERCENT_ONLY" ? " • Mode Privasi Persentase" : ""
      }`;
      drawRoundedRect(ctx, 136, 558, Math.min(780, countText.length * 16 + 56), 56, 28);
      ctx.fillStyle = theme.barTrack;
      ctx.fill();
      ctx.fillStyle = fgSecondary;
      ctx.font = `700 24px ${fontStack}`;
      ctx.fillText(countText, 164, 594);

      // Divider
      ctx.fillStyle = theme.cardBorder;
      ctx.fillRect(136, 660, CANVAS_W - 272, 2);

      ctx.fillStyle = fgPrimary;
      ctx.font = `700 32px ${fontStack}`;
      ctx.fillText("Distribusi Kategori Teratas", 136, 728);

      const cats = Array.isArray(payload.topCategories) ? payload.topCategories.slice(0, 4) : [];
      if (!cats.length) {
        ctx.fillStyle = fgMuted;
        ctx.font = `500 30px ${fontStack}`;
        ctx.fillText("Belum ada transaksi pengeluaran pada periode ini.", 136, 820);
      } else {
        let cy = 795;
        for (const cat of cats) {
          ctx.fillStyle = fgPrimary;
          ctx.font = `700 31px ${fontStack}`;
          ctx.textAlign = "left";
          ctx.fillText(String(cat.name || "Kategori").slice(0, 24), 136, cy);

          ctx.fillStyle = fgSecondary;
          ctx.font = `700 30px ${fontStack}`;
          ctx.textAlign = "right";
          const rightLabel =
            payload.displayMode === "PERCENT_ONLY"
              ? `${cat.pct}%`
              : `${cat.amountDisplay || ""} (${cat.pct}%)`;
          ctx.fillText(rightLabel, CANVAS_W - 136, cy);

          // Progress bar track & fill
          const barW = CANVAS_W - 272;
          drawRoundedRect(ctx, 136, cy + 24, barW, 24, 12);
          ctx.fillStyle = theme.barTrack;
          ctx.fill();

          const fillW = Math.max(24, Math.round((Math.min(100, Math.max(0, Number(cat.pct) || 0)) / 100) * barW));
          drawRoundedRect(ctx, 136, cy + 24, fillW, 24, 12);
          ctx.fillStyle = theme.accent;
          ctx.fill();

          cy += 136;
        }
      }

      if (payload.caption) {
        ctx.textAlign = "left";
        ctx.fillStyle = fgSecondary;
        ctx.font = `600 32px ${fontStack}`;
        const capLines = wrapCanvasText(ctx, `"${payload.caption}"`, CANVAS_W - 272, 3);
        let capY = 1435;
        for (const ln of capLines) {
          ctx.fillText(ln, 136, capY);
          capY += 44;
        }
      }
    } else if (templateType === "QUOTE") {
      drawRoundedRect(ctx, 84, 340, CANVAS_W - 168, 1200, 56);
      ctx.fillStyle = theme.cardBg;
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = theme.cardBorder;
      ctx.stroke();

      ctx.fillStyle = theme.accent;
      ctx.font = `800 180px Georgia, serif`;
      ctx.textAlign = "left";
      ctx.fillText("“", 140, 520);

      ctx.fillStyle = fgPrimary;
      ctx.font = `700 54px ${fontStack}`;
      const lines = wrapCanvasText(ctx, payload.quoteText || "", CANVAS_W - 296, 8);
      let y = 610;
      for (const ln of lines) {
        ctx.fillText(ln, 148, y);
        y += 76;
      }

      ctx.fillStyle = theme.accent;
      ctx.font = `700 34px ${fontStack}`;
      ctx.fillText(`— ${String(payload.authorName || author.displayName || "Anonim")}`, 148, Math.min(1380, y + 60));

      if (payload.caption) {
        ctx.fillStyle = fgMuted;
        ctx.font = `500 28px ${fontStack}`;
        ctx.fillText(String(payload.caption).slice(0, 75), 148, 1470);
      }
    } else if (templateType === "TEXT_STATUS") {
      drawRoundedRect(ctx, 84, 360, CANVAS_W - 168, 1160, 56);
      ctx.fillStyle = theme.cardBg;
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = theme.cardBorder;
      ctx.stroke();

      ctx.textAlign = "center";
      if (payload.headline) {
        ctx.fillStyle = theme.accent;
        ctx.font = `800 34px ${fontStack}`;
        ctx.fillText(String(payload.headline).toUpperCase(), CANVAS_W / 2, 490);
      }

      const txt = String(payload.bodyText || "");
      const fontSize = txt.length > 160 ? 48 : txt.length > 80 ? 58 : 70;
      ctx.fillStyle = fgPrimary;
      ctx.font = `800 ${fontSize}px ${fontStack}`;
      const lines = wrapCanvasText(ctx, txt, CANVAS_W - 280, 9);
      const lineH = Math.round(fontSize * 1.38);
      let startY = 940 - ((lines.length - 1) * lineH) / 2;
      for (const ln of lines) {
        ctx.fillText(ln, CANVAS_W / 2, startY);
        startY += lineH;
      }
    } else if (templateType === "DAILY_ACTIVITY") {
      drawRoundedRect(ctx, 84, 380, CANVAS_W - 168, 1120, 56);
      ctx.fillStyle = theme.cardBg;
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = theme.cardBorder;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(CANVAS_W / 2, 560, 96, 0, Math.PI * 2);
      ctx.fillStyle = theme.accent;
      ctx.fill();

      ctx.fillStyle = theme.accentText;
      ctx.font = `800 42px ${fontStack}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("AKTIF", CANVAS_W / 2, 560);

      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = fgPrimary;
      ctx.font = `800 62px ${fontStack}`;
      const titleLines = wrapCanvasText(ctx, payload.activityTitle || "Aktivitas Hari Ini", CANVAS_W - 280, 3);
      let y = 760;
      for (const ln of titleLines) {
        ctx.fillText(ln, CANVAS_W / 2, y);
        y += 82;
      }

      if (payload.activityNote) {
        ctx.fillStyle = fgSecondary;
        ctx.font = `500 38px ${fontStack}`;
        const noteLines = wrapCanvasText(ctx, payload.activityNote, CANVAS_W - 290, 5);
        y += 28;
        for (const ln of noteLines) {
          ctx.fillText(ln, CANVAS_W / 2, y);
          y += 56;
        }
      }

      if (payload.locationOrTime) {
        const tag = `📍 ${payload.locationOrTime}`;
        ctx.font = `700 30px ${fontStack}`;
        const tw = Math.min(760, ctx.measureText(tag).width + 80);
        drawRoundedRect(ctx, (CANVAS_W - tw) / 2, 1340, tw, 72, 36);
        ctx.fillStyle = theme.barTrack;
        ctx.fill();
        ctx.fillStyle = theme.accent;
        ctx.fillText(tag, CANVAS_W / 2, 1386);
      }
    } else if (templateType === "MUSIC_CARD") {
      drawRoundedRect(ctx, 84, 340, CANVAS_W - 168, 1220, 56);
      ctx.fillStyle = theme.cardBg;
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = theme.cardBorder;
      ctx.stroke();

      // Vinyl Record Graphic
      const cx = CANVAS_W / 2;
      const cy = 640;
      ctx.beginPath();
      ctx.arc(cx, cy, 190, 0, Math.PI * 2);
      ctx.fillStyle = "#090d16";
      ctx.fill();
      ctx.lineWidth = 6;
      ctx.strokeStyle = theme.accent;
      ctx.stroke();

      for (const r of [145, 110]) {
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.lineWidth = 2;
        ctx.strokeStyle = "rgba(255,255,255,0.16)";
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(cx, cy, 62, 0, Math.PI * 2);
      ctx.fillStyle = theme.accent;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(cx, cy, 16, 0, Math.PI * 2);
      ctx.fillStyle = "#090d16";
      ctx.fill();

      ctx.textAlign = "center";
      ctx.fillStyle = theme.accent;
      ctx.font = `700 28px ${fontStack}`;
      ctx.fillText(`♫ ${String(payload.moodTag || "SEDANG DIDENGAR").toUpperCase()}`, cx, 910);

      ctx.fillStyle = fgPrimary;
      ctx.font = `800 58px ${fontStack}`;
      const trackLines = wrapCanvasText(ctx, payload.trackTitle || "Judul Lagu", CANVAS_W - 280, 2);
      let y = 995;
      for (const ln of trackLines) {
        ctx.fillText(ln, cx, y);
        y += 72;
      }

      ctx.fillStyle = fgSecondary;
      ctx.font = `600 38px ${fontStack}`;
      ctx.fillText(String(payload.artistName || "Artis").slice(0, 42), cx, y + 18);

      if (payload.lyricSnippet) {
        ctx.fillStyle = fgMuted;
        ctx.font = `italic 500 34px ${fontStack}`;
        const lyr = wrapCanvasText(ctx, `“${payload.lyricSnippet}”`, CANVAS_W - 300, 3);
        let ly = y + 120;
        for (const ln of lyr) {
          ctx.fillText(ln, cx, ly);
          ly += 50;
        }
      }
    } else if (templateType === "PROFILE_CARD") {
      drawRoundedRect(ctx, 84, 340, CANVAS_W - 168, 1220, 56);
      ctx.fillStyle = theme.cardBg;
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = theme.cardBorder;
      ctx.stroke();

      const cx = CANVAS_W / 2;
      const cy = 590;
      const avatarImg = author.avatarUrl ? await loadCorsSafeImage(author.avatarUrl) : null;

      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, 138, 0, Math.PI * 2);
      ctx.closePath();
      if (avatarImg) {
        ctx.clip();
        drawCoverImage(ctx, avatarImg, cx - 138, cy - 138, 276, 276);
      } else {
        ctx.fillStyle = theme.accent;
        ctx.fill();
        ctx.fillStyle = theme.accentText;
        ctx.font = `800 92px ${fontStack}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(getInitials(payload.displayName || author.displayName), cx, cy);
      }
      ctx.restore();

      ctx.beginPath();
      ctx.arc(cx, cy, 142, 0, Math.PI * 2);
      ctx.lineWidth = 6;
      ctx.strokeStyle = theme.accent;
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.fillStyle = fgPrimary;
      ctx.font = `800 58px ${fontStack}`;
      ctx.fillText(String(payload.displayName || author.displayName || "Pengguna").slice(0, 26), cx, 825);

      const handleBoxText = `@${payload.username || author.username || "duitku"}`;
      ctx.font = `800 42px ${fontStack}`;
      const hw = Math.min(760, ctx.measureText(handleBoxText).width + 96);
      drawRoundedRect(ctx, (CANVAS_W - hw) / 2, 875, hw, 84, 42);
      ctx.fillStyle = theme.accent;
      ctx.fill();
      ctx.fillStyle = theme.accentText;
      ctx.fillText(handleBoxText, cx, 932);

      if (payload.bio) {
        ctx.fillStyle = fgSecondary;
        ctx.font = `500 34px ${fontStack}`;
        const bioLines = wrapCanvasText(ctx, payload.bio, CANVAS_W - 280, 4);
        let by = 1055;
        for (const ln of bioLines) {
          ctx.fillText(ln, cx, by);
          by += 50;
        }
      }

      ctx.fillStyle = fgMuted;
      ctx.font = `600 30px ${fontStack}`;
      const invLines = wrapCanvasText(
        ctx,
        payload.inviteText || "Cari username di atas pada Jejaring Sosial Privat & Chat E2EE DuitKu",
        CANVAS_W - 280,
        2
      );
      let iy = 1390;
      for (const ln of invLines) {
        ctx.fillText(ln, cx, iy);
        iy += 44;
      }
    } else if (templateType === "ANNOUNCEMENT") {
      drawRoundedRect(ctx, 84, 340, CANVAS_W - 168, 1220, 56);
      ctx.fillStyle = theme.cardBg;
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = theme.cardBorder;
      ctx.stroke();

      const badge = String(payload.badgeLabel || "PENGUMUMAN").toUpperCase();
      ctx.font = `800 28px ${fontStack}`;
      const bw = Math.min(640, ctx.measureText(badge).width + 72);
      drawRoundedRect(ctx, 148, 420, bw, 64, 32);
      ctx.fillStyle = theme.accent;
      ctx.fill();
      ctx.fillStyle = theme.accentText;
      ctx.textAlign = "center";
      ctx.fillText(badge, 148 + bw / 2, 462);

      ctx.textAlign = "left";
      ctx.fillStyle = fgPrimary;
      ctx.font = `800 58px ${fontStack}`;
      const tLines = wrapCanvasText(ctx, payload.title || "Pengumuman", CANVAS_W - 296, 3);
      let y = 580;
      for (const ln of tLines) {
        ctx.fillText(ln, 148, y);
        y += 74;
      }

      ctx.fillStyle = theme.cardBorder;
      ctx.fillRect(148, y + 8, CANVAS_W - 296, 3);

      ctx.fillStyle = fgSecondary;
      ctx.font = `500 38px ${fontStack}`;
      const bLines = wrapCanvasText(ctx, payload.bodyText || "", CANVAS_W - 296, 8);
      y += 84;
      for (const ln of bLines) {
        ctx.fillText(ln, 148, y);
        y += 58;
      }

      if (payload.footerNote) {
        ctx.fillStyle = theme.accent;
        ctx.font = `700 30px ${fontStack}`;
        ctx.fillText(String(payload.footerNote).slice(0, 64), 148, 1475);
      }
    } else if (templateType === "PHOTO_STORY") {
      if (!photoSrc) {
        drawRoundedRect(ctx, 84, 420, CANVAS_W - 168, 920, 56);
        ctx.fillStyle = theme.cardBg;
        ctx.fill();
        ctx.fillStyle = fgMuted;
        ctx.font = `700 38px ${fontStack}`;
        ctx.textAlign = "center";
        ctx.fillText("Pilih foto latar untuk Story Foto", CANVAS_W / 2, 880);
      }

      if (payload.headline || payload.caption) {
        drawRoundedRect(ctx, 76, 1340, CANVAS_W - 152, 320, 44);
        ctx.fillStyle = "rgba(10, 15, 22, 0.62)";
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = "rgba(255,255,255,0.2)";
        ctx.stroke();

        ctx.textAlign = "left";
        let py = 1420;
        if (payload.headline) {
          ctx.fillStyle = theme.accent;
          ctx.font = `800 38px ${fontStack}`;
          ctx.fillText(String(payload.headline).slice(0, 44), 124, py);
          py += 58;
        }
        if (payload.caption) {
          ctx.fillStyle = "#ffffff";
          ctx.font = `500 33px ${fontStack}`;
          const cLines = wrapCanvasText(ctx, payload.caption, CANVAS_W - 248, 3);
          for (const ln of cLines) {
            ctx.fillText(ln, 124, py);
            py += 46;
          }
        }
      }
    }
    ctx.restore();

    // 4. Crisp Footer Brand Watermark — Optional Toggle
    if (showWatermark) {
      ctx.save();
      ctx.textAlign = "center";
      ctx.fillStyle = fgMuted;
      ctx.font = `700 26px ${fontStack}`;
      ctx.fillText("DuitKu • Pencatat Keuangan & Jejaring Privat E2EE", CANVAS_W / 2, 1824);
      ctx.restore();
    }

    return canvas;
  }

  function canvasToBlob(canvas, mimeType = "image/png", quality = 0.92) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(new Error("Gagal mengekspor kartu Story ke gambar."));
            return;
          }
          resolve(blob);
        },
        mimeType,
        quality
      );
    });
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("Gagal membaca data gambar kartu."));
      reader.readAsDataURL(blob);
    });
  }

  /**
   * Compresses a user-selected photo for `PHOTO_STORY` (max 1280px, strips EXIF/GPS, JPEG 0.84).
   */
  async function compressStoryPhotoFile(file) {
    if (!file) throw new Error("Pilih file foto terlebih dahulu.");
    const mime = String(file.type || "").toLowerCase();
    if (!["image/jpeg", "image/png", "image/webp"].includes(mime)) {
      throw new Error("Format foto harus JPG, PNG, atau WebP.");
    }

    const objUrl = URL.createObjectURL(file);
    let img;
    try {
      img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("File gambar rusak atau tidak dapat dibaca."));
        el.src = objUrl;
      });
    } finally {
      URL.revokeObjectURL(objUrl);
    }

    const natW = img.naturalWidth || img.width || 1080;
    const natH = img.naturalHeight || img.height || 1440;
    const longest = Math.max(natW, natH);
    const ratio = longest > MAX_STORY_PHOTO_DIM ? MAX_STORY_PHOTO_DIM / longest : 1;
    const outW = Math.max(1, Math.round(natW * ratio));
    const outH = Math.max(1, Math.round(natH * ratio));

    const c = document.createElement("canvas");
    c.width = outW;
    c.height = outH;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(img, 0, 0, outW, outH);

    const blob = await canvasToBlob(c, "image/jpeg", 0.84);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.byteLength > MAX_STORY_PHOTO_BYTES) {
      throw new Error("Ukuran foto setelah kompresi masih di atas 4 MB.");
    }

    return {
      blob,
      bytes,
      byteLength: bytes.byteLength,
      mimeType: "image/jpeg",
      width: outW,
      height: outH,
      previewUrl: URL.createObjectURL(blob)
    };
  }

  function buildShareCaption(spec = {}) {
    const t = String(spec.templateType || "").toUpperCase();
    const p = spec.payload || {};
    if (t === "EXPENSE_RECAP") {
      const totalPart =
        p.displayMode === "PERCENT_ONLY" ? `${p.txCount || 0} transaksi` : `${p.totalDisplay || "Rp 0"}`;
      return `Rekap Pengeluaran DuitKu (${p.periodLabel || "Periode Ini"}): ${totalPart}${
        p.caption ? ` — "${p.caption}"` : ""
      }`;
    }
    if (t === "QUOTE") {
      return `"${p.quoteText || ""}" — ${p.authorName || "DuitKu"}`;
    }
    if (t === "PROFILE_CARD") {
      return p.inviteText || `Temukan saya (@${p.username || ""}) di DuitKu!`;
    }
    return p.caption || p.bodyText || p.title || p.activityTitle || "Dibagikan dari DuitKu";
  }

  function triggerBlobDownload(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 20000);
  }

  /**
   * Exports `1080x1920` PNG card & shares/saves via:
   *  1. Cordova Native Android `DuitKuNativeShare.saveFile` (`Download/DuitKu/`) or `shareImage` (WhatsApp)
   *  2. Mobile Browser Web Share API Level 2 (`navigator.share({ files: [pngFile] })`)
   *  3. Desktop Fallback: Copies PNG to Clipboard (`Ctrl+V` in WhatsApp Web) + Downloads PNG + `wa.me`
   */
  async function exportAndShareStoryCard({ storySpec, mode = "whatsapp" } = {}) {
    const offscreen = document.createElement("canvas");
    await renderStoryToCanvas(offscreen, storySpec);
    const pngBlob = await canvasToBlob(offscreen, "image/png");
    const fileName = `duitku-kartu-${Date.now()}.png`;
    const caption = buildShareCaption(storySpec);

    if (mode === "download") {
      if (
        global.DuitKuNativeShare &&
        typeof global.DuitKuNativeShare.saveFile === "function"
      ) {
        const base64Data = await blobToBase64(pngBlob);
        const savedRes = await global.DuitKuNativeShare.saveFile({
          base64Data,
          fileName,
          mimeType: "image/png"
        });
        return {
          method: "cordova_downloads",
          fileName: savedRes?.fileName || fileName,
          displayPath: savedRes?.displayPath || `Download/DuitKu/${fileName}`
        };
      }
      triggerBlobDownload(pngBlob, fileName);
      return { method: "download", fileName };
    }

    // 1. Cordova Android Native Plugin (`cordova-plugin-duitku-share`)
    if (
      global.DuitKuNativeShare &&
      typeof global.DuitKuNativeShare.shareImage === "function"
    ) {
      const base64Png = await blobToBase64(pngBlob);
      const nativeRes = await global.DuitKuNativeShare.shareImage({
        base64Png,
        caption,
        preferWhatsApp: mode === "whatsapp"
      });
      return {
        method: nativeRes?.directWhatsApp ? "cordova_whatsapp" : "cordova_chooser",
        fileName
      };
    }

    // 2. Mobile Browser Web Share API Level 2 with PNG File attachment
    if (
      typeof File === "function" &&
      global.navigator &&
      typeof global.navigator.canShare === "function" &&
      typeof global.navigator.share === "function"
    ) {
      const pngFile = new File([pngBlob], fileName, { type: "image/png" });
      if (global.navigator.canShare({ files: [pngFile] })) {
        await global.navigator.share({
          files: [pngFile],
          title: "Kartu DuitKu",
          text: caption
        });
        return { method: "web_share_files", fileName };
      }
    }

    // 3. Desktop Browser Fallback: Copy PNG to Clipboard + Save PNG + Open WhatsApp Web
    let copiedToClipboard = false;
    if (
      global.navigator &&
      global.navigator.clipboard &&
      typeof global.navigator.clipboard.write === "function" &&
      typeof global.ClipboardItem === "function"
    ) {
      try {
        await global.navigator.clipboard.write([
          new global.ClipboardItem({ "image/png": pngBlob })
        ]);
        copiedToClipboard = true;
      } catch (_) {
        copiedToClipboard = false;
      }
    }

    triggerBlobDownload(pngBlob, fileName);

    if (mode === "whatsapp" && typeof global.open === "function") {
      const waUrl = `https://wa.me/?text=${encodeURIComponent(caption)}`;
      global.open(waUrl, "_blank", "noopener,noreferrer");
    }

    return {
      method: mode === "whatsapp" ? "desktop_whatsapp" : "download",
      copiedToClipboard,
      fileName
    };
  }

  return {
    CANVAS_W,
    CANVAS_H,
    THEMES,
    TEMPLATE_LABELS,
    formatRupiah,
    computeExpenseRecap,
    renderStoryToCanvas,
    evictCachedImage,
    compressStoryPhotoFile,
    buildShareCaption,
    exportAndShareStoryCard
  };
});
