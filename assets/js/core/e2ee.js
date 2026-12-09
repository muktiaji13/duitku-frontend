/* ============================================================================
 * DuitKu Multi-Device End-to-End Encryption (E2EE) Engine — Approach A
 * Pure W3C Web Cryptography API (ECDSA P-256, ECDH P-256 X3DH, HKDF-SHA256,
 * HMAC-SHA256 Forward-Secret Chain Ratchet, PBKDF2-SHA256 600k PIN Recovery,
 * AES-256-GCM) + Non-Extractable IndexedDB Key Wrapping Vault.
 * Zero private keys or plaintext messages ever leave the device or enter localStorage.
 * ============================================================================ */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(root);
  } else {
    root.DuitKuE2EE = factory(root);
  }
})(typeof globalThis !== "undefined" ? globalThis : window, function (globalScope) {
  "use strict";

  const IDB_DB_NAME = "duitku_e2ee_vault_v1";
  const IDB_VERSION = 1;
  const STORE_MASTER = "master_keys";
  const STORE_RECORDS = "vault_records";

  const OPK_BATCH_SIZE = 20;
  const OPK_LOW_WATERMARK = 5;
  const SPK_ROTATE_INTERVAL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
  const MAX_SKIPPED_MESSAGE_KEYS = 64;
  const PBKDF2_BACKUP_ITERATIONS = 600000;
  const SAFETY_NUMBER_ROUNDS = 1200;

  const textEncoder = new TextEncoder();
  const textDecoder = new TextDecoder();

  function getCrypto(overrideCrypto) {
    if (overrideCrypto && overrideCrypto.subtle) return overrideCrypto;
    if (globalScope && globalScope.crypto && globalScope.crypto.subtle) {
      return globalScope.crypto;
    }
    throw new Error("Web Cryptography API (crypto.subtle) tidak tersedia pada perangkat ini.");
  }

  function toUint8Array(buf) {
    if (buf instanceof Uint8Array) return buf;
    if (ArrayBuffer.isView(buf)) {
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    return new Uint8Array(buf);
  }

  function concatBytes(chunks) {
    let total = 0;
    for (let i = 0; i < chunks.length; i += 1) {
      total += chunks[i].byteLength;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < chunks.length; i += 1) {
      const c = toUint8Array(chunks[i]);
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  }

  function toBase64Url(bytesInput) {
    const bytes = toUint8Array(bytesInput);
    if (typeof Buffer !== "undefined") {
      return Buffer.from(bytes)
        .toString("base64")
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/g, "");
    }
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  function fromBase64Url(b64url) {
    const clean = String(b64url || "")
      .trim()
      .replace(/-/g, "+")
      .replace(/_/g, "/");
    const pad = (4 - (clean.length % 4)) % 4;
    const padded = clean + "=".repeat(pad);
    if (typeof Buffer !== "undefined") {
      return new Uint8Array(Buffer.from(padded, "base64"));
    }
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }

  function stripPublicEcJwk(jwk) {
    return {
      kty: "EC",
      crv: "P-256",
      x: String(jwk.x),
      y: String(jwk.y),
      ext: true
    };
  }

  function buildSpkSignedTranscript(deviceUuid, spkId, spkPubJwk) {
    return `duitku-spk-v1:${String(deviceUuid).toLowerCase()}:${Number(spkId)}:${spkPubJwk.x}:${spkPubJwk.y}`;
  }

  function buildMessageAad(convUuid, msgUuid, senderUuid, senderDeviceId) {
    return `${String(convUuid).toLowerCase()}|${String(msgUuid).toLowerCase()}|${String(senderUuid).toLowerCase()}|${String(senderDeviceId).toLowerCase()}`;
  }

  function buildWrapAad(convUuid, msgUuid, senderUuid, senderDeviceId, targetId, sessionId, counter) {
    return `duitku-wrap-v1|${String(convUuid).toLowerCase()}|${String(msgUuid).toLowerCase()}|${String(senderUuid).toLowerCase()}|${String(senderDeviceId).toLowerCase()}|${String(targetId).toLowerCase()}|${String(sessionId).toLowerCase()}|${Number(counter)}`;
  }

  function canonicalizeEnvelopesForSignature(envelopesObj) {
    const keys = Object.keys(envelopesObj || {}).sort();
    const parts = [];
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      const env = envelopesObj[k] || {};
      parts.push(
        `${k}:${env.kind || "ratchet"}:${env.sessionId || ""}:${env.counter !== undefined ? env.counter : ""}:${env.iv || ""}:${env.wrappedKey || ""}`
      );
    }
    return parts.join(";");
  }

  function detectDefaultDeviceInfo() {
    const isCordova = Boolean(globalScope && globalScope.cordova);
    if (isCordova) {
      return { platform: "android", deviceLabel: "Aplikasi Android DuitKu" };
    }
    const ua =
      typeof navigator !== "undefined" && navigator.userAgent ? navigator.userAgent : "";
    if (/Android/i.test(ua)) return { platform: "web", deviceLabel: "Browser Android" };
    if (/iPhone|iPad|iPod/i.test(ua)) return { platform: "ios", deviceLabel: "Browser iOS" };
    if (/Linux/i.test(ua)) return { platform: "desktop", deviceLabel: "Browser Desktop Linux" };
    if (/Win/i.test(ua)) return { platform: "desktop", deviceLabel: "Browser Desktop Windows" };
    if (/Mac/i.test(ua)) return { platform: "desktop", deviceLabel: "Browser Desktop macOS" };
    return { platform: "web", deviceLabel: "Perangkat Web DuitKu" };
  }

  /* ------------------------------------------------------------------------
   * Non-Extractable IndexedDB Vault Storage Adapter (with in-memory adapter
   * option strictly for isolated Node/unit tests — NEVER uses localStorage!)
   * ------------------------------------------------------------------------ */
  function createIndexedDbVaultStorage(cryptoApi) {
    let dbPromise = null;

    function openDb() {
      if (dbPromise) return dbPromise;
      if (typeof indexedDB === "undefined") {
        return Promise.reject(
          new Error("IndexedDB tidak tersedia untuk menyimpan brankas kunci E2EE.")
        );
      }
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(IDB_DB_NAME, IDB_VERSION);
        req.onupgradeneeded = function (ev) {
          const db = ev.target.result;
          if (!db.objectStoreNames.contains(STORE_MASTER)) {
            db.createObjectStore(STORE_MASTER);
          }
          if (!db.objectStoreNames.contains(STORE_RECORDS)) {
            db.createObjectStore(STORE_RECORDS);
          }
        };
        req.onsuccess = function () {
          resolve(req.result);
        };
        req.onerror = function () {
          dbPromise = null;
          reject(req.error || new Error("Gagal membuka IndexedDB E2EE."));
        };
      });
      return dbPromise;
    }

    async function idbGet(storeName, key) {
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, "readonly");
        const req = tx.objectStore(storeName).get(key);
        req.onsuccess = () => resolve(req.result === undefined ? null : req.result);
        req.onerror = () => reject(req.error);
      });
    }

    async function idbPut(storeName, key, val) {
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, "readwrite");
        tx.objectStore(storeName).put(val, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    }

    async function idbDelete(storeName, key) {
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, "readwrite");
        tx.objectStore(storeName).delete(key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    }

    const masterKeyMemCache = new Map();
    const recordMemCache = new Map();

    async function getOrCreateMasterKey(userUuid) {
      const mkId = `mk:${userUuid}`;
      if (masterKeyMemCache.has(mkId)) return masterKeyMemCache.get(mkId);
      const existing = await idbGet(STORE_MASTER, mkId);
      if (existing) {
        masterKeyMemCache.set(mkId, existing);
        return existing;
      }
      // Non-extractable AES-256-GCM Master Wrapping CryptoKey (`extractable: false`)
      const masterKey = await cryptoApi.subtle.generateKey(
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"]
      );
      await idbPut(STORE_MASTER, mkId, masterKey);
      masterKeyMemCache.set(mkId, masterKey);
      return masterKey;
    }

    return {
      async getEncryptedRecord(userUuid, recordKey) {
        const uid = String(userUuid).toLowerCase();
        const fullKey = `${uid}:${recordKey}`;
        if (recordMemCache.has(fullKey)) {
          return JSON.parse(recordMemCache.get(fullKey));
        }
        const stored = await idbGet(STORE_RECORDS, fullKey);
        if (!stored || !stored.iv || !stored.ct) return null;
        try {
          const masterKey = await getOrCreateMasterKey(uid);
          const aad = textEncoder.encode(`duitku-vault-v1:${fullKey}`);
          const ptBuf = await cryptoApi.subtle.decrypt(
            {
              name: "AES-GCM",
              iv: fromBase64Url(stored.iv),
              additionalData: aad
            },
            masterKey,
            fromBase64Url(stored.ct)
          );
          const jsonStr = textDecoder.decode(ptBuf);
          recordMemCache.set(fullKey, jsonStr);
          return JSON.parse(jsonStr);
        } catch (_) {
          return null;
        }
      },
      async putEncryptedRecord(userUuid, recordKey, dataObj) {
        const uid = String(userUuid).toLowerCase();
        const fullKey = `${uid}:${recordKey}`;
        const jsonStr = JSON.stringify(dataObj);
        recordMemCache.set(fullKey, jsonStr);
        const masterKey = await getOrCreateMasterKey(uid);
        const iv = cryptoApi.getRandomValues(new Uint8Array(12));
        const aad = textEncoder.encode(`duitku-vault-v1:${fullKey}`);
        const ptBytes = textEncoder.encode(jsonStr);
        const ctBuf = await cryptoApi.subtle.encrypt(
          {
            name: "AES-GCM",
            iv,
            additionalData: aad
          },
          masterKey,
          ptBytes
        );
        await idbPut(STORE_RECORDS, fullKey, {
          iv: toBase64Url(iv),
          ct: toBase64Url(ctBuf)
        });
      },
      async deleteEncryptedRecord(userUuid, recordKey) {
        const uid = String(userUuid).toLowerCase();
        const fullKey = `${uid}:${recordKey}`;
        recordMemCache.delete(fullKey);
        await idbDelete(STORE_RECORDS, fullKey);
      }
    };
  }

  function createMemoryVaultStorage(cryptoApi) {
    const masterMap = new Map();
    const recordMap = new Map();

    async function getOrCreateMasterKey(uid) {
      if (masterMap.has(uid)) return masterMap.get(uid);
      const mk = await cryptoApi.subtle.generateKey(
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"]
      );
      masterMap.set(uid, mk);
      return mk;
    }

    return {
      _rawRecords: recordMap,
      _rawMasterKeys: masterMap,
      async getEncryptedRecord(userUuid, recordKey) {
        const uid = String(userUuid).toLowerCase();
        const fullKey = `${uid}:${recordKey}`;
        const stored = recordMap.get(fullKey);
        if (!stored) return null;
        const mk = await getOrCreateMasterKey(uid);
        const aad = textEncoder.encode(`duitku-vault-v1:${fullKey}`);
        const ptBuf = await cryptoApi.subtle.decrypt(
          { name: "AES-GCM", iv: fromBase64Url(stored.iv), additionalData: aad },
          mk,
          fromBase64Url(stored.ct)
        );
        return JSON.parse(textDecoder.decode(ptBuf));
      },
      async putEncryptedRecord(userUuid, recordKey, dataObj) {
        const uid = String(userUuid).toLowerCase();
        const fullKey = `${uid}:${recordKey}`;
        const mk = await getOrCreateMasterKey(uid);
        const iv = cryptoApi.getRandomValues(new Uint8Array(12));
        const aad = textEncoder.encode(`duitku-vault-v1:${fullKey}`);
        const ctBuf = await cryptoApi.subtle.encrypt(
          { name: "AES-GCM", iv, additionalData: aad },
          mk,
          textEncoder.encode(JSON.stringify(dataObj))
        );
        recordMap.set(fullKey, { iv: toBase64Url(iv), ct: toBase64Url(ctBuf) });
      },
      async deleteEncryptedRecord(userUuid, recordKey) {
        const uid = String(userUuid).toLowerCase();
        recordMap.delete(`${uid}:${recordKey}`);
      }
    };
  }

  function createDefaultApiAdapter() {
    function getDuitKuApi() {
      if (!globalScope || !globalScope.DuitKu || !globalScope.DuitKu.api || !globalScope.DuitKu.api.chat) {
        throw new Error("DuitKu.api.chat belum siap.");
      }
      return globalScope.DuitKu.api.chat;
    }
    return {
      registerDevice: (payload) => getDuitKuApi().registerDevice(payload),
      replenishPreKeys: (deviceUuid, oneTimePreKeys) =>
        getDuitKuApi().replenishPreKeys(deviceUuid, oneTimePreKeys),
      getKeyBundles: (targetUuid, claimOpk) =>
        getDuitKuApi().getKeyBundles(targetUuid, claimOpk),
      putKeyBackup: (payload) => getDuitKuApi().putKeyBackup(payload),
      getKeyBackup: () => getDuitKuApi().getKeyBackup()
    };
  }

  /* ------------------------------------------------------------------------
   * Core E2EE Engine Factory
   * ------------------------------------------------------------------------ */
  function createE2eeEngine(options = {}) {
    const cryptoApi = getCrypto(options.crypto);
    const subtle = cryptoApi.subtle;
    const vault =
      options.vaultStorage ||
      (options.useMemoryVault
        ? createMemoryVaultStorage(cryptoApi)
        : createIndexedDbVaultStorage(cryptoApi));
    const api = options.apiAdapter || createDefaultApiAdapter();
    const defaultDevInfo = options.deviceInfo || detectDefaultDeviceInfo();
    const keyBundleCacheTtlMs = Math.max(0, Number(options.keyBundleCacheTtlMs) || 0);

    const initLocks = new Map();
    const initializedDevicesCache = new Map(); // userUuid -> { result, spkCreatedAt }
    const keyBundleCache = new Map(); // `${targetUuid}:${claimFlag}` -> { bundle, expiresAt }
    const keyBundleInflight = new Map();

    function invalidateKeyBundleCache(targetUuid = null) {
      if (!targetUuid) {
        keyBundleCache.clear();
        return;
      }
      const clean = String(targetUuid).trim().toLowerCase();
      keyBundleCache.delete(`${clean}:0`);
      keyBundleCache.delete(`${clean}:1`);
    }

    async function fetchKeyBundleCached(targetUuid, claimOpk = false) {
      const clean = String(targetUuid || "").trim().toLowerCase();
      const claimFlag = claimOpk ? "1" : "0";
      const cacheKey = `${clean}:${claimFlag}`;

      // When claimOpk is false (ratchet session already exists), serve from short-lived cache if enabled
      if (!claimOpk && keyBundleCacheTtlMs > 0) {
        const hit = keyBundleCache.get(`${clean}:0`) || keyBundleCache.get(`${clean}:1`);
        if (hit && hit.expiresAt > Date.now()) {
          return hit.bundle;
        }
      } else if (claimOpk && keyBundleCacheTtlMs > 0) {
        const hitOpk = keyBundleCache.get(`${clean}:1`);
        if (hitOpk && hitOpk.expiresAt > Date.now()) {
          // Consume cached OPK bundle once, then downgrade cache entry to non-OPK (`:0`) so OPK isn't reused
          keyBundleCache.delete(`${clean}:1`);
          const stripped = Object.assign({}, hitOpk.bundle, {
            devices: (hitOpk.bundle?.devices || []).map((d) => Object.assign({}, d, { opk: null }))
          });
          keyBundleCache.set(`${clean}:0`, {
            bundle: stripped,
            expiresAt: hitOpk.expiresAt
          });
          return hitOpk.bundle;
        }
      }

      if (keyBundleInflight.has(cacheKey)) {
        return keyBundleInflight.get(cacheKey);
      }

      const p = (async () => {
        const bundle = await api.getKeyBundles(clean, Boolean(claimOpk));
        if (keyBundleCacheTtlMs > 0 && bundle) {
          keyBundleCache.set(cacheKey, {
            bundle,
            expiresAt: Date.now() + keyBundleCacheTtlMs
          });
        }
        return bundle;
      })();

      keyBundleInflight.set(cacheKey, p);
      try {
        return await p;
      } finally {
        keyBundleInflight.delete(cacheKey);
      }
    }

    async function sha256Bytes(bytes) {
      const digest = await subtle.digest("SHA-256", toUint8Array(bytes));
      return new Uint8Array(digest);
    }

    async function hmacSha256(keyBytes, dataBytes) {
      const hmacKey = await subtle.importKey(
        "raw",
        toUint8Array(keyBytes),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
      );
      const sig = await subtle.sign("HMAC", hmacKey, toUint8Array(dataBytes));
      return new Uint8Array(sig);
    }

    async function hkdfDerive64(ikmBytes, saltBytes, infoStr) {
      const baseKey = await subtle.importKey("raw", toUint8Array(ikmBytes), "HKDF", false, [
        "deriveBits"
      ]);
      const bits = await subtle.deriveBits(
        {
          name: "HKDF",
          hash: "SHA-256",
          salt: toUint8Array(saltBytes),
          info: textEncoder.encode(infoStr)
        },
        baseKey,
        512
      );
      const full = new Uint8Array(bits);
      return {
        rootKey: full.slice(0, 32),
        chainKey: full.slice(32, 64)
      };
    }

    async function advanceChainStep(chainKeyBytes) {
      const msgInfo = concatBytes([new Uint8Array([0x01]), textEncoder.encode("duitku-msg-key-v1")]);
      const nextInfo = concatBytes([
        new Uint8Array([0x02]),
        textEncoder.encode("duitku-chain-step-v1")
      ]);
      const messageKey = await hmacSha256(chainKeyBytes, msgInfo);
      const nextChainKey = await hmacSha256(chainKeyBytes, nextInfo);
      return { messageKey, nextChainKey };
    }

    async function ecdhSharedSecret(privJwkOrKey, pubJwk) {
      const privKey =
        privJwkOrKey && privJwkOrKey.type === "private"
          ? privJwkOrKey
          : await subtle.importKey(
              "jwk",
              privJwkOrKey,
              { name: "ECDH", namedCurve: "P-256" },
              false,
              ["deriveBits"]
            );
      const pubKey = await subtle.importKey(
        "jwk",
        stripPublicEcJwk(pubJwk),
        { name: "ECDH", namedCurve: "P-256" },
        false,
        []
      );
      const bits = await subtle.deriveBits(
        { name: "ECDH", public: pubKey },
        privKey,
        256
      );
      return new Uint8Array(bits);
    }

    async function generateEcdsaKeyPairJwks() {
      const kp = await subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"]
      );
      const privJwk = await subtle.exportKey("jwk", kp.privateKey);
      const pubJwk = stripPublicEcJwk(await subtle.exportKey("jwk", kp.publicKey));
      return { privJwk, pubJwk };
    }

    async function generateEcdhKeyPairJwks() {
      const kp = await subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" },
        true,
        ["deriveBits"]
      );
      const privJwk = await subtle.exportKey("jwk", kp.privateKey);
      const pubJwk = stripPublicEcJwk(await subtle.exportKey("jwk", kp.publicKey));
      return { privJwk, pubJwk, privateKey: kp.privateKey };
    }

    async function signEcdsa(privJwk, dataBytes) {
      const privKey = await subtle.importKey(
        "jwk",
        privJwk,
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["sign"]
      );
      const sig = await subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        privKey,
        toUint8Array(dataBytes)
      );
      return toBase64Url(sig);
    }

    async function verifyEcdsa(pubJwk, dataBytes, sigB64Url) {
      try {
        const sigBytes = fromBase64Url(sigB64Url);
        if (sigBytes.byteLength !== 64) return false;
        const pubKey = await subtle.importKey(
          "jwk",
          stripPublicEcJwk(pubJwk),
          { name: "ECDSA", namedCurve: "P-256" },
          false,
          ["verify"]
        );
        return await subtle.verify(
          { name: "ECDSA", hash: "SHA-256" },
          pubKey,
          sigBytes,
          toUint8Array(dataBytes)
        );
      } catch (_) {
        return false;
      }
    }

    async function aesGcmEncrypt(rawKeyBytes, plaintextBytes, aadStr) {
      const key = await subtle.importKey(
        "raw",
        toUint8Array(rawKeyBytes),
        { name: "AES-GCM" },
        false,
        ["encrypt"]
      );
      const iv = cryptoApi.getRandomValues(new Uint8Array(12));
      const params = { name: "AES-GCM", iv };
      if (aadStr !== undefined && aadStr !== null) {
        params.additionalData = textEncoder.encode(String(aadStr));
      }
      const ct = await subtle.encrypt(params, key, toUint8Array(plaintextBytes));
      return {
        iv: toBase64Url(iv),
        ciphertext: toBase64Url(ct)
      };
    }

    async function aesGcmDecrypt(rawKeyBytes, ivB64Url, ciphertextB64Url, aadStr) {
      const key = await subtle.importKey(
        "raw",
        toUint8Array(rawKeyBytes),
        { name: "AES-GCM" },
        false,
        ["decrypt"]
      );
      const params = {
        name: "AES-GCM",
        iv: fromBase64Url(ivB64Url)
      };
      if (aadStr !== undefined && aadStr !== null) {
        params.additionalData = textEncoder.encode(String(aadStr));
      }
      const pt = await subtle.decrypt(params, key, fromBase64Url(ciphertextB64Url));
      return new Uint8Array(pt);
    }

    async function generateOpkBatch(startId, count) {
      const opkPrivateMap = {};
      const publicBatch = [];
      for (let i = 0; i < count; i += 1) {
        const opkId = startId + i;
        const kp = await generateEcdhKeyPairJwks();
        opkPrivateMap[String(opkId)] = kp.privJwk;
        publicBatch.push({
          opkId,
          opkPubJwk: kp.pubJwk
        });
      }
      return {
        opkPrivateMap,
        publicBatch,
        nextOpkId: startId + count
      };
    }

    async function buildFreshDeviceIdentity() {
      const deviceUuid = cryptoApi.randomUUID().toLowerCase();
      const ikSig = await generateEcdsaKeyPairJwks();
      const ikDh = await generateEcdhKeyPairJwks();
      const spkId = 1;
      const spk = await generateEcdhKeyPairJwks();
      const spkTranscript = textEncoder.encode(
        buildSpkSignedTranscript(deviceUuid, spkId, spk.pubJwk)
      );
      const spkSignature = await signEcdsa(ikSig.privJwk, spkTranscript);
      const opkGen = await generateOpkBatch(1, OPK_BATCH_SIZE);

      return {
        identity: {
          deviceUuid,
          deviceLabel: defaultDevInfo.deviceLabel,
          platform: defaultDevInfo.platform,
          ikSigPrivJwk: ikSig.privJwk,
          ikSigPubJwk: ikSig.pubJwk,
          ikDhPrivJwk: ikDh.privJwk,
          ikDhPubJwk: ikDh.pubJwk,
          spkId,
          spkPrivJwk: spk.privJwk,
          spkPubJwk: spk.pubJwk,
          spkSignature,
          spkCreatedAt: Date.now(),
          spkHistory: { "1": spk.privJwk },
          nextOpkId: opkGen.nextOpkId
        },
        opkStore: opkGen.opkPrivateMap,
        initialPublicOpks: opkGen.publicBatch
      };
    }

    async function ensureDeviceInitialized(rawUserUuid, opts = {}) {
      const userUuid = String(rawUserUuid || "").trim().toLowerCase();
      if (!userUuid) {
        throw new Error("userUuid wajib tersedia untuk inisialisasi kunci E2EE.");
      }

      if (!opts.forceNewDevice && initializedDevicesCache.has(userUuid)) {
        const memo = initializedDevicesCache.get(userUuid);
        if (Date.now() - Number(memo.spkCreatedAt || 0) <= SPK_ROTATE_INTERVAL_MS) {
          return memo.result;
        }
        initializedDevicesCache.delete(userUuid);
      }

      if (initLocks.has(userUuid)) {
        return initLocks.get(userUuid);
      }

      const promise = (async () => {
        let identity = await vault.getEncryptedRecord(userUuid, "identity");
        let opkStore = (await vault.getEncryptedRecord(userUuid, "opk_store")) || {};
        let pendingInitialOpks = [];

        if (!identity || opts.forceNewDevice) {
          const fresh = await buildFreshDeviceIdentity();
          identity = fresh.identity;
          opkStore = fresh.opkStore;
          pendingInitialOpks = fresh.initialPublicOpks;
          await vault.putEncryptedRecord(userUuid, "identity", identity);
          await vault.putEncryptedRecord(userUuid, "opk_store", opkStore);
        } else if (Date.now() - Number(identity.spkCreatedAt || 0) > SPK_ROTATE_INTERVAL_MS) {
          // Automatic 14-day Signed Pre-Key rotation keeping up to 5 previous SPKs
          const nextSpkId = Number(identity.spkId || 1) + 1;
          const nextSpk = await generateEcdhKeyPairJwks();
          const transcript = textEncoder.encode(
            buildSpkSignedTranscript(identity.deviceUuid, nextSpkId, nextSpk.pubJwk)
          );
          const nextSig = await signEcdsa(identity.ikSigPrivJwk, transcript);
          const history = Object.assign({}, identity.spkHistory || {});
          history[String(identity.spkId)] = identity.spkPrivJwk;
          history[String(nextSpkId)] = nextSpk.privJwk;
          const histKeys = Object.keys(history)
            .map(Number)
            .sort((a, b) => b - a)
            .slice(0, 5);
          const trimmedHist = {};
          for (const k of histKeys) trimmedHist[String(k)] = history[String(k)];

          identity = Object.assign({}, identity, {
            spkId: nextSpkId,
            spkPrivJwk: nextSpk.privJwk,
            spkPubJwk: nextSpk.pubJwk,
            spkSignature: nextSig,
            spkCreatedAt: Date.now(),
            spkHistory: trimmedHist
          });
          await vault.putEncryptedRecord(userUuid, "identity", identity);
        }

        let regRes;
        try {
          regRes = await api.registerDevice({
            deviceUuid: identity.deviceUuid,
            deviceLabel: opts.deviceLabel || identity.deviceLabel,
            platform: identity.platform,
            ikSigPubJwk: identity.ikSigPubJwk,
            ikDhPubJwk: identity.ikDhPubJwk,
            spkId: identity.spkId,
            spkPubJwk: identity.spkPubJwk,
            spkSignature: identity.spkSignature,
            oneTimePreKeys: pendingInitialOpks
          });
        } catch (err) {
          // If this device was revoked remotely (409), generate a clean new device identity automatically
          if (err && err.status === 409 && !opts.forceNewDevice) {
            initLocks.delete(userUuid);
            return ensureDeviceInitialized(userUuid, {
              forceNewDevice: true,
              deviceLabel: opts.deviceLabel
            });
          }
          throw err;
        }

        const unclaimed = Number(regRes?.device?.unclaimedOpkCount ?? OPK_BATCH_SIZE);
        if (unclaimed < OPK_LOW_WATERMARK) {
          const gen = await generateOpkBatch(Number(identity.nextOpkId || 21), OPK_BATCH_SIZE);
          Object.assign(opkStore, gen.opkPrivateMap);
          identity.nextOpkId = gen.nextOpkId;
          await vault.putEncryptedRecord(userUuid, "opk_store", opkStore);
          await vault.putEncryptedRecord(userUuid, "identity", identity);
          await api.replenishPreKeys(identity.deviceUuid, gen.publicBatch);
        }

        const result = {
          deviceUuid: identity.deviceUuid,
          deviceLabel: identity.deviceLabel,
          platform: identity.platform,
          ikSigPubJwk: identity.ikSigPubJwk,
          ikDhPubJwk: identity.ikDhPubJwk,
          spkId: identity.spkId
        };
        initializedDevicesCache.set(userUuid, {
          result,
          spkCreatedAt: Number(identity.spkCreatedAt || Date.now())
        });
        invalidateKeyBundleCache(userUuid);
        return result;
      })();

      initLocks.set(userUuid, promise);
      try {
        return await promise;
      } finally {
        initLocks.delete(userUuid);
      }
    }

    async function getLocalDeviceUuid(userUuid) {
      const identity = await vault.getEncryptedRecord(String(userUuid).toLowerCase(), "identity");
      return identity ? identity.deviceUuid : null;
    }

    async function rememberContentKeyInVault(userUuid, msgUuid, meta) {
      const uid = String(userUuid).toLowerCase();
      const map = (await vault.getEncryptedRecord(uid, "msg_key_index")) || {};
      map[String(msgUuid).toLowerCase()] = meta;
      const keys = Object.keys(map);
      if (keys.length > 1500) {
        const dropCount = keys.length - 1500;
        for (let i = 0; i < dropCount; i += 1) {
          delete map[keys[i]];
        }
      }
      await vault.putEncryptedRecord(uid, "msg_key_index", map);
    }

    async function lookupRememberedContentKey(userUuid, msgUuid) {
      const uid = String(userUuid).toLowerCase();
      const map = await vault.getEncryptedRecord(uid, "msg_key_index");
      if (!map) return null;
      return map[String(msgUuid).toLowerCase()] || null;
    }

    async function pinAndResolvePeerDeviceKeys(userUuid, targetUserUuid) {
      const uid = String(userUuid).toLowerCase();
      const targetUid = String(targetUserUuid).toLowerCase();
      const pinnedMap = (await vault.getEncryptedRecord(uid, "pinned_peer_devices")) || {};
      return {
        getPinned(deviceUuid) {
          return pinnedMap[`${targetUid}:${String(deviceUuid).toLowerCase()}`] || null;
        },
        async savePinned(deviceObj) {
          const dId = String(deviceObj.deviceUuid).toLowerCase();
          const key = `${targetUid}:${dId}`;
          const existing = pinnedMap[key];
          if (existing) {
            if (
              existing.ikSigPubJwk.x !== deviceObj.ikSigPubJwk.x ||
              existing.ikSigPubJwk.y !== deviceObj.ikSigPubJwk.y
            ) {
              throw new Error(
                `Peringatan Keamanan E2EE: Kunci identitas perangkat ${dId} berubah secara tidak sah!`
              );
            }
            return existing;
          }
          const pinned = {
            deviceUuid: dId,
            ikSigPubJwk: stripPublicEcJwk(deviceObj.ikSigPubJwk),
            ikDhPubJwk: stripPublicEcJwk(deviceObj.ikDhPubJwk),
            pinnedAt: Date.now()
          };
          pinnedMap[key] = pinned;
          await vault.putEncryptedRecord(uid, "pinned_peer_devices", pinnedMap);
          return pinned;
        }
      };
    }

    /**
     * Initiates or advances an X3DH + Symmetric Forward-Secret Chain Ratchet outbound session
     * from `senderIdentity` to `targetDevice` within `convUuid`.
     */
    async function deriveNextOutboundWrapKey(userUuid, convUuid, senderIdentity, targetDevice) {
      const uid = String(userUuid).toLowerCase();
      const outStoreKey = `out_sessions:${String(convUuid).toLowerCase()}`;
      const outSessions = (await vault.getEncryptedRecord(uid, outStoreKey)) || {};
      const targetDevId = String(targetDevice.deviceUuid).toLowerCase();

      // Always verify target device's SPK signature client-side before trusting pre-key bundle
      const spkTranscript = textEncoder.encode(
        buildSpkSignedTranscript(targetDevId, targetDevice.spkId, targetDevice.spkPubJwk)
      );
      const spkValid = await verifyEcdsa(
        targetDevice.ikSigPubJwk,
        spkTranscript,
        targetDevice.spkSignature
      );
      if (!spkValid) {
        throw new Error(`Tanda tangan SPK perangkat tujuan (${targetDevId}) gagal diverifikasi!`);
      }

      let sess = outSessions[targetDevId];
      if (!sess || Number(sess.peerSpkId) !== Number(targetDevice.spkId)) {
        // Perform 3-DH or 4-DH X3DH Initiator Handshake
        const ek = await generateEcdhKeyPairJwks();
        const dh1 = await ecdhSharedSecret(senderIdentity.ikDhPrivJwk, targetDevice.spkPubJwk);
        const dh2 = await ecdhSharedSecret(ek.privateKey, targetDevice.ikDhPubJwk);
        const dh3 = await ecdhSharedSecret(ek.privateKey, targetDevice.spkPubJwk);
        const dhChunks = [new Uint8Array(32).fill(0xff), dh1, dh2, dh3];
        let usedOpkId = null;
        if (targetDevice.opk && targetDevice.opk.opkPubJwk) {
          const dh4 = await ecdhSharedSecret(ek.privateKey, targetDevice.opk.opkPubJwk);
          dhChunks.push(dh4);
          usedOpkId = Number(targetDevice.opk.opkId);
        }

        const sessionId = cryptoApi.randomUUID().toLowerCase();
        const hkdfInfo = `duitku-x3dh-v1|${String(convUuid).toLowerCase()}|${senderIdentity.deviceUuid}|${targetDevId}|${sessionId}`;
        const derived = await hkdfDerive64(
          concatBytes(dhChunks),
          new Uint8Array(32),
          hkdfInfo
        );
        // `ek.privJwk` is NEVER persisted anywhere (ephemeral private scalar discarded immediately)
        sess = {
          sessionId,
          counter: 0,
          chainKeyB64: toBase64Url(derived.chainKey),
          peerSpkId: Number(targetDevice.spkId),
          handshake: {
            ekPubJwk: ek.pubJwk,
            senderIkDhPubJwk: senderIdentity.ikDhPubJwk,
            spkId: Number(targetDevice.spkId),
            opkId: usedOpkId
          }
        };
      }

      const currentCounter = Number(sess.counter);
      const currentChainKey = fromBase64Url(sess.chainKeyB64);
      const { messageKey, nextChainKey } = await advanceChainStep(currentChainKey);

      // Immediately overwrite old chainKey in vault for Forward Secrecy
      sess.chainKeyB64 = toBase64Url(nextChainKey);
      sess.counter = currentCounter + 1;
      outSessions[targetDevId] = sess;
      await vault.putEncryptedRecord(uid, outStoreKey, outSessions);

      return {
        sessionId: sess.sessionId,
        counter: currentCounter,
        messageKey,
        handshake: sess.handshake
      };
    }

    /**
     * Wraps `contentKeyBytes` for an opt-in PIN Recovery Public Key (`backup:<ownerUuid>`)
     * using one-time Ephemeral-Static ECDH + HKDF-SHA256 + AES-256-GCM.
     */
    async function wrapContentKeyForRecoveryKey(
      contentKeyBytes,
      recoveryPubJwk,
      ownerUuid,
      convUuid,
      msgUuid,
      senderUuid,
      senderDeviceId
    ) {
      const ek = await generateEcdhKeyPairJwks();
      const shared = await ecdhSharedSecret(ek.privateKey, recoveryPubJwk);
      const envTargetId = `backup:${String(ownerUuid).toLowerCase()}`;
      const sessionId = cryptoApi.randomUUID().toLowerCase();
      const derived = await hkdfDerive64(
        shared,
        new Uint8Array(32),
        `duitku-recovery-wrap-v1|${String(convUuid).toLowerCase()}|${String(msgUuid).toLowerCase()}|${envTargetId}`
      );
      const wrapAad = buildWrapAad(
        convUuid,
        msgUuid,
        senderUuid,
        senderDeviceId,
        envTargetId,
        sessionId,
        0
      );
      const enc = await aesGcmEncrypt(derived.chainKey, contentKeyBytes, wrapAad);
      return {
        targetKey: envTargetId,
        envelope: {
          kind: "recovery_ecdh",
          sessionId,
          counter: 0,
          ekPubJwk: ek.pubJwk,
          iv: enc.iv,
          wrappedKey: enc.ciphertext
        }
      };
    }

    /**
     * Encrypts a structured message payload once with a random 256-bit `contentKey` (`AES-256-GCM`),
     * wraps `contentKey` for every active recipient device + every active sibling device of sender
     * (+ opt-in PIN recovery public keys if enabled), and signs the packet with `IK_sig`.
     */
    async function encryptMessageForConversation({
      convUuid,
      msgUuid,
      senderUuid,
      peerUuid,
      payloadObj,
      allowClaimOpk = true
    }) {
      const cleanConv = String(convUuid || "").trim().toLowerCase();
      const cleanSender = String(senderUuid || "").trim().toLowerCase();
      const cleanPeer = String(peerUuid || "").trim().toLowerCase();
      const cleanMsgId = String(msgUuid || cryptoApi.randomUUID()).trim().toLowerCase();

      await ensureDeviceInitialized(cleanSender);
      const [identity, existingOutSessions] = await Promise.all([
        vault.getEncryptedRecord(cleanSender, "identity"),
        vault.getEncryptedRecord(cleanSender, `out_sessions:${cleanConv}`)
      ]);
      if (!identity) {
        throw new Error("Identitas perangkat E2EE lokal tidak ditemukan.");
      }

      // Only claim a One-Time Pre-Key when we don't already have an active outbound ratchet session!
      const hasExistingSession =
        existingOutSessions &&
        typeof existingOutSessions === "object" &&
        Object.keys(existingOutSessions).length > 0;
      const shouldClaimPeerOpk = Boolean(allowClaimOpk && !hasExistingSession);

      // Fetch active device key bundles for recipient AND sender's sibling devices concurrently
      const [peerBundle, selfBundle] = await Promise.all([
        fetchKeyBundleCached(cleanPeer, shouldClaimPeerOpk),
        fetchKeyBundleCached(cleanSender, !hasExistingSession)
      ]);

      const peerPinner = await pinAndResolvePeerDeviceKeys(cleanSender, cleanPeer);
      const peerDevices = Array.isArray(peerBundle?.devices) ? peerBundle.devices : [];
      for (const pd of peerDevices) {
        await peerPinner.savePinned(pd);
      }

      const siblingDevices = (Array.isArray(selfBundle?.devices) ? selfBundle.devices : []).filter(
        (d) => String(d.deviceUuid).toLowerCase() !== identity.deviceUuid
      );

      if (peerDevices.length === 0) {
        const noKeyErr = new Error(
          "Penerima belum mengaktifkan kunci enkripsi E2EE pada perangkatnya. Mintalah penerima membuka menu Chat Privat satu kali."
        );
        noKeyErr.code = "PEER_E2EE_NOT_INITIALIZED";
        throw noKeyErr;
      }

      const contentKey = cryptoApi.getRandomValues(new Uint8Array(32));
      const aad = buildMessageAad(cleanConv, cleanMsgId, cleanSender, identity.deviceUuid);
      const messageBody = Object.assign(
        {
          v: 1,
          kind: "text",
          sentAt: new Date().toISOString()
        },
        payloadObj || {}
      );
      const plaintextBytes = textEncoder.encode(JSON.stringify(messageBody));
      const encryptedBody = await aesGcmEncrypt(contentKey, plaintextBytes, aad);

      const deviceEnvelopes = {};
      const allTargetDevices = peerDevices.concat(siblingDevices);

      for (const targetDev of allTargetDevices) {
        const targetDevId = String(targetDev.deviceUuid).toLowerCase();
        const step = await deriveNextOutboundWrapKey(cleanSender, cleanConv, identity, targetDev);
        const wrapAad = buildWrapAad(
          cleanConv,
          cleanMsgId,
          cleanSender,
          identity.deviceUuid,
          targetDevId,
          step.sessionId,
          step.counter
        );
        const wrapped = await aesGcmEncrypt(step.messageKey, contentKey, wrapAad);
        deviceEnvelopes[targetDevId] = {
          kind: "ratchet",
          sessionId: step.sessionId,
          counter: step.counter,
          handshake: step.handshake,
          iv: wrapped.iv,
          wrappedKey: wrapped.ciphertext
        };
      }

      // If either sender or recipient opted into PIN Key Backup, wrap for their public recovery key
      if (selfBundle && selfBundle.recoveryPubJwk) {
        const rec = await wrapContentKeyForRecoveryKey(
          contentKey,
          selfBundle.recoveryPubJwk,
          cleanSender,
          cleanConv,
          cleanMsgId,
          cleanSender,
          identity.deviceUuid
        );
        deviceEnvelopes[rec.targetKey] = rec.envelope;
      }
      if (peerBundle && peerBundle.recoveryPubJwk) {
        const rec = await wrapContentKeyForRecoveryKey(
          contentKey,
          peerBundle.recoveryPubJwk,
          cleanPeer,
          cleanConv,
          cleanMsgId,
          cleanSender,
          identity.deviceUuid
        );
        deviceEnvelopes[rec.targetKey] = rec.envelope;
      }

      const envTranscript = canonicalizeEnvelopesForSignature(deviceEnvelopes);
      const sigDigest = await sha256Bytes(
        textEncoder.encode(`${aad}|${encryptedBody.ciphertext}|${envTranscript}`)
      );
      const senderSignature = await signEcdsa(identity.ikSigPrivJwk, sigDigest);

      // Remember unwrapped contentKey for `cleanMsgId` locally inside our non-extractable IndexedDB vault
      await rememberContentKeyInVault(cleanSender, cleanMsgId, {
        ck: toBase64Url(contentKey),
        aad
      });

      return {
        id: cleanMsgId,
        conversationId: cleanConv,
        senderUuid: cleanSender,
        senderDeviceId: identity.deviceUuid,
        encryptionVersion: 1,
        ciphertext: encryptedBody.ciphertext,
        contentIv: encryptedBody.iv,
        aad,
        senderSignature,
        deviceEnvelopes
      };
    }

    async function resolveSenderDevicePublicKey(viewerUuid, senderUuid, senderDeviceId, identity) {
      const cleanViewer = String(viewerUuid).toLowerCase();
      const cleanSender = String(senderUuid).toLowerCase();
      const cleanDevId = String(senderDeviceId).toLowerCase();

      if (cleanSender === cleanViewer && identity && identity.deviceUuid === cleanDevId) {
        return identity.ikSigPubJwk;
      }

      const pinner = await pinAndResolvePeerDeviceKeys(cleanViewer, cleanSender);
      const cached = pinner.getPinned(cleanDevId);
      if (cached && cached.ikSigPubJwk) {
        return cached.ikSigPubJwk;
      }

      const bundle = await api.getKeyBundles(cleanSender, false);
      const devices = Array.isArray(bundle?.devices) ? bundle.devices : [];
      for (const d of devices) {
        await pinner.savePinned(d);
      }
      const afterFetch = pinner.getPinned(cleanDevId);
      return afterFetch ? afterFetch.ikSigPubJwk : null;
    }

    /**
     * Decrypts a Supabase `chat_messages` row (`snake_case` or `camelCase`),
     * strictly verifying AAD, ECDSA `sender_signature`, Replay Protection, and Ratchet Atomicity.
     */
    async function decryptMessageRow(row, rawCurrentUserUuid, opts = {}) {
      const currentUserUuid = String(rawCurrentUserUuid || "").trim().toLowerCase();
      if (!row || !currentUserUuid) {
        return { ok: false, error: "INVALID_INPUT" };
      }

      const msgUuid = String(row.id || "").trim().toLowerCase();
      const convUuid = String(row.conversation_id || row.conversationId || "").trim().toLowerCase();
      const senderUuid = String(row.sender_uuid || row.senderUuid || "").trim().toLowerCase();
      const senderDeviceId = String(row.sender_device_id || row.senderDeviceId || "")
        .trim()
        .toLowerCase();
      const ciphertext = String(row.ciphertext || "");
      const contentIv = String(row.content_iv || row.contentIv || "");
      const aad = String(row.aad || "");
      const senderSignature = String(row.sender_signature || row.senderSignature || "");
      const envelopes =
        typeof row.device_envelopes === "string"
          ? JSON.parse(row.device_envelopes)
          : row.device_envelopes || row.deviceEnvelopes || {};

      const expectedAad = buildMessageAad(convUuid, msgUuid, senderUuid, senderDeviceId);
      if (!msgUuid || !convUuid || !senderUuid || !senderDeviceId || aad !== expectedAad) {
        return { ok: false, error: "AAD_MISMATCH" };
      }

      const identity = await vault.getEncryptedRecord(currentUserUuid, "identity");
      const senderIkSig = await resolveSenderDevicePublicKey(
        currentUserUuid,
        senderUuid,
        senderDeviceId,
        identity
      );
      if (!senderIkSig) {
        return { ok: false, error: "UNKNOWN_SENDER_DEVICE" };
      }

      const envTranscript = canonicalizeEnvelopesForSignature(envelopes);
      const sigDigest = await sha256Bytes(
        textEncoder.encode(`${aad}|${ciphertext}|${envTranscript}`)
      );
      const sigOk = await verifyEcdsa(senderIkSig, sigDigest, senderSignature);
      if (!sigOk) {
        return { ok: false, error: "INVALID_SIGNATURE" };
      }

      // 1. Check local non-extractable vault cache for previously decrypted historical msgUuid (when not strictFreshOnly)
      if (!opts.strictFreshOnly) {
        const remembered = await lookupRememberedContentKey(currentUserUuid, msgUuid);
        if (remembered && remembered.aad === aad && remembered.ck) {
          try {
            const ptBytes = await aesGcmDecrypt(
              fromBase64Url(remembered.ck),
              contentIv,
              ciphertext,
              aad
            );
            return {
              ok: true,
              verified: true,
              source: "vault_cache",
              senderDeviceId,
              payload: JSON.parse(textDecoder.decode(ptBytes))
            };
          } catch (_) {
            return { ok: false, error: "CONTENT_TAMPERED" };
          }
        }
      }

      // 2. Unwrap via current device's forward-secret inbound ratchet session
      if (identity && envelopes[identity.deviceUuid]) {
        const env = envelopes[identity.deviceUuid];
        const sessionId = String(env.sessionId || "").toLowerCase();
        const counter = Number(env.counter);
        if (!sessionId || !Number.isInteger(counter) || counter < 0) {
          return { ok: false, error: "INVALID_ENVELOPE" };
        }

        const inStoreKey = `in_sessions:${convUuid}`;
        const inSessions = (await vault.getEncryptedRecord(currentUserUuid, inStoreKey)) || {};
        const sessionSlot = `${senderDeviceId}:${sessionId}`;
        const existingSess = inSessions[sessionSlot] || null;

        let workingNextCounter;
        let workingChainKeyBytes;
        let workingSkipped = {};
        let consumedOpkIdToDelete = null;

        if (!existingSess) {
          const hs = env.handshake;
          if (!hs || !hs.ekPubJwk || !hs.senderIkDhPubJwk) {
            return { ok: false, error: "MISSING_X3DH_HANDSHAKE" };
          }
          const spkPriv =
            (identity.spkHistory && identity.spkHistory[String(hs.spkId)]) ||
            (Number(identity.spkId) === Number(hs.spkId) ? identity.spkPrivJwk : null);
          if (!spkPriv) {
            return { ok: false, error: "UNKNOWN_SPK_ID" };
          }

          const dh1 = await ecdhSharedSecret(spkPriv, hs.senderIkDhPubJwk);
          const dh2 = await ecdhSharedSecret(identity.ikDhPrivJwk, hs.ekPubJwk);
          const dh3 = await ecdhSharedSecret(spkPriv, hs.ekPubJwk);
          const dhChunks = [new Uint8Array(32).fill(0xff), dh1, dh2, dh3];

          if (hs.opkId !== null && hs.opkId !== undefined) {
            const opkStore = (await vault.getEncryptedRecord(currentUserUuid, "opk_store")) || {};
            const opkPriv = opkStore[String(hs.opkId)];
            if (!opkPriv) {
              return { ok: false, error: "OPK_ALREADY_CONSUMED_OR_MISSING" };
            }
            const dh4 = await ecdhSharedSecret(opkPriv, hs.ekPubJwk);
            dhChunks.push(dh4);
            consumedOpkIdToDelete = String(hs.opkId);
          }

          const hkdfInfo = `duitku-x3dh-v1|${convUuid}|${senderDeviceId}|${identity.deviceUuid}|${sessionId}`;
          const derived = await hkdfDerive64(
            concatBytes(dhChunks),
            new Uint8Array(32),
            hkdfInfo
          );
          workingNextCounter = 0;
          workingChainKeyBytes = derived.chainKey;
          workingSkipped = {};
        } else {
          workingNextCounter = Number(existingSess.nextCounter);
          workingChainKeyBytes = fromBase64Url(existingSess.chainKeyB64);
          workingSkipped = Object.assign({}, existingSess.skippedKeys || {});
        }

        let candidateMessageKey = null;
        if (counter < workingNextCounter) {
          const skB64 = workingSkipped[String(counter)];
          if (!skB64) {
            // Duplicate / Replay detected — reject WITHOUT mutating ratchet state!
            return { ok: false, error: "REPLAY_DETECTED" };
          }
          candidateMessageKey = fromBase64Url(skB64);
          delete workingSkipped[String(counter)];
        } else {
          const gap = counter - workingNextCounter;
          if (gap > MAX_SKIPPED_MESSAGE_KEYS) {
            return { ok: false, error: "COUNTER_GAP_EXCEEDED" };
          }
          for (let c = workingNextCounter; c <= counter; c += 1) {
            const step = await advanceChainStep(workingChainKeyBytes);
            workingChainKeyBytes = step.nextChainKey;
            if (c === counter) {
              candidateMessageKey = step.messageKey;
            } else {
              workingSkipped[String(c)] = toBase64Url(step.messageKey);
            }
          }
          workingNextCounter = counter + 1;

          const skipKeys = Object.keys(workingSkipped);
          if (skipKeys.length > MAX_SKIPPED_MESSAGE_KEYS) {
            const overflow = skipKeys
              .map(Number)
              .sort((a, b) => a - b)
              .slice(0, skipKeys.length - MAX_SKIPPED_MESSAGE_KEYS);
            for (const oldC of overflow) {
              delete workingSkipped[String(oldC)];
            }
          }
        }

        try {
          const wrapAad = buildWrapAad(
            convUuid,
            msgUuid,
            senderUuid,
            senderDeviceId,
            identity.deviceUuid,
            sessionId,
            counter
          );
          const contentKeyBytes = await aesGcmDecrypt(
            candidateMessageKey,
            env.iv,
            env.wrappedKey,
            wrapAad
          );
          const ptBytes = await aesGcmDecrypt(contentKeyBytes, contentIv, ciphertext, aad);
          const parsedPayload = JSON.parse(textDecoder.decode(ptBytes));

          // Commit ratchet state & delete consumed OPK ONLY AFTER full authenticated decryption succeeds
          inSessions[sessionSlot] = {
            nextCounter: workingNextCounter,
            chainKeyB64: toBase64Url(workingChainKeyBytes),
            skippedKeys: workingSkipped
          };
          await vault.putEncryptedRecord(currentUserUuid, inStoreKey, inSessions);

          if (consumedOpkIdToDelete) {
            const opkStore = (await vault.getEncryptedRecord(currentUserUuid, "opk_store")) || {};
            delete opkStore[consumedOpkIdToDelete];
            await vault.putEncryptedRecord(currentUserUuid, "opk_store", opkStore);
          }

          await rememberContentKeyInVault(currentUserUuid, msgUuid, {
            ck: toBase64Url(contentKeyBytes),
            aad
          });

          return {
            ok: true,
            verified: true,
            source: "ratchet",
            senderDeviceId,
            payload: parsedPayload
          };
        } catch (_) {
          // Do NOT save mutated ratchet state when decryption fails
          return { ok: false, error: "DECRYPT_FAILED" };
        }
      }

      // 3. Fallback: If user restored their opt-in PIN Recovery Keypair on a new device, unwrap `backup:<userUuid>`
      const backupEnvKey = `backup:${currentUserUuid}`;
      if (envelopes[backupEnvKey]) {
        const recRecord = await vault.getEncryptedRecord(currentUserUuid, "recovery_key");
        if (recRecord && recRecord.privJwk) {
          const bEnv = envelopes[backupEnvKey];
          try {
            const shared = await ecdhSharedSecret(recRecord.privJwk, bEnv.ekPubJwk);
            const derived = await hkdfDerive64(
              shared,
              new Uint8Array(32),
              `duitku-recovery-wrap-v1|${convUuid}|${msgUuid}|${backupEnvKey}`
            );
            const wrapAad = buildWrapAad(
              convUuid,
              msgUuid,
              senderUuid,
              senderDeviceId,
              backupEnvKey,
              bEnv.sessionId,
              0
            );
            const contentKeyBytes = await aesGcmDecrypt(
              derived.chainKey,
              bEnv.iv,
              bEnv.wrappedKey,
              wrapAad
            );
            const ptBytes = await aesGcmDecrypt(contentKeyBytes, contentIv, ciphertext, aad);
            const parsedPayload = JSON.parse(textDecoder.decode(ptBytes));

            await rememberContentKeyInVault(currentUserUuid, msgUuid, {
              ck: toBase64Url(contentKeyBytes),
              aad
            });

            return {
              ok: true,
              verified: true,
              source: "recovery_key",
              senderDeviceId,
              payload: parsedPayload
            };
          } catch (_) {
            return { ok: false, error: "RECOVERY_DECRYPT_FAILED" };
          }
        }
      }

      return { ok: false, error: "NO_DEVICE_ENVELOPE" };
    }

    /**
     * Deterministic 60-digit Safety Number (12 groups of 5 digits) across both participants'
     * active `IK_sig` public keys. Order-independent: `computeSafetyNumber(A, B) === computeSafetyNumber(B, A)`.
     */
    async function computeSafetyNumber(userAUuid, keysOrDevicesA, userBUuid, keysOrDevicesB) {
      function extractSortedKeyCoords(input) {
        const list = Array.isArray(input) ? input : input ? [input] : [];
        const coords = list
          .map((item) => (item && item.ikSigPubJwk ? item.ikSigPubJwk : item))
          .filter((k) => k && k.x && k.y)
          .map((k) => `${k.x}.${k.y}`)
          .sort();
        return coords.join(",");
      }

      async function fingerprintUser(uuid, keyInput) {
        const cleanUuid = String(uuid || "").trim().toLowerCase();
        const coords = extractSortedKeyCoords(keyInput);
        const seed = textEncoder.encode(`duitku-safety-v1:${cleanUuid}:${coords}`);
        let hash = await sha256Bytes(seed);
        for (let i = 1; i < SAFETY_NUMBER_ROUNDS; i += 1) {
          hash = await sha256Bytes(concatBytes([hash, seed]));
        }
        return { uuid: cleanUuid, hash };
      }

      const fpA = await fingerprintUser(userAUuid, keysOrDevicesA);
      const fpB = await fingerprintUser(userBUuid, keysOrDevicesB);
      const ordered = [fpA, fpB].sort((x, y) => (x.uuid < y.uuid ? -1 : x.uuid > y.uuid ? 1 : 0));

      function hashToSixGroups(hashBytes) {
        const groups = [];
        for (let g = 0; g < 6; g += 1) {
          const o = g * 5;
          const val =
            hashBytes[o] * 0x100000000 +
            ((hashBytes[o + 1] << 24) >>> 0) +
            (hashBytes[o + 2] << 16) +
            (hashBytes[o + 3] << 8) +
            hashBytes[o + 4];
          const chunk = String(val % 100000).padStart(5, "0");
          groups.push(chunk);
        }
        return groups;
      }

      const allGroups = hashToSixGroups(ordered[0].hash).concat(hashToSixGroups(ordered[1].hash));
      return allGroups.join(" ");
    }

    async function derivePinAesKey(pinPassphrase, saltBytes, iterations) {
      const cleanPin = String(pinPassphrase || "");
      if (cleanPin.length < 6) {
        throw new Error("PIN / Passphrase cadangan kunci minimal 6 karakter.");
      }
      const keyMat = await subtle.importKey(
        "raw",
        textEncoder.encode(cleanPin),
        "PBKDF2",
        false,
        ["deriveBits"]
      );
      const bits = await subtle.deriveBits(
        {
          name: "PBKDF2",
          hash: "SHA-256",
          salt: toUint8Array(saltBytes),
          iterations: Number(iterations)
        },
        keyMat,
        256
      );
      return new Uint8Array(bits);
    }

    /**
     * Opt-in PIN / Passphrase Encrypted Key Backup (`PBKDF2-SHA256` 600,000 iterations + `AES-256-GCM`).
     * Creates or reuses the user's dedicated `ECDH P-256` Recovery Keypair (`RK_dh`) + local historical
     * `msg_key_index`, encrypts client-side, and uploads only ciphertext + public `recoveryPubJwk`.
     */
    async function createEncryptedKeyBackup(pinPassphrase, rawUserUuid) {
      const userUuid = String(rawUserUuid || "").trim().toLowerCase();
      if (!userUuid) throw new Error("userUuid wajib diisi.");

      let recKey = await vault.getEncryptedRecord(userUuid, "recovery_key");
      if (!recKey || !recKey.privJwk || !recKey.pubJwk) {
        const kp = await generateEcdhKeyPairJwks();
        recKey = {
          privJwk: kp.privJwk,
          pubJwk: kp.pubJwk,
          createdAt: Date.now()
        };
        await vault.putEncryptedRecord(userUuid, "recovery_key", recKey);
      }

      const historicalMsgKeys = (await vault.getEncryptedRecord(userUuid, "msg_key_index")) || {};
      const salt = cryptoApi.getRandomValues(new Uint8Array(24));
      const pinKeyBytes = await derivePinAesKey(
        pinPassphrase,
        salt,
        PBKDF2_BACKUP_ITERATIONS
      );

      const backupCleartext = JSON.stringify({
        v: 1,
        userUuid,
        recoveryPrivJwk: recKey.privJwk,
        recoveryPubJwk: recKey.pubJwk,
        historicalMsgKeys,
        exportedAt: new Date().toISOString()
      });

      const aad = `duitku-key-backup-v1:${userUuid}`;
      const encrypted = await aesGcmEncrypt(
        pinKeyBytes,
        textEncoder.encode(backupCleartext),
        aad
      );

      const payload = {
        recoveryPubJwk: recKey.pubJwk,
        kdfSalt: toBase64Url(salt),
        kdfIterations: PBKDF2_BACKUP_ITERATIONS,
        cipherIv: encrypted.iv,
        encryptedBlob: encrypted.ciphertext
      };

      const saved = await api.putKeyBackup(payload);
      invalidateKeyBundleCache(userUuid);
      return {
        ok: true,
        recoveryPubJwk: recKey.pubJwk,
        kdfIterations: PBKDF2_BACKUP_ITERATIONS,
        serverResponse: saved
      };
    }

    /**
     * Restores an encrypted PIN Key Backup onto a new/fresh device WITHOUT reusing old `deviceUuid`
     * (avoiding `(sessionId, counter)` replay collisions while unlocking historical messages).
     */
    async function restoreEncryptedKeyBackup(pinPassphrase, rawUserUuid, backupRecordOverride = null) {
      const userUuid = String(rawUserUuid || "").trim().toLowerCase();
      if (!userUuid) throw new Error("userUuid wajib diisi.");

      let backup = backupRecordOverride;
      if (!backup) {
        const fetched = await api.getKeyBackup();
        if (!fetched || !fetched.hasBackup || !fetched.backup) {
          throw new Error("Belum ada cadangan kunci E2EE yang tersimpan di akun Anda.");
        }
        backup = fetched.backup;
      }

      const saltBytes = fromBase64Url(backup.kdfSalt);
      const iterations = Number(backup.kdfIterations || PBKDF2_BACKUP_ITERATIONS);
      const pinKeyBytes = await derivePinAesKey(pinPassphrase, saltBytes, iterations);
      const aad = `duitku-key-backup-v1:${userUuid}`;

      let ptBytes;
      try {
        ptBytes = await aesGcmDecrypt(
          pinKeyBytes,
          backup.cipherIv,
          backup.encryptedBlob,
          aad
        );
      } catch (_) {
        const badPinErr = new Error("PIN atau Passphrase cadangan kunci salah.");
        badPinErr.code = "INVALID_BACKUP_PIN";
        throw badPinErr;
      }

      const parsed = JSON.parse(textDecoder.decode(ptBytes));
      if (!parsed || parsed.userUuid !== userUuid || !parsed.recoveryPrivJwk) {
        throw new Error("Isi cadangan kunci tidak cocok dengan akun ini.");
      }

      await vault.putEncryptedRecord(userUuid, "recovery_key", {
        privJwk: parsed.recoveryPrivJwk,
        pubJwk: stripPublicEcJwk(parsed.recoveryPubJwk || backup.recoveryPubJwk),
        restoredAt: Date.now()
      });

      if (parsed.historicalMsgKeys && typeof parsed.historicalMsgKeys === "object") {
        const currentIndex = (await vault.getEncryptedRecord(userUuid, "msg_key_index")) || {};
        const merged = Object.assign({}, parsed.historicalMsgKeys, currentIndex);
        await vault.putEncryptedRecord(userUuid, "msg_key_index", merged);
      }

      // Ensure this device also has its own fresh deviceUuid registered
      initializedDevicesCache.delete(userUuid);
      invalidateKeyBundleCache(userUuid);
      const dev = await ensureDeviceInitialized(userUuid);
      return {
        ok: true,
        deviceUuid: dev.deviceUuid,
        restoredHistoricalKeyCount: Object.keys(parsed.historicalMsgKeys || {}).length
      };
    }

    async function prefetchKeyBundles(rawSenderUuid, rawPeerUuid, convUuid = "", allowClaimOpk = true) {
      const cleanSender = String(rawSenderUuid || "").trim().toLowerCase();
      const cleanPeer = String(rawPeerUuid || "").trim().toLowerCase();
      if (!cleanSender || !cleanPeer) return;
      const cleanConv = String(convUuid || "").trim().toLowerCase();
      const existingOut = cleanConv
        ? await vault.getEncryptedRecord(cleanSender, `out_sessions:${cleanConv}`)
        : null;
      const hasExisting =
        existingOut && typeof existingOut === "object" && Object.keys(existingOut).length > 0;
      await Promise.all([
        fetchKeyBundleCached(cleanPeer, Boolean(allowClaimOpk && !hasExisting)),
        fetchKeyBundleCached(cleanSender, !hasExisting)
      ]).catch(() => {});
    }

    return {
      PBKDF2_BACKUP_ITERATIONS,
      MAX_SKIPPED_MESSAGE_KEYS,
      buildSpkSignedTranscript,
      buildMessageAad,
      ensureDeviceInitialized,
      getLocalDeviceUuid,
      invalidateKeyBundleCache,
      prefetchKeyBundles,
      encryptMessageForConversation,
      decryptMessageRow,
      computeSafetyNumber,
      createEncryptedKeyBackup,
      restoreEncryptedKeyBackup,
      _vault: vault
    };
  }

  let defaultBrowserInstance = null;
  function getDefaultInstance() {
    if (!defaultBrowserInstance) {
      defaultBrowserInstance = createE2eeEngine({ keyBundleCacheTtlMs: 60000 });
    }
    return defaultBrowserInstance;
  }

  return {
    PBKDF2_BACKUP_ITERATIONS,
    MAX_SKIPPED_MESSAGE_KEYS,
    toBase64Url,
    fromBase64Url,
    buildSpkSignedTranscript,
    buildMessageAad,
    canonicalizeEnvelopesForSignature,
    createMemoryVaultStorage,
    createE2eeEngine,
    ensureDeviceInitialized: (...args) => getDefaultInstance().ensureDeviceInitialized(...args),
    getLocalDeviceUuid: (...args) => getDefaultInstance().getLocalDeviceUuid(...args),
    invalidateKeyBundleCache: (...args) => getDefaultInstance().invalidateKeyBundleCache(...args),
    prefetchKeyBundles: (...args) => getDefaultInstance().prefetchKeyBundles(...args),
    encryptMessageForConversation: (...args) =>
      getDefaultInstance().encryptMessageForConversation(...args),
    decryptMessageRow: (...args) => getDefaultInstance().decryptMessageRow(...args),
    computeSafetyNumber: (...args) => getDefaultInstance().computeSafetyNumber(...args),
    createEncryptedKeyBackup: (...args) => getDefaultInstance().createEncryptedKeyBackup(...args),
    restoreEncryptedKeyBackup: (...args) => getDefaultInstance().restoreEncryptedKeyBackup(...args)
  };
});
