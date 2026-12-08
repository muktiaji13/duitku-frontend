/**
 * DuitKu Phase 4 — Client-Side E2EE Media Compression & Cryptography Engine
 * - Strips EXIF/GPS metadata & compresses images via <canvas> (max 1600px)
 * - Generates 320px encrypted thumbnails for images & video poster frames
 * - Encrypts/decrypts binary payloads with fresh 256-bit AES-256-GCM keys & room-bound AAD
 * - Uploads ciphertexts directly to Storage via XHR PUT (with live progress & abort)
 * - Downloads ciphertexts directly from Supabase Storage via RLS JWT (0 hits to Vercel!)
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(root || globalThis);
  } else {
    root.DuitKuE2EEMedia = factory(root);
  }
})(typeof globalThis !== "undefined" ? globalThis : typeof window !== "undefined" ? window : this, function (global) {
  "use strict";

  const MAX_IMAGE_DIMENSION = 1600;
  const THUMB_MAX_DIMENSION = 320;
  const MAX_IMAGE_ENCRYPTED_BYTES = 8 * 1024 * 1024; // 8 MB
  const MAX_VIDEO_ENCRYPTED_BYTES = 20 * 1024 * 1024; // 20 MB
  const AES_GCM_TAG_BYTES = 16;

  const SUPPORTED_IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
  const SUPPORTED_VIDEO_MIMES = new Set(["video/mp4", "video/webm"]);

  function getWebCrypto() {
    if (global.crypto && global.crypto.subtle) return global.crypto;
    if (typeof require === "function") {
      const nodeCrypto = require("crypto");
      if (nodeCrypto.webcrypto) return nodeCrypto.webcrypto;
    }
    throw new Error("WebCrypto API tidak tersedia pada perangkat ini.");
  }

  function toBase64Url(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (typeof Buffer !== "undefined") {
      return Buffer.from(u8)
        .toString("base64")
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
    }
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < u8.length; i += chunk) {
      bin += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
    }
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function fromBase64Url(b64url) {
    const clean = String(b64url || "")
      .trim()
      .replace(/-/g, "+")
      .replace(/_/g, "/");
    const pad = "=".repeat((4 - (clean.length % 4)) % 4);
    if (typeof Buffer !== "undefined") {
      return new Uint8Array(Buffer.from(clean + pad, "base64"));
    }
    const bin = atob(clean + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }

  async function sha256Hex(bytes) {
    const wc = getWebCrypto();
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const digest = await wc.subtle.digest("SHA-256", u8);
    const arr = new Uint8Array(digest);
    let hex = "";
    for (let i = 0; i < arr.length; i++) {
      hex += arr[i].toString(16).padStart(2, "0");
    }
    return hex;
  }

  function predictEncryptedByteLength(plainByteLength) {
    const n = Number(plainByteLength);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.floor(n) + AES_GCM_TAG_BYTES;
  }

  function buildMediaAad(convUuid, mediaUuid, role = "main") {
    const c = String(convUuid || "").trim().toLowerCase();
    const m = String(mediaUuid || "").trim().toLowerCase();
    const r = role === "thumb" ? "thumb" : "main";
    return new TextEncoder().encode(`duitku-media-v1|${c}|${m}|${r}`);
  }

  async function encryptBytesAesGcm(plainBytes, { convUuid, mediaUuid, role = "main" } = {}) {
    const wc = getWebCrypto();
    const u8 = plainBytes instanceof Uint8Array ? plainBytes : new Uint8Array(plainBytes);
    if (!u8.byteLength) {
      throw new Error("Data media kosong tidak dapat dienkripsi.");
    }

    const keyBytes = wc.getRandomValues(new Uint8Array(32));
    const ivBytes = wc.getRandomValues(new Uint8Array(12));
    const aadBytes = buildMediaAad(convUuid, mediaUuid, role);

    const cryptoKey = await wc.subtle.importKey(
      "raw",
      keyBytes,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt"]
    );

    const cipherBuf = await wc.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: ivBytes,
        additionalData: aadBytes,
        tagLength: 128
      },
      cryptoKey,
      u8
    );

    const cipherBytes = new Uint8Array(cipherBuf);
    const hashHex = await sha256Hex(cipherBytes);

    return {
      cipherBytes,
      byteLength: cipherBytes.byteLength,
      keyB64Url: toBase64Url(keyBytes),
      ivB64Url: toBase64Url(ivBytes),
      sha256Hex: hashHex
    };
  }

  async function decryptBytesAesGcm(
    cipherBytes,
    { keyB64Url, ivB64Url, expectedSha256Hex = null, convUuid, mediaUuid, role = "main" } = {}
  ) {
    const wc = getWebCrypto();
    const u8 = cipherBytes instanceof Uint8Array ? cipherBytes : new Uint8Array(cipherBytes);
    if (u8.byteLength <= AES_GCM_TAG_BYTES) {
      throw new Error("Ciphertext media tidak valid atau terpotong.");
    }

    if (expectedSha256Hex) {
      const actualHex = await sha256Hex(u8);
      if (actualHex !== String(expectedSha256Hex).trim().toLowerCase()) {
        throw new Error("Verifikasi integritas SHA-256 media gagal (data rusak atau dimodifikasi).");
      }
    }

    const keyBytes = fromBase64Url(keyB64Url);
    const ivBytes = fromBase64Url(ivB64Url);
    if (keyBytes.byteLength !== 32 || ivBytes.byteLength !== 12) {
      throw new Error("Parameter kunci atau IV AES-256-GCM tidak valid.");
    }

    const aadBytes = buildMediaAad(convUuid, mediaUuid, role);
    const cryptoKey = await wc.subtle.importKey(
      "raw",
      keyBytes,
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt"]
    );

    let plainBuf;
    try {
      plainBuf = await wc.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: ivBytes,
          additionalData: aadBytes,
          tagLength: 128
        },
        cryptoKey,
        u8
      );
    } catch (_) {
      throw new Error("Autentikasi kriptografi AES-256-GCM gagal (AAD atau kunci tidak cocok).");
    }

    return new Uint8Array(plainBuf);
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function computeScaledSize(srcW, srcH, maxEdge) {
    const w = Math.max(1, Number(srcW) || 1);
    const h = Math.max(1, Number(srcH) || 1);
    const longest = Math.max(w, h);
    if (longest <= maxEdge) {
      return { width: Math.round(w), height: Math.round(h) };
    }
    const ratio = maxEdge / longest;
    return {
      width: Math.max(1, Math.round(w * ratio)),
      height: Math.max(1, Math.round(h * ratio))
    };
  }

  function canvasToBlobAsync(canvas, mimeType, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(new Error("Gagal mengompresi gambar pada perangkat."));
            return;
          }
          resolve(blob);
        },
        mimeType,
        quality
      );
    });
  }

  function loadImageElement(file) {
    return new Promise((resolve, reject) => {
      const objUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(objUrl);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(objUrl);
        reject(new Error("File gambar rusak atau tidak dapat dibaca browser."));
      };
      img.src = objUrl;
    });
  }

  async function prepareImageFile(file) {
    const img = await loadImageElement(file);
    const natW = img.naturalWidth || img.width || 800;
    const natH = img.naturalHeight || img.height || 600;

    // 1. Main compressed image (max 1600px, EXIF/GPS metadata automatically stripped via canvas!)
    const mainDim = computeScaledSize(natW, natH, MAX_IMAGE_DIMENSION);
    const mainCanvas = document.createElement("canvas");
    mainCanvas.width = mainDim.width;
    mainCanvas.height = mainDim.height;
    const mainCtx = mainCanvas.getContext("2d");
    if (file.type === "image/jpeg") {
      mainCtx.fillStyle = "#ffffff";
      mainCtx.fillRect(0, 0, mainDim.width, mainDim.height);
    }
    mainCtx.drawImage(img, 0, 0, mainDim.width, mainDim.height);

    const outMime = file.type === "image/png" && file.size < 450 * 1024 ? "image/png" : "image/jpeg";
    const mainBlob = await canvasToBlobAsync(mainCanvas, outMime, 0.82);
    const mainBytes = new Uint8Array(await mainBlob.arrayBuffer());

    const predictedMainEnc = predictEncryptedByteLength(mainBytes.byteLength);
    if (predictedMainEnc > MAX_IMAGE_ENCRYPTED_BYTES) {
      throw new Error("Ukuran foto setelah kompresi masih melebihi batas maksimal 8 MB.");
    }

    // 2. Lightweight 320px encrypted thumbnail
    const thumbDim = computeScaledSize(natW, natH, THUMB_MAX_DIMENSION);
    const thumbCanvas = document.createElement("canvas");
    thumbCanvas.width = thumbDim.width;
    thumbCanvas.height = thumbDim.height;
    const thumbCtx = thumbCanvas.getContext("2d");
    thumbCtx.fillStyle = "#ffffff";
    thumbCtx.fillRect(0, 0, thumbDim.width, thumbDim.height);
    thumbCtx.drawImage(img, 0, 0, thumbDim.width, thumbDim.height);

    const thumbBlob = await canvasToBlobAsync(thumbCanvas, "image/jpeg", 0.72);
    const thumbBytes = new Uint8Array(await thumbBlob.arrayBuffer());
    const previewUrl = URL.createObjectURL(thumbBlob);

    return {
      kind: "image",
      mimeType: outMime,
      fileName: file.name || "foto.jpg",
      originalSize: file.size,
      compressedSize: mainBytes.byteLength,
      mainBytes,
      thumbBytes,
      previewUrl,
      width: mainDim.width,
      height: mainDim.height,
      durationSec: null
    };
  }

  function extractVideoMetaAndThumb(file) {
    return new Promise((resolve) => {
      const objUrl = URL.createObjectURL(file);
      const video = document.createElement("video");
      video.preload = "metadata";
      video.muted = true;
      video.playsInline = true;

      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          video.removeAttribute("src");
          video.load();
        } catch (_) {}
        URL.revokeObjectURL(objUrl);
        resolve(result);
      };

      const timer = setTimeout(() => {
        finish({
          width: video.videoWidth || 640,
          height: video.videoHeight || 360,
          durationSec: Number.isFinite(video.duration) ? Math.round(video.duration) : null,
          thumbBytes: null,
          previewUrl: null
        });
      }, 3500);

      video.onerror = () => {
        finish({
          width: 640,
          height: 360,
          durationSec: null,
          thumbBytes: null,
          previewUrl: null
        });
      };

      video.onloadedmetadata = () => {
        const targetTime =
          Number.isFinite(video.duration) && video.duration > 0.1
            ? Math.min(0.25, video.duration / 2)
            : 0;
        try {
          video.currentTime = targetTime;
        } catch (_) {
          captureFrame();
        }
      };

      const captureFrame = async () => {
        try {
          const vw = video.videoWidth || 640;
          const vh = video.videoHeight || 360;
          const dim = computeScaledSize(vw, vh, THUMB_MAX_DIMENSION);
          const canvas = document.createElement("canvas");
          canvas.width = dim.width;
          canvas.height = dim.height;
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#0f172a";
          ctx.fillRect(0, 0, dim.width, dim.height);
          ctx.drawImage(video, 0, 0, dim.width, dim.height);
          const blob = await canvasToBlobAsync(canvas, "image/jpeg", 0.72);
          const thumbBytes = new Uint8Array(await blob.arrayBuffer());
          const previewUrl = URL.createObjectURL(blob);
          finish({
            width: vw,
            height: vh,
            durationSec: Number.isFinite(video.duration) ? Math.max(1, Math.round(video.duration)) : null,
            thumbBytes,
            previewUrl
          });
        } catch (_) {
          finish({
            width: video.videoWidth || 640,
            height: video.videoHeight || 360,
            durationSec: Number.isFinite(video.duration) ? Math.round(video.duration) : null,
            thumbBytes: null,
            previewUrl: null
          });
        }
      };

      video.onseeked = captureFrame;
      video.src = objUrl;
    });
  }

  async function prepareVideoFile(file) {
    const predictedEnc = predictEncryptedByteLength(file.size);
    if (predictedEnc > MAX_VIDEO_ENCRYPTED_BYTES) {
      throw new Error("Ukuran video melebihi batas maksimal 20 MB.");
    }

    const mainBytes = new Uint8Array(await file.arrayBuffer());
    const meta = await extractVideoMetaAndThumb(file);

    return {
      kind: "video",
      mimeType: file.type,
      fileName: file.name || "video.mp4",
      originalSize: file.size,
      compressedSize: mainBytes.byteLength,
      mainBytes,
      thumbBytes: meta.thumbBytes,
      previewUrl: meta.previewUrl,
      width: meta.width,
      height: meta.height,
      durationSec: meta.durationSec
    };
  }

  async function prepareMediaFile(file) {
    if (!file) {
      throw new Error("Pilih file foto atau video terlebih dahulu.");
    }
    const mime = String(file.type || "").trim().toLowerCase();
    if (SUPPORTED_IMAGE_MIMES.has(mime)) {
      return prepareImageFile(file);
    }
    if (SUPPORTED_VIDEO_MIMES.has(mime)) {
      return prepareVideoFile(file);
    }
    throw new Error(
      "Format file tidak didukung. Gunakan foto (JPG, PNG, WebP) atau video (MP4, WebM)."
    );
  }

  /**
   * Uploads opaque ciphertext directly to Supabase Storage / S3 Signed Upload URL via XHR PUT.
   * Returns `{ promise, abort }` for live progress and user cancellation.
   */
  function uploadCiphertextPut(uploadUrl, cipherBytes, { onProgress } = {}) {
    if (
      global.__DUITKU_TEST_MEDIA_TRANSPORT__ &&
      typeof global.__DUITKU_TEST_MEDIA_TRANSPORT__.uploadPut === "function"
    ) {
      return global.__DUITKU_TEST_MEDIA_TRANSPORT__.uploadPut(uploadUrl, cipherBytes, { onProgress });
    }

    const xhr = new XMLHttpRequest();
    let aborted = false;

    const promise = new Promise((resolve, reject) => {
      xhr.open("PUT", uploadUrl, true);
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      if (/\.supabase\.co\/storage\/v1\//i.test(uploadUrl)) {
        xhr.setRequestHeader("x-upsert", "false");
      }

      if (xhr.upload && typeof onProgress === "function") {
        xhr.upload.onprogress = (ev) => {
          const total = ev.lengthComputable && ev.total > 0 ? ev.total : cipherBytes.byteLength;
          const loaded = Math.min(total, ev.loaded || 0);
          const percent = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
          onProgress({ loaded, total, percent });
        };
      }

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          if (typeof onProgress === "function") {
            onProgress({
              loaded: cipherBytes.byteLength,
              total: cipherBytes.byteLength,
              percent: 100
            });
          }
          resolve({ status: xhr.status });
          return;
        }
        reject(
          new Error(`Gagal mengunggah ciphertext ke penyimpanan objek (HTTP ${xhr.status}).`)
        );
      };

      xhr.onerror = () => {
        reject(new Error("Koneksi jaringan terputus saat mengunggah media terenkripsi."));
      };

      xhr.onabort = () => {
        const abortErr = new Error("Unggahan media dibatalkan.");
        abortErr.isAborted = true;
        reject(abortErr);
      };

      const blob = new Blob([cipherBytes], { type: "application/octet-stream" });
      xhr.send(blob);
    });

    return {
      promise,
      abort() {
        if (!aborted) {
          aborted = true;
          try {
            xhr.abort();
          } catch (_) {}
        }
      }
    };
  }

  function encodeObjectKeyPath(objectKey) {
    return String(objectKey || "")
      .split("/")
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join("/");
  }

  /**
   * Downloads ciphertext directly from Supabase Storage via Direct RLS (`0` Vercel hits!)
   * or via S3 presigned URL when `storageProvider === 's3'`.
   */
  async function downloadCiphertextDirect({
    storageProvider = "supabase",
    bucketName = "chat-media-e2ee",
    objectKey,
    supabaseSession = null,
    directDownloadUrl = null
  }) {
    if (
      global.__DUITKU_TEST_MEDIA_TRANSPORT__ &&
      typeof global.__DUITKU_TEST_MEDIA_TRANSPORT__.downloadGet === "function"
    ) {
      return global.__DUITKU_TEST_MEDIA_TRANSPORT__.downloadGet({
        storageProvider,
        bucketName,
        objectKey,
        supabaseSession,
        directDownloadUrl
      });
    }

    if (storageProvider === "s3" || directDownloadUrl) {
      if (!directDownloadUrl) {
        throw new Error("URL unduh media S3 tidak tersedia.");
      }
      const res = await fetch(directDownloadUrl, { method: "GET" });
      if (res.status === 404 || res.status === 410) {
        const err = new Error("Lampiran media telah dihapus atau kedaluwarsa.");
        err.isGone = true;
        throw err;
      }
      if (!res.ok) {
        throw new Error(`Gagal mengunduh media terenkripsi (HTTP ${res.status}).`);
      }
      return new Uint8Array(await res.arrayBuffer());
    }

    if (!supabaseSession || !supabaseSession.supabaseUrl || !supabaseSession.accessToken) {
      throw new Error("Sesi Supabase RLS belum siap untuk mengunduh media terenkripsi.");
    }

    const baseUrl = String(supabaseSession.supabaseUrl).replace(/\/+$/, "");
    const url = `${baseUrl}/storage/v1/object/authenticated/${encodeURIComponent(
      bucketName || "chat-media-e2ee"
    )}/${encodeObjectKeyPath(objectKey)}`;

    const res = await fetch(url, {
      method: "GET",
      headers: {
        apikey: supabaseSession.supabaseAnonKey || "",
        Authorization: `Bearer ${supabaseSession.accessToken}`
      }
    });

    if (res.status === 400 || res.status === 404) {
      const err = new Error("Lampiran media telah dihapus atau masa simpannya berakhir.");
      err.isGone = true;
      throw err;
    }
    if (!res.ok) {
      throw new Error(`Gagal mengunduh media dari Supabase Storage (HTTP ${res.status}).`);
    }

    return new Uint8Array(await res.arrayBuffer());
  }

  return {
    MAX_IMAGE_DIMENSION,
    THUMB_MAX_DIMENSION,
    MAX_IMAGE_ENCRYPTED_BYTES,
    MAX_VIDEO_ENCRYPTED_BYTES,
    toBase64Url,
    fromBase64Url,
    sha256Hex,
    predictEncryptedByteLength,
    buildMediaAad,
    encryptBytesAesGcm,
    decryptBytesAesGcm,
    formatBytes,
    prepareMediaFile,
    uploadCiphertextPut,
    downloadCiphertextDirect
  };
});
