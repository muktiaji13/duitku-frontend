(function () {
  "use strict";

  const PAGE_SIZE = 30;

  let mySocial = null;
  let myPublicUuid = "";
  let myDeviceUuid = "";
  let chatConfig = { configured: false };

  let activeSubTab = "inbox";
  let conversations = [];
  let incomingRequests = [];
  let outgoingRequests = [];

  let activeConv = null;
  let renderedMessages = []; // chronological [{ id, createdAt, senderUuid, decrypted, raw }]
  let peerLastReadAt = null;
  let peerIsOnline = false;
  let peerIsTyping = false;
  let typingClearTimer = null;
  let lastTypingSentAt = 0;
  let currentSafetyNumber = "";
  let reportSelectedMsgId = null;

  const OFFICIAL_CATEGORY_LABELS = {
    MODERATION_FOLLOWUP: "Tindak Lanjut Moderasi",
    SECURITY_NOTICE: "Pemberitahuan Keamanan Akun",
    REPORT_CLARIFICATION: "Klarifikasi Laporan",
    ACCOUNT_ASSISTANCE: "Bantuan Resmi Pengguna"
  };

  // Supabase client & active room subscription state
  let sbTransport = null;
  let sbSessionInfo = null;
  let sbRefreshTimer = null;
  let activeRoomSub = null;

  // Phase 4: Client-Side E2EE Media State & Vercel Invocation Debouncers
  let stagedMedia = null;
  let activeUploadAbort = null;
  let isUploadingMedia = false;
  const mediaThumbUrlCache = new Map(); // mediaUuid -> blobUrl
  const mediaMainUrlCache = new Map(); // mediaUuid -> blobUrl
  const deletedOrExpiredMediaSet = new Set(); // mediaUuid
  const mediaInflightDownloads = new Map(); // `${mediaUuid}:${role}` -> Promise<string>
  let mediaLazyObserver = null;
  const lastNotifyPingByConv = new Map(); // convUuid -> epochMs
  let markReadDebounceTimer = null;

  function renderAvatarInner(avatarUrl, displayName, iconCls = "text-[20px]") {
    const esc = DuitKu.escapeHtml;
    if (avatarUrl) {
      return `<img src="${esc(avatarUrl)}" alt="${esc(displayName || "Profil")}" referrerpolicy="no-referrer" class="w-full h-full object-cover" />`;
    }
    return `<span class="material-symbols-outlined ${iconCls}">person</span>`;
  }

  function renderAvatarBox(avatarUrl, displayName, sizeCls = "w-11 h-11", iconCls = "text-[20px]") {
    return `<div class="${sizeCls} rounded-full bg-primary-container text-secondary-container flex items-center justify-center shrink-0 overflow-hidden">${renderAvatarInner(
      avatarUrl,
      displayName,
      iconCls
    )}</div>`;
  }

  function formatShortTime(isoStr) {
    if (!isoStr) return "";
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return "";
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) {
      return d.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });
    }
    return d.toLocaleDateString("id-ID", { day: "2-digit", month: "short" });
  }

  function setMobileViewMode(mode) {
    const inboxPane = document.getElementById("chat-inbox-pane");
    const threadPane = document.getElementById("chat-thread-pane");
    const intro = document.getElementById("chat-page-intro");
    if (!inboxPane || !threadPane) return;

    if (mode === "thread") {
      inboxPane.classList.add("hidden", "lg:flex");
      inboxPane.classList.remove("flex");
      threadPane.classList.remove("hidden");
      threadPane.classList.add("flex");
      if (intro) intro.classList.add("hidden", "lg:flex");
    } else {
      inboxPane.classList.remove("hidden");
      inboxPane.classList.add("flex");
      threadPane.classList.add("hidden", "lg:flex");
      threadPane.classList.remove("flex");
      if (intro) intro.classList.remove("hidden");
    }
  }

  function switchSubTab(tabName) {
    activeSubTab = tabName;
    document.querySelectorAll(".chat-subtab-btn").forEach((btn) => {
      const isAct = btn.getAttribute("data-chat-tab") === tabName;
      btn.className = isAct
        ? "chat-subtab-btn py-2 px-1.5 rounded-lg font-label-sm text-label-sm font-bold bg-surface-container-lowest text-primary shadow-sm inline-flex items-center justify-center gap-1 relative transition-all"
        : "chat-subtab-btn py-2 px-1.5 rounded-lg font-label-sm text-label-sm font-semibold text-on-surface-variant hover:text-primary inline-flex items-center justify-center gap-1 relative transition-all";
    });

    ["inbox", "requests", "keys"].forEach((t) => {
      const panel = document.getElementById(`panel-chat-${t}`);
      if (!panel) return;
      if (t === tabName) {
        panel.classList.remove("hidden");
        panel.classList.add("flex");
      } else {
        panel.classList.add("hidden");
        panel.classList.remove("flex");
      }
    });

    if (tabName === "keys") {
      loadDevicesAndBackupPanel();
    }
  }

  function getSbTokenSessionKey(pubUuid) {
    return `duitku_sb_rls_tok_v1_${String(pubUuid || "anon").toLowerCase()}`;
  }

  function loadCachedSbToken(pubUuid) {
    if (!pubUuid) return null;
    try {
      const raw = sessionStorage.getItem(getSbTokenSessionKey(pubUuid));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      const expMs = parsed?.expiresAt ? new Date(parsed.expiresAt).getTime() : 0;
      if (
        parsed?.configured &&
        parsed?.supabaseUrl &&
        parsed?.supabaseAnonKey &&
        parsed?.accessToken &&
        expMs - Date.now() > 5 * 60 * 1000
      ) {
        return parsed;
      }
    } catch (_) {}
    return null;
  }

  function saveCachedSbToken(pubUuid, tokenData) {
    if (!pubUuid || !tokenData) return;
    try {
      sessionStorage.setItem(getSbTokenSessionKey(pubUuid), JSON.stringify(tokenData));
    } catch (_) {}
  }

  /* ------------------------------------------------------------------------
   * Supabase PostgREST + Realtime Transport (with Mock Adapter Hook for QA)
   * ------------------------------------------------------------------------ */
  async function initSupabaseTransport({ forceRefresh = false } = {}) {
    if (window.__DUITKU_MOCK_SUPABASE_TRANSPORT__) {
      sbTransport = window.__DUITKU_MOCK_SUPABASE_TRANSPORT__;
      sbSessionInfo = window.__DUITKU_MOCK_SUPABASE_SESSION__ || null;
      return true;
    }

    if (!window.supabase || typeof window.supabase.createClient !== "function") {
      const banner = document.getElementById("chat-supabase-setup-banner");
      const desc = document.getElementById("chat-supabase-setup-desc");
      if (desc) {
        desc.textContent =
          "Pustaka klien Supabase Realtime belum termuat pada jaringan saat ini. Periksa koneksi internet Anda.";
      }
      if (banner) banner.classList.remove("hidden");
      return false;
    }

    let tokenData = !forceRefresh ? loadCachedSbToken(myPublicUuid) : null;
    if (!tokenData) {
      try {
        tokenData = await DuitKu.api.chat.mintToken();
        chatConfig = { configured: true };
        saveCachedSbToken(myPublicUuid || tokenData.userUuid, tokenData);
      } catch (err) {
        if (err && err.status === 503) {
          chatConfig = { configured: false };
          const banner = document.getElementById("chat-supabase-setup-banner");
          if (banner) banner.classList.remove("hidden");
          return false;
        }
        throw err;
      }
    } else {
      chatConfig = { configured: true };
    }

    sbSessionInfo = {
      supabaseUrl: tokenData.supabaseUrl,
      supabaseAnonKey: tokenData.supabaseAnonKey,
      accessToken: tokenData.accessToken
    };
    const client = window.supabase.createClient(tokenData.supabaseUrl, tokenData.supabaseAnonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false
      },
      global: {
        headers: {
          Authorization: `Bearer ${tokenData.accessToken}`
        }
      },
      realtime: {
        params: {
          eventsPerSecond: 10
        }
      }
    });

    if (client.realtime && typeof client.realtime.setAuth === "function") {
      client.realtime.setAuth(tokenData.accessToken);
    }

    if (sbRefreshTimer) clearTimeout(sbRefreshTimer);
    const expMs = tokenData.expiresAt
      ? new Date(tokenData.expiresAt).getTime() - Date.now()
      : (tokenData.ttlSeconds || 3300) * 1000;
    const refreshMs = Math.max(60 * 1000, expMs - 240 * 1000);
    sbRefreshTimer = setTimeout(() => {
      initSupabaseTransport({ forceRefresh: true }).catch(() => {});
    }, refreshMs);

    sbTransport = {
      async fetchMessages(convUuid, { limit = PAGE_SIZE, beforeCreatedAt = null, afterCreatedAt = null } = {}) {
        let q = client
          .from("chat_messages")
          .select("*")
          .eq("conversation_id", convUuid)
          .order("created_at", { ascending: false })
          .limit(limit);
        if (beforeCreatedAt) q = q.lt("created_at", beforeCreatedAt);
        if (afterCreatedAt) q = q.gt("created_at", afterCreatedAt);
        const { data, error } = await q;
        if (error) {
          const msg = String(error.message || "");
          if (/infinite recursion/i.test(msg)) {
            throw new Error(
              "Policy RLS Supabase chat_room_members perlu diperbarui. Jalankan scripts/supabase-fix-rls-recursion.sql di Supabase SQL Editor."
            );
          }
          throw new Error(msg || "Gagal memuat pesan terenkripsi dari Supabase.");
        }
        return data || [];
      },

      async insertMessage(encryptedPacket) {
        const nowIso = new Date().toISOString();
        const { error } = await client.from("chat_messages").insert({
          id: encryptedPacket.id,
          conversation_id: encryptedPacket.conversationId,
          sender_uuid: encryptedPacket.senderUuid,
          sender_device_id: encryptedPacket.senderDeviceId,
          encryption_version: encryptedPacket.encryptionVersion || 1,
          ciphertext: encryptedPacket.ciphertext,
          content_iv: encryptedPacket.contentIv,
          aad: encryptedPacket.aad,
          sender_signature: encryptedPacket.senderSignature,
          device_envelopes: encryptedPacket.deviceEnvelopes,
          has_media: Boolean(encryptedPacket.hasMedia),
          media_ref_uuid: encryptedPacket.mediaRefUuid || null
        });
        if (error) {
          const msg = String(error.message || "");
          if (/infinite recursion/i.test(msg)) {
            throw new Error(
              "Policy RLS Supabase chat_room_members masih rekursif. Jalankan skrip scripts/supabase-fix-rls-recursion.sql satu kali di Supabase SQL Editor."
            );
          }
          throw new Error(msg || "Pengiriman pesan ditolak oleh kebijakan RLS Supabase.");
        }
        return {
          id: encryptedPacket.id,
          created_at: nowIso
        };
      },

      async fetchPeerReadReceipt(convUuid, peerUuid) {
        const { data } = await client
          .from("chat_read_receipts")
          .select("*")
          .eq("conversation_id", convUuid)
          .eq("user_uuid", peerUuid)
          .maybeSingle();
        return data || null;
      },

      async upsertMyReadReceipt(convUuid, userUuid, lastReadMessageId) {
        await client.from("chat_read_receipts").upsert(
          {
            conversation_id: convUuid,
            user_uuid: userUuid,
            last_read_message_id: lastReadMessageId || null,
            read_at: new Date().toISOString()
          },
          { onConflict: "conversation_id,user_uuid" }
        );
      },

      subscribeRoom(conv, handlers) {
        const convUuid = conv.conversationUuid;
        const channel = client.channel(`duitku-chat:${convUuid}`, {
          config: {
            presence: { key: myPublicUuid }
          }
        });

        channel
          .on(
            "postgres_changes",
            {
              event: "INSERT",
              schema: "public",
              table: "chat_messages",
              filter: `conversation_id=eq.${convUuid}`
            },
            (payload) => {
              if (payload && payload.new && handlers.onNewMessage) {
                handlers.onNewMessage(payload.new);
              }
            }
          )
          .on(
            "postgres_changes",
            {
              event: "*",
              schema: "public",
              table: "chat_read_receipts",
              filter: `conversation_id=eq.${convUuid}`
            },
            (payload) => {
              if (payload && payload.new && handlers.onReadReceipt) {
                handlers.onReadReceipt(payload.new);
              }
            }
          )
          .on("broadcast", { event: "typing" }, (ev) => {
            if (ev && ev.payload && handlers.onTyping) {
              handlers.onTyping(ev.payload);
            }
          });

        if (conv.realtimePrivacy?.showOnlineStatus) {
          channel.on("presence", { event: "sync" }, () => {
            const state = channel.presenceState() || {};
            const peerPresent = Boolean(
              state[conv.peer.publicUuid] && state[conv.peer.publicUuid].length > 0
            );
            if (handlers.onPresenceChange) handlers.onPresenceChange(peerPresent);
          });
        }

        channel.subscribe(async (status) => {
          if (status === "SUBSCRIBED" && conv.realtimePrivacy?.showOnlineStatus) {
            try {
              await channel.track({ onlineAt: new Date().toISOString() });
            } catch (_) {}
          }
        });

        return {
          sendTyping() {
            if (!conv.realtimePrivacy?.showTypingIndicator) return;
            channel
              .send({
                type: "broadcast",
                event: "typing",
                payload: { senderUuid: myPublicUuid, at: Date.now() }
              })
              .catch(() => {});
          },
          unsubscribe() {
            try {
              client.removeChannel(channel);
            } catch (_) {}
          }
        };
      }
    };

    return true;
  }

  /* ------------------------------------------------------------------------
   * Inbox & Request List Rendering
   * ------------------------------------------------------------------------ */
  function updateBadges() {
    const unreadSum = conversations.reduce((acc, c) => acc + Number(c.unreadCount || 0), 0);
    const reqInCount = incomingRequests.length;

    const inboxBadge = document.getElementById("badge-tab-inbox");
    if (inboxBadge) {
      if (unreadSum > 0) {
        inboxBadge.textContent = String(unreadSum);
        inboxBadge.classList.remove("hidden");
        inboxBadge.classList.add("inline-flex");
      } else {
        inboxBadge.classList.add("hidden");
        inboxBadge.classList.remove("inline-flex");
      }
    }

    const reqBadge = document.getElementById("badge-tab-requests");
    if (reqBadge) {
      if (reqInCount > 0) {
        reqBadge.textContent = String(reqInCount);
        reqBadge.classList.remove("hidden");
        reqBadge.classList.add("inline-flex");
      } else {
        reqBadge.classList.add("hidden");
        reqBadge.classList.remove("inline-flex");
      }
    }

    const st = DuitKu.loadState();
    const followPend = Math.max(0, Number(st?.socialSummary?.pendingFollowRequests) || 0);
    const toSocial = document.getElementById("chat-to-social-badge");
    if (toSocial) {
      if (followPend > 0) {
        toSocial.textContent = String(followPend);
        toSocial.classList.remove("hidden");
        toSocial.classList.add("inline-flex");
      } else {
        toSocial.classList.add("hidden");
        toSocial.classList.remove("inline-flex");
      }
    }
  }

  function renderConversationsList() {
    const wrap = document.getElementById("chat-conversations-list");
    if (!wrap) return;
    const esc = DuitKu.escapeHtml;

    if (!conversations.length) {
      wrap.innerHTML = `
        <div class="py-10 px-3 text-center flex flex-col items-center gap-1.5">
          <div class="w-11 h-11 rounded-full bg-surface-container text-primary flex items-center justify-center">
            <span class="material-symbols-outlined text-[22px]">forum</span>
          </div>
          <p class="font-label-md text-label-md text-primary font-bold">Belum Ada Obrolan Aktif</p>
          <p class="font-body-sm text-body-sm text-on-surface-variant max-w-xs">Ketik \`@username\` teman di kotak atas atau pilih teman dari tab Koneksi &amp; Profil.</p>
        </div>`;
      return;
    }

    wrap.innerHTML = conversations
      .map((c) => {
        const isSelected = activeConv && activeConv.conversationUuid === c.conversationUuid;
        const cardCls = isSelected
          ? "bg-secondary-container/45 ring-1 ring-secondary/30"
          : "bg-surface-container-low/60 hover:bg-surface-container-low";
        const timeStr = formatShortTime(c.lastMessageAt || c.updatedAt);
        return `
          <button type="button" data-open-conv="${esc(c.conversationUuid)}" class="w-full p-2.5 rounded-xl ${cardCls} flex items-center justify-between gap-2.5 text-left transition-all">
            <div class="flex items-center gap-2.5 min-w-0 flex-1">
              ${renderAvatarBox(c.peer.avatarUrl, c.peer.displayName, "w-10 h-10", "text-[19px]")}
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1 min-w-0">
                  <span class="font-label-md text-label-md text-primary font-bold truncate">${esc(c.peer.displayName)}</span>
                  ${DuitKu.renderVerifiedBadge(c.peer.verifiedRole)}
                  ${
                    c.isMuted
                      ? `<span class="material-symbols-outlined text-[14px] text-outline shrink-0" title="Dibisukan">notifications_off</span>`
                      : ""
                  }
                </div>
                <div class="flex items-center gap-1 text-on-surface-variant mt-0.5">
                  <span class="material-symbols-outlined text-[12px] text-secondary shrink-0">lock</span>
                  <span class="font-body-sm text-[12px] truncate">@${esc(c.peer.username)}</span>
                </div>
              </div>
            </div>
            <div class="flex flex-col items-end gap-1 shrink-0">
              <span class="font-label-sm text-[10px] text-outline">${esc(timeStr)}</span>
              ${
                c.unreadCount > 0
                  ? `<span class="min-w-[18px] h-[18px] px-1 rounded-full bg-secondary text-on-secondary font-label-sm text-[10px] font-bold inline-flex items-center justify-center">${c.unreadCount}</span>`
                  : ""
              }
            </div>
          </button>`;
      })
      .join("");
  }

  function renderRequestsList() {
    const inWrap = document.getElementById("chat-requests-incoming-list");
    const outWrap = document.getElementById("chat-requests-outgoing-list");
    const inPill = document.getElementById("chat-req-in-pill");
    const outPill = document.getElementById("chat-req-out-pill");
    if (!inWrap || !outWrap) return;
    const esc = DuitKu.escapeHtml;

    if (inPill) inPill.textContent = String(incomingRequests.length);
    if (outPill) outPill.textContent = String(outgoingRequests.length);

    inWrap.innerHTML = incomingRequests.length
      ? incomingRequests
          .map(
            (c) => `
            <div class="p-2.5 rounded-xl bg-surface-container-low flex flex-col gap-2">
              <button type="button" data-open-conv="${esc(c.conversationUuid)}" class="flex items-center gap-2.5 text-left min-w-0">
                ${renderAvatarBox(c.peer.avatarUrl, c.peer.displayName, "w-9 h-9", "text-[18px]")}
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-1">
                    <span class="font-label-md text-label-md text-primary font-bold truncate">${esc(c.peer.displayName)}</span>
                    ${DuitKu.renderVerifiedBadge(c.peer.verifiedRole)}
                  </div>
                  <span class="font-body-sm text-[12px] text-on-surface-variant block truncate">@${esc(c.peer.username)} • ${c.messagesSent} pesan perkenalan</span>
                </div>
              </button>
              <div class="grid grid-cols-3 gap-1.5">
                <button type="button" data-open-conv="${esc(c.conversationUuid)}" class="py-1.5 px-2 rounded-lg bg-surface-container-lowest text-primary font-label-sm text-[11px] font-bold text-center">
                  Baca
                </button>
                <button type="button" data-accept-conv="${esc(c.conversationUuid)}" class="py-1.5 px-2 rounded-lg bg-primary-container text-on-primary font-label-sm text-[11px] font-bold text-center">
                  Terima
                </button>
                <button type="button" data-reject-conv="${esc(c.conversationUuid)}" class="py-1.5 px-2 rounded-lg bg-error-container/50 text-on-error-container font-label-sm text-[11px] font-bold text-center">
                  Tolak
                </button>
              </div>
            </div>`
          )
          .join("")
      : `<p class="font-body-sm text-body-sm text-on-surface-variant py-3 text-center">Tidak ada permintaan pesan masuk.</p>`;

    outWrap.innerHTML = outgoingRequests.length
      ? outgoingRequests
          .map(
            (c) => `
            <button type="button" data-open-conv="${esc(c.conversationUuid)}" class="w-full p-2.5 rounded-xl bg-surface-container-low hover:bg-surface-container flex items-center justify-between gap-2 text-left transition-colors">
              <div class="flex items-center gap-2.5 min-w-0">
                ${renderAvatarBox(c.peer.avatarUrl, c.peer.displayName, "w-9 h-9", "text-[18px]")}
                <div class="min-w-0">
                  <span class="font-label-md text-label-md text-primary font-bold block truncate">${esc(c.peer.displayName)}</span>
                  <span class="font-body-sm text-[12px] text-on-surface-variant block truncate">@${esc(c.peer.username)}</span>
                </div>
              </div>
              <span class="px-2 py-0.5 rounded-full bg-secondary-container text-primary font-label-sm text-[10px] font-bold shrink-0">
                Sisa ${c.remainingQuota ?? 0}/3
              </span>
            </button>`
          )
          .join("")
      : `<p class="font-body-sm text-body-sm text-on-surface-variant py-3 text-center">Belum ada permintaan terkirim.</p>`;
  }

  function getChatListCacheKey() {
    const uid = DuitKu.loadState()?.user?.id || "anon";
    return `duitku_chat_lists_v1_${uid}`;
  }

  function hydrateCachedChatLists() {
    try {
      const raw = localStorage.getItem(getChatListCacheKey());
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.conversations)) conversations = parsed.conversations;
      if (Array.isArray(parsed?.incomingRequests)) incomingRequests = parsed.incomingRequests;
      if (Array.isArray(parsed?.outgoingRequests)) outgoingRequests = parsed.outgoingRequests;
      updateBadges();
      renderConversationsList();
      renderRequestsList();
    } catch (_) {}
  }

  async function refreshAllLists() {
    const [convRes, reqRes] = await Promise.all([
      DuitKu.api.chat.listConversations(),
      DuitKu.api.chat.listRequests()
    ]);
    conversations = convRes.conversations || [];
    incomingRequests = reqRes.incoming || [];
    outgoingRequests = reqRes.outgoing || [];
    try {
      localStorage.setItem(
        getChatListCacheKey(),
        JSON.stringify({ conversations, incomingRequests, outgoingRequests })
      );
    } catch (_) {}
    updateBadges();
    renderConversationsList();
    renderRequestsList();
  }

  /* ------------------------------------------------------------------------
   * Active Thread Header, Messages, & Realtime Lifecycle
   * ------------------------------------------------------------------------ */
  function updateThreadHeaderUi() {
    if (!activeConv) return;
    const esc = DuitKu.escapeHtml;
    const avatarBox = document.getElementById("thread-peer-avatar");
    if (avatarBox) {
      avatarBox.innerHTML = renderAvatarInner(
        activeConv.peer.avatarUrl,
        activeConv.peer.displayName,
        "text-[20px]"
      );
    }
    document.getElementById("thread-peer-name").textContent = activeConv.peer.displayName;
    document.getElementById("thread-peer-verified").innerHTML = DuitKu.renderVerifiedBadge(
      activeConv.peer.verifiedRole
    );

    const dot = document.getElementById("thread-online-dot");
    const sub = document.getElementById("thread-peer-subtitle");
    const showOnline = Boolean(activeConv.realtimePrivacy?.showOnlineStatus && peerIsOnline);
    if (dot) dot.classList.toggle("hidden", !showOnline);

    if (sub) {
      if (peerIsTyping && activeConv.realtimePrivacy?.showTypingIndicator) {
        sub.textContent = "sedang mengetik...";
        sub.className = "font-label-sm text-label-sm text-secondary font-bold truncate";
      } else if (showOnline) {
        sub.textContent = `Online • @${activeConv.peer.username}`;
        sub.className = "font-label-sm text-label-sm text-secondary font-semibold truncate";
      } else {
        sub.textContent = `@${activeConv.peer.username} • Terenkripsi E2EE`;
        sub.className = "font-label-sm text-label-sm text-on-surface-variant truncate";
      }
    }

    const muteIcon = document.getElementById("icon-mute-chat");
    if (muteIcon) {
      muteIcon.textContent = activeConv.isMuted ? "notifications_off" : "notifications";
    }

    // Verified Staff Official Contact Transparency Banner
    const officialBanner = document.getElementById("chat-official-contact-banner");
    const officialTitle = document.getElementById("official-banner-title");
    const officialReason = document.getElementById("official-banner-reason");
    const officialActions = document.getElementById("official-banner-recipient-actions");
    if (officialBanner) {
      if (activeConv.adminContact && activeConv.adminContact.isOfficial) {
        const ac = activeConv.adminContact;
        const catLabel = OFFICIAL_CATEGORY_LABELS[ac.category] || ac.category;
        officialBanner.classList.remove("hidden");
        officialBanner.classList.add("flex");
        if (officialTitle) {
          officialTitle.textContent = ac.isEmergencyOverride
            ? `Kontak Investigasi Darurat Ter-audit (${catLabel})`
            : `Kontak Resmi Staf Terverifikasi • ${catLabel}`;
        }
        if (officialReason) {
          officialReason.textContent = `Alasan kontak tercatat: "${ac.reason}"`;
        }
        if (officialActions) {
          officialActions.classList.toggle("hidden", Boolean(ac.initiatedByStaffMe));
        }
      } else {
        officialBanner.classList.add("hidden");
        officialBanner.classList.remove("flex");
      }
    }

    // Request banner & composer availability
    const reqBanner = document.getElementById("chat-request-banner");
    const reqText = document.getElementById("chat-request-banner-text");
    const reqActions = document.getElementById("chat-request-banner-actions");
    const composerInput = document.getElementById("chat-composer-input");
    const sendBtn = document.getElementById("btn-send-encrypted-msg");

    if (activeConv.state === "PENDING_REQUEST") {
      reqBanner.classList.remove("hidden");
      reqBanner.classList.add("flex");
      if (!activeConv.initiatedByMe) {
        reqText.textContent = `Permintaan pesan terenkripsi dari @${activeConv.peer.username}. Setujui untuk mulai membalas percakapan.`;
        reqActions.classList.remove("hidden");
        reqActions.classList.add("flex");
      } else {
        const rem = Number(activeConv.remainingQuota ?? 0);
        reqText.textContent =
          rem > 0
            ? `Menunggu persetujuan @${activeConv.peer.username} • Sisa kuota perkenalan: ${rem} dari 3 pesan teks.`
            : `Batas 3 pesan perkenalan telah tercapai. Menunggu @${activeConv.peer.username} menyetujui permintaan chat.`;
        reqActions.classList.add("hidden");
        reqActions.classList.remove("flex");
      }
    } else {
      reqBanner.classList.add("hidden");
      reqBanner.classList.remove("flex");
    }

    const transportReady = Boolean(sbTransport);
    const canCompose = Boolean(activeConv.canSend && transportReady);
    const canAttachMedia = Boolean(
      canCompose &&
        activeConv.state === "ACTIVE" &&
        activeConv.canSendMedia !== false
    );
    const attachBtn = document.getElementById("btn-attach-media");
    if (attachBtn) {
      attachBtn.classList.toggle("opacity-45", !canAttachMedia);
      attachBtn.setAttribute("aria-disabled", canAttachMedia ? "false" : "true");
    }

    if (composerInput && sendBtn) {
      composerInput.disabled = !canCompose;
      sendBtn.disabled = !canCompose || isUploadingMedia;
      sendBtn.classList.toggle("opacity-50", !canCompose || isUploadingMedia);
      sendBtn.classList.toggle("cursor-not-allowed", !canCompose || isUploadingMedia);
      if (!transportReady) {
        composerInput.placeholder = "Aktifkan konfigurasi Supabase untuk mengirim pesan...";
      } else if (!activeConv.canSend) {
        composerInput.placeholder = !activeConv.initiatedByMe
          ? "Setujui permintaan pesan di atas untuk membalas..."
          : "Kuota 3 pesan perkenalan habis — menunggu persetujuan...";
      } else if (stagedMedia) {
        composerInput.placeholder = "Tambahkan keterangan foto/video (opsional)...";
      } else {
        composerInput.placeholder = "Tulis pesan terenkripsi...";
      }
    }
  }

  /* ------------------------------------------------------------------------
   * Phase 4: Client-Side E2EE Media Lifecycle, Lazy Decryption & Lightbox
   * ------------------------------------------------------------------------ */
  function revokeActiveThreadMediaUrls() {
    if (mediaLazyObserver) {
      mediaLazyObserver.disconnect();
      mediaLazyObserver = null;
    }
    for (const url of mediaThumbUrlCache.values()) {
      try {
        URL.revokeObjectURL(url);
      } catch (_) {}
    }
    for (const url of mediaMainUrlCache.values()) {
      try {
        URL.revokeObjectURL(url);
      } catch (_) {}
    }
    mediaThumbUrlCache.clear();
    mediaMainUrlCache.clear();
    mediaInflightDownloads.clear();
  }

  function clearStagedMedia({ cancelInFlight = true } = {}) {
    if (cancelInFlight && activeUploadAbort) {
      try {
        activeUploadAbort();
      } catch (_) {}
      activeUploadAbort = null;
    }
    if (stagedMedia && stagedMedia.previewUrl) {
      try {
        URL.revokeObjectURL(stagedMedia.previewUrl);
      } catch (_) {}
    }
    stagedMedia = null;
    isUploadingMedia = false;

    const bar = document.getElementById("chat-media-stage-bar");
    const progWrap = document.getElementById("chat-media-progress-wrap");
    const retryBtn = document.getElementById("btn-retry-staged-media");
    const fileInput = document.getElementById("chat-media-file-input");
    if (bar) {
      bar.classList.add("hidden");
      bar.classList.remove("flex");
    }
    if (progWrap) {
      progWrap.classList.add("hidden");
      progWrap.classList.remove("flex");
    }
    if (retryBtn) retryBtn.classList.add("hidden");
    if (fileInput) fileInput.value = "";
    updateThreadHeaderUi();
  }

  function updateStagedProgressUi({ visible, percent = 0, label = "" }) {
    const wrap = document.getElementById("chat-media-progress-wrap");
    const bar = document.getElementById("chat-media-progress-bar");
    const lbl = document.getElementById("chat-media-progress-label");
    const pct = document.getElementById("chat-media-progress-pct");
    if (!wrap) return;
    if (!visible) {
      wrap.classList.add("hidden");
      wrap.classList.remove("flex");
      return;
    }
    wrap.classList.remove("hidden");
    wrap.classList.add("flex");
    const safePct = Math.max(0, Math.min(100, Math.round(percent)));
    if (bar) bar.style.width = `${safePct}%`;
    if (lbl && label) lbl.textContent = label;
    if (pct) pct.textContent = `${safePct}%`;
  }

  async function handleSelectMediaFile(file) {
    if (!file || !activeConv) return;
    if (!window.DuitKuE2EEMedia) {
      DuitKu.showToast("Modul enkripsi media belum termuat.", "error");
      return;
    }

    clearStagedMedia();
    try {
      const prepared = await DuitKuE2EEMedia.prepareMediaFile(file);
      stagedMedia = prepared;

      const bar = document.getElementById("chat-media-stage-bar");
      const thumbBox = document.getElementById("staged-media-thumb-box");
      const titleEl = document.getElementById("staged-media-title");
      const metaEl = document.getElementById("staged-media-meta");
      const retryBtn = document.getElementById("btn-retry-staged-media");

      if (thumbBox) {
        if (prepared.previewUrl) {
          thumbBox.innerHTML = `<img src="${DuitKu.escapeHtml(
            prepared.previewUrl
          )}" alt="Pratinjau" class="w-full h-full object-cover" />`;
        } else {
          thumbBox.innerHTML = `<span class="material-symbols-outlined text-[20px]">${
            prepared.kind === "video" ? "videocam" : "image"
          }</span>`;
        }
      }

      if (titleEl) {
        titleEl.textContent =
          prepared.kind === "video"
            ? `Video Terenkripsi • ${prepared.fileName}`
            : `Foto Terkompresi • ${prepared.fileName}`;
      }

      if (metaEl) {
        const sizeLabel = DuitKuE2EEMedia.formatBytes(prepared.compressedSize);
        const savedNote =
          prepared.kind === "image" && prepared.originalSize > prepared.compressedSize * 1.15
            ? ` (dari ${DuitKuE2EEMedia.formatBytes(prepared.originalSize)}, EXIF dihapus)`
            : prepared.kind === "image"
            ? " (metadata EXIF/GPS dihapus)"
            : prepared.durationSec
            ? ` • ${prepared.durationSec} dtk`
            : "";
        metaEl.textContent = `${sizeLabel}${savedNote} • ${prepared.width}×${prepared.height}`;
      }

      if (retryBtn) retryBtn.classList.add("hidden");
      updateStagedProgressUi({ visible: false });
      if (bar) {
        bar.classList.remove("hidden");
        bar.classList.add("flex");
      }
      updateThreadHeaderUi();
    } catch (err) {
      DuitKu.showToast(err.message || "Gagal memproses file media.", "error");
    }
  }

  function formatRemainingExpiryShort(expiresIso) {
    if (!expiresIso) return "";
    const diffMs = new Date(expiresIso).getTime() - Date.now();
    if (!Number.isFinite(diffMs) || diffMs <= 0) return "Kedaluwarsa";
    const hours = Math.ceil(diffMs / 3600000);
    if (hours <= 48) return `${hours}j`;
    const days = Math.ceil(hours / 24);
    return `${days}h`;
  }

  function isMediaExpiredOrDeleted(media) {
    if (!media || !media.mediaUuid) return true;
    if (deletedOrExpiredMediaSet.has(media.mediaUuid)) return true;
    if (media.expiresAt && new Date(media.expiresAt).getTime() <= Date.now()) {
      return true;
    }
    return false;
  }

  async function ensureDecryptedMediaUrl(media, convUuid, role = "thumb") {
    const mediaUuid = String(media.mediaUuid || "").toLowerCase();
    const isThumb = role === "thumb";
    const cache = isThumb ? mediaThumbUrlCache : mediaMainUrlCache;
    if (cache.has(mediaUuid)) return cache.get(mediaUuid);

    const objectKey = isThumb ? media.thumbObjectKey : media.objectKey;
    const keyB64Url = isThumb ? media.thumbKey : media.fileKey;
    const ivB64Url = isThumb ? media.thumbIv : media.fileIv;
    const expectedSha = isThumb ? media.thumbSha256 : media.sha256;

    if (!objectKey || !keyB64Url || !ivB64Url) {
      if (isThumb && media.objectKey && media.fileKey && media.kind === "image") {
        return ensureDecryptedMediaUrl(media, convUuid, "main");
      }
      throw new Error("Parameter kunci dekripsi media E2EE tidak lengkap.");
    }

    const inflightKey = `${mediaUuid}:${role}`;
    if (mediaInflightDownloads.has(inflightKey)) {
      return mediaInflightDownloads.get(inflightKey);
    }

    const task = (async () => {
      let directDownloadUrl = null;
      if (media.provider === "s3") {
        const statusRes = await DuitKu.api.media.getAttachment(mediaUuid);
        directDownloadUrl = isThumb
          ? statusRes.attachment?.thumbDownloadUrl
          : statusRes.attachment?.mainDownloadUrl;
      }

      const cipherBytes = await DuitKuE2EEMedia.downloadCiphertextDirect({
        storageProvider: media.provider || "supabase",
        bucketName: media.bucket || "chat-media-e2ee",
        objectKey,
        supabaseSession: sbSessionInfo,
        directDownloadUrl
      });

      const plainBytes = await DuitKuE2EEMedia.decryptBytesAesGcm(cipherBytes, {
        keyB64Url,
        ivB64Url,
        expectedSha256Hex: expectedSha || null,
        convUuid,
        mediaUuid,
        role: isThumb ? "thumb" : "main"
      });

      const outMime = isThumb ? "image/jpeg" : media.mime || "application/octet-stream";
      const blob = new Blob([plainBytes], { type: outMime });
      const blobUrl = URL.createObjectURL(blob);
      cache.set(mediaUuid, blobUrl);
      return blobUrl;
    })();

    mediaInflightDownloads.set(inflightKey, task);
    try {
      return await task;
    } catch (err) {
      if (err && (err.isGone || err.status === 410 || err.status === 404)) {
        deletedOrExpiredMediaSet.add(mediaUuid);
      }
      throw err;
    } finally {
      mediaInflightDownloads.delete(inflightKey);
    }
  }

  function findMediaByUuidInThread(mediaUuid) {
    const clean = String(mediaUuid || "").toLowerCase();
    for (const m of renderedMessages) {
      const med = m.decrypted?.ok ? m.decrypted?.payload?.media : null;
      if (med && String(med.mediaUuid || "").toLowerCase() === clean) {
        return { message: m, media: med };
      }
    }
    return null;
  }

  function observeLazyMediaThumbnails() {
    if (!activeConv) return;
    if (mediaLazyObserver) {
      mediaLazyObserver.disconnect();
    }

    const loadThumbForEl = async (el) => {
      const mediaUuid = el.getAttribute("data-lazy-media-uuid");
      if (!mediaUuid || el.getAttribute("data-thumb-loaded") === "1") return;
      const found = findMediaByUuidInThread(mediaUuid);
      if (!found || isMediaExpiredOrDeleted(found.media)) return;

      el.setAttribute("data-thumb-loaded", "1");
      try {
        const thumbUrl = await ensureDecryptedMediaUrl(
          found.media,
          activeConv.conversationUuid,
          found.media.thumbObjectKey ? "thumb" : "main"
        );
        const img = el.querySelector("img[data-media-thumb-img]");
        const placeholder = el.querySelector("[data-media-thumb-placeholder]");
        if (img) {
          img.src = thumbUrl;
          img.classList.remove("hidden");
        }
        if (placeholder) {
          placeholder.classList.add("hidden");
        }
      } catch (err) {
        if (err && err.isGone) {
          renderMessageStream(false);
        }
      }
    };

    const targets = document.querySelectorAll("[data-lazy-media-uuid]");
    if (!targets.length) return;

    if (!("IntersectionObserver" in window)) {
      targets.forEach((el) => loadThumbForEl(el));
      return;
    }

    mediaLazyObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            mediaLazyObserver.unobserve(entry.target);
            loadThumbForEl(entry.target);
          }
        });
      },
      {
        root: document.getElementById("chat-messages-list"),
        rootMargin: "160px"
      }
    );

    targets.forEach((el) => mediaLazyObserver.observe(el));
  }

  function renderMediaBubbleHtml(m, media, isMine) {
    const esc = DuitKu.escapeHtml;
    const mediaUuid = String(media.mediaUuid || "").toLowerCase();

    if (isMediaExpiredOrDeleted(media)) {
      return `
        <div class="mb-1.5 px-3 py-2.5 rounded-xl ${
          isMine ? "bg-black/20 text-on-primary/85" : "bg-surface-container-low text-on-surface-variant"
        } flex items-center gap-2">
          <span class="material-symbols-outlined text-[18px] opacity-80">hide_image</span>
          <span class="font-body-sm text-[12px] italic">Lampiran media terenkripsi telah dihapus atau masa simpannya berakhir.</span>
        </div>`;
    }

    const cachedThumb =
      mediaThumbUrlCache.get(mediaUuid) ||
      (media.kind === "image" ? mediaMainUrlCache.get(mediaUuid) : null) ||
      "";
    const cachedVideoUrl = media.kind === "video" ? mediaMainUrlCache.get(mediaUuid) : "";
    const sizeStr = window.DuitKuE2EEMedia
      ? DuitKuE2EEMedia.formatBytes(media.size || media.encryptedSize || 0)
      : "";
    const expStr = formatRemainingExpiryShort(media.expiresAt);
    const deleteBtnHtml = isMine
      ? `<button type="button" data-delete-media-uuid="${esc(
          mediaUuid
        )}" title="Hapus media terenkripsi dari penyimpanan" class="px-1.5 py-0.5 rounded bg-black/45 hover:bg-error text-white font-label-sm text-[10px] font-bold inline-flex items-center gap-0.5 transition-colors">
           <span class="material-symbols-outlined text-[12px]">delete</span>
           <span>Hapus</span>
         </button>`
      : "";

    if (media.kind === "video" && cachedVideoUrl) {
      return `
        <div class="mb-1.5 rounded-xl overflow-hidden bg-black relative">
          <video src="${esc(cachedVideoUrl)}" controls playsinline class="w-full max-h-64 object-contain bg-black"></video>
          <div class="px-2.5 py-1.5 bg-black/75 text-white flex items-center justify-between gap-2 text-[10px] font-label-sm">
            <span>Video E2EE • ${esc(sizeStr)}${expStr ? ` • ${esc(expStr)}` : ""}</span>
            ${deleteBtnHtml}
          </div>
        </div>`;
    }

    const actionAttr =
      media.kind === "video"
        ? `data-play-video-uuid="${esc(mediaUuid)}"`
        : `data-open-image-uuid="${esc(mediaUuid)}"`;

    return `
      <div class="mb-1.5 rounded-xl overflow-hidden border ${
        isMine ? "border-white/15 bg-black/20" : "border-outline-variant/25 bg-surface-container-low"
      } relative group" data-lazy-media-uuid="${esc(mediaUuid)}" ${
        cachedThumb ? 'data-thumb-loaded="1"' : ""
      }>
        <button type="button" ${actionAttr} class="w-full block relative text-left focus:outline-none">
          <img data-media-thumb-img src="${esc(cachedThumb)}" alt="Lampiran Terenkripsi E2EE" class="${
            cachedThumb ? "" : "hidden "
          }w-full max-h-60 min-h-[132px] object-cover block" />
          <div data-media-thumb-placeholder class="${
            cachedThumb ? "hidden " : ""
          }w-full h-36 flex flex-col items-center justify-center gap-1 px-4 text-center">
            <span class="material-symbols-outlined text-[24px] opacity-80">${
              media.kind === "video" ? "movie" : "encrypted"
            }</span>
            <span class="font-label-sm text-[11px] opacity-85">Mendekripsi pratinjau E2EE...</span>
          </div>
          ${
            media.kind === "video"
              ? `<div class="absolute inset-0 flex items-center justify-center bg-black/30">
                   <div class="w-11 h-11 rounded-full bg-black/65 text-white flex items-center justify-center shadow-lg">
                     <span class="material-symbols-outlined text-[24px]">play_arrow</span>
                   </div>
                 </div>`
              : ""
          }
        </button>
        <div class="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[10px] font-label-sm ${
          isMine ? "bg-black/25 text-on-primary/90" : "bg-surface-container text-on-surface-variant"
        }">
          <span class="truncate">${media.kind === "video" ? "Video E2EE" : "Foto E2EE"}${
            sizeStr ? ` • ${esc(sizeStr)}` : ""
          }${expStr ? ` • Exp ${esc(expStr)}` : ""}</span>
          ${deleteBtnHtml}
        </div>
      </div>`;
  }

  async function openImageInLightbox(mediaUuid) {
    if (!activeConv) return;
    const found = findMediaByUuidInThread(mediaUuid);
    if (!found) return;

    const modal = document.getElementById("modal-media-lightbox");
    const imgEl = document.getElementById("lightbox-media-img");
    const capEl = document.getElementById("lightbox-media-caption");
    const dlBtn = document.getElementById("btn-download-lightbox-media");
    if (!modal || !imgEl) return;

    const thumbFallback = mediaThumbUrlCache.get(String(mediaUuid).toLowerCase()) || "";
    imgEl.src = thumbFallback;
    if (capEl) {
      const caption = String(found.message.decrypted?.payload?.text || "").trim();
      capEl.textContent = caption || `Foto Terenkripsi E2EE • @${activeConv.peer.username}`;
    }
    modal.classList.remove("hidden");
    modal.classList.add("flex");

    try {
      const fullUrl = await ensureDecryptedMediaUrl(
        found.media,
        activeConv.conversationUuid,
        "main"
      );
      imgEl.src = fullUrl;
      if (dlBtn) {
        dlBtn.href = fullUrl;
        const ext = found.media.mime === "image/png" ? "png" : "jpg";
        dlBtn.setAttribute("download", `duitku-e2ee-${mediaUuid.slice(0, 8)}.${ext}`);
      }
    } catch (err) {
      closeMediaLightbox();
      if (err && err.isGone) renderMessageStream(false);
      DuitKu.showToast(err.message || "Gagal mendekripsi foto resolusi penuh.", "error");
    }
  }

  function closeMediaLightbox() {
    const modal = document.getElementById("modal-media-lightbox");
    const imgEl = document.getElementById("lightbox-media-img");
    if (modal) {
      modal.classList.add("hidden");
      modal.classList.remove("flex");
    }
    if (imgEl) imgEl.src = "";
  }

  async function decryptAndPlayInlineVideo(mediaUuid) {
    if (!activeConv) return;
    const found = findMediaByUuidInThread(mediaUuid);
    if (!found) return;

    try {
      DuitKu.showToast("Mengunduh & mendekripsi video E2EE...", "info", 2200);
      await ensureDecryptedMediaUrl(found.media, activeConv.conversationUuid, "main");
      renderMessageStream(false);
    } catch (err) {
      if (err && err.isGone) renderMessageStream(false);
      DuitKu.showToast(err.message || "Gagal mendekripsi video.", "error");
    }
  }

  async function handleSenderDeleteMedia(mediaUuid) {
    if (!mediaUuid) return;
    if (!window.confirm("Hapus file terenkripsi ini secara permanen dari penyimpanan cloud?")) {
      return;
    }
    try {
      await DuitKu.api.media.deleteAttachment(mediaUuid);
      const clean = String(mediaUuid).toLowerCase();
      deletedOrExpiredMediaSet.add(clean);
      if (mediaThumbUrlCache.has(clean)) {
        URL.revokeObjectURL(mediaThumbUrlCache.get(clean));
        mediaThumbUrlCache.delete(clean);
      }
      if (mediaMainUrlCache.has(clean)) {
        URL.revokeObjectURL(mediaMainUrlCache.get(clean));
        mediaMainUrlCache.delete(clean);
      }
      renderMessageStream(false);
      DuitKu.showToast("File media terenkripsi telah dihapus permanen dari server.", "success");
    } catch (err) {
      DuitKu.showToast(err.message || "Gagal menghapus lampiran media.", "error");
    }
  }

  function renderMessageStream(scrollToBottom = false) {
    const listEl = document.getElementById("chat-messages-list");
    if (!listEl) return;
    const esc = DuitKu.escapeHtml;

    if (!renderedMessages.length) {
      listEl.innerHTML = `
        <div class="my-auto py-8 text-center flex flex-col items-center gap-1.5">
          <div class="w-10 h-10 rounded-full bg-secondary-container/60 text-primary flex items-center justify-center">
            <span class="material-symbols-outlined text-[20px]">lock</span>
          </div>
          <p class="font-label-md text-label-md text-primary font-bold">Kunci Sesi E2EE Siap</p>
          <p class="font-body-sm text-body-sm text-on-surface-variant max-w-xs">
            Kirim pesan teks, foto, atau video terenkripsi kepada @${esc(
              activeConv?.peer?.username || "teman"
            )}. Setiap paket dibungkus kunci unik AES-256-GCM.
          </p>
        </div>`;
      return;
    }

    const peerReadMs =
      activeConv?.realtimePrivacy?.showReadReceipts && peerLastReadAt
        ? new Date(peerLastReadAt).getTime()
        : 0;

    listEl.innerHTML = renderedMessages
      .map((m) => {
        const isMine = m.senderUuid === myPublicUuid;
        const timeStr = formatShortTime(m.createdAt);
        const msgTimeMs = m.createdAt ? new Date(m.createdAt).getTime() : 0;
        const isReadByPeer = isMine && peerReadMs > 0 && msgTimeMs > 0 && peerReadMs >= msgTimeMs;

        let bodyHtml;
        if (m.decrypted && m.decrypted.ok && m.decrypted.payload) {
          const payload = m.decrypted.payload;
          const mediaHtml =
            payload.media && payload.media.mediaUuid
              ? renderMediaBubbleHtml(m, payload.media, isMine)
              : "";
          const text = String(payload.text || "");
          const textHtml = text
            ? `<p class="font-body-md text-[14px] leading-relaxed whitespace-pre-wrap break-words">${esc(
                text
              )}</p>`
            : "";
          bodyHtml = `${mediaHtml}${textHtml}`;
        } else {
          bodyHtml = `<p class="font-body-sm text-[12px] italic opacity-85 flex items-center gap-1">
            <span class="material-symbols-outlined text-[14px]">key_off</span>
            <span>Pesan dienkripsi untuk sesi perangkat sebelumnya (pulihkan Cadangan Kunci PIN untuk membuka).</span>
          </p>`;
        }

        const receiptHtml = isMine
          ? m.sending
            ? `<span class="material-symbols-outlined text-[13px] opacity-65 animate-pulse" title="Mengirim ke Supabase...">schedule</span>`
            : `<span class="material-symbols-outlined text-[14px] ${
                isReadByPeer ? "text-secondary-container" : "opacity-75"
              }" title="${isReadByPeer ? "Dibaca" : "Terkirim Terenkripsi"}">${
                isReadByPeer ? "done_all" : "check"
              }</span>`
          : "";

        return `
          <div class="flex ${isMine ? "justify-end" : "justify-start"}">
            <div class="max-w-[84%] sm:max-w-[72%] rounded-2xl px-3.5 py-2.5 shadow-sm ${
              isMine
                ? "bg-primary-container text-on-primary rounded-br-md"
                : "bg-surface-container-lowest text-on-surface border border-outline-variant/20 rounded-bl-md"
            }">
              ${bodyHtml}
              <div class="flex items-center justify-end gap-1.5 mt-1 ${
                isMine ? "text-on-primary/75" : "text-outline"
              }">
                ${
                  !isMine
                    ? `<button type="button" data-report-msg-id="${esc(
                        m.id
                      )}" title="Laporkan pesan ini dengan bukti E2EE" class="inline-flex items-center gap-0.5 text-[10px] hover:text-error transition-colors mr-1"><span class="material-symbols-outlined text-[12px]">flag</span><span>Laporkan</span></button>`
                    : ""
                }
                <span class="material-symbols-outlined text-[11px]" title="Terverifikasi ECDSA P-256">lock</span>
                <span class="font-label-sm text-[10px]">${esc(timeStr)}</span>
                ${receiptHtml}
              </div>
            </div>
          </div>`;
      })
      .join("");

    if (scrollToBottom) {
      listEl.scrollTop = listEl.scrollHeight;
    }

    observeLazyMediaThumbnails();
  }

  async function decryptAndNormalizeRows(rawRows) {
    const out = [];
    for (const row of rawRows) {
      const dec = await DuitKuE2EE.decryptMessageRow(row, myPublicUuid);
      out.push({
        id: String(row.id).toLowerCase(),
        createdAt: row.created_at || row.createdAt || new Date().toISOString(),
        senderUuid: String(row.sender_uuid || row.senderUuid || "").toLowerCase(),
        decrypted: dec,
        raw: row
      });
    }
    return out;
  }

  async function markActiveThreadReadIfNeeded({ immediateApiSync = true } = {}) {
    if (!activeConv) return;
    const convUuid = activeConv.conversationUuid;
    try {
      // 1. Zero-Vercel-cost Realtime Read Receipt via Supabase directly
      if (sbTransport && activeConv.realtimePrivacy?.showReadReceipts && renderedMessages.length > 0) {
        const lastMsg = renderedMessages[renderedMessages.length - 1];
        sbTransport
          .upsertMyReadReceipt(convUuid, myPublicUuid, lastMsg.id)
          .catch(() => {});
      }

      // 2. Sync unread badge reset to TiDB (debounced on live stream to conserve Vercel quota)
      const syncTiDbRead = async () => {
        await DuitKu.api.chat.markRead(convUuid);
      };

      activeConv.unreadCount = 0;
      const idx = conversations.findIndex((c) => c.conversationUuid === convUuid);
      if (idx >= 0) conversations[idx].unreadCount = 0;
      updateBadges();
      renderConversationsList();

      if (immediateApiSync) {
        if (markReadDebounceTimer) {
          clearTimeout(markReadDebounceTimer);
          markReadDebounceTimer = null;
        }
        await syncTiDbRead();
      } else if (!markReadDebounceTimer) {
        markReadDebounceTimer = setTimeout(() => {
          markReadDebounceTimer = null;
          syncTiDbRead().catch(() => {});
        }, 12000);
      }
    } catch (_) {}
  }

  async function openConversationByObject(conv) {
    if (!conv) return;
    if (activeRoomSub) {
      activeRoomSub.unsubscribe();
      activeRoomSub = null;
    }
    clearStagedMedia();
    revokeActiveThreadMediaUrls();

    activeConv = conv;
    renderedMessages = [];
    peerLastReadAt = null;
    peerIsOnline = false;
    peerIsTyping = false;

    document.getElementById("chat-thread-empty")?.classList.add("hidden");
    const activeWrap = document.getElementById("chat-thread-active");
    if (activeWrap) {
      activeWrap.classList.remove("hidden");
      activeWrap.classList.add("flex");
    }

    setMobileViewMode("thread");
    renderConversationsList();
    updateThreadHeaderUi();

    const olderBtn = document.getElementById("btn-load-older-messages");
    if (olderBtn) olderBtn.classList.add("hidden");

    // Pre-warm recipient & sender device key bundles in parallel so first message encrypts in ~2ms (0 Vercel wait!)
    if (myPublicUuid && conv.peer?.publicUuid && window.DuitKuE2EE?.prefetchKeyBundles) {
      window.DuitKuE2EE.prefetchKeyBundles(
        myPublicUuid,
        conv.peer.publicUuid,
        conv.conversationUuid,
        conv.state === "ACTIVE"
      );
    }

    if (sbTransport) {
      try {
        const deletedAfterIso = conv.deletedBeforeAt
          ? new Date(conv.deletedBeforeAt).toISOString()
          : null;
        const [rowsDesc, peerRec] = await Promise.all([
          sbTransport.fetchMessages(conv.conversationUuid, {
            limit: PAGE_SIZE,
            afterCreatedAt: deletedAfterIso
          }),
          conv.realtimePrivacy?.showReadReceipts
            ? sbTransport
                .fetchPeerReadReceipt(conv.conversationUuid, conv.peer.publicUuid)
                .catch(() => null)
            : Promise.resolve(null)
        ]);
        const chronological = rowsDesc.slice().reverse();
        renderedMessages = await decryptAndNormalizeRows(chronological);

        if (olderBtn) {
          olderBtn.classList.toggle("hidden", rowsDesc.length < PAGE_SIZE);
        }

        if (peerRec && peerRec.read_at) {
          peerLastReadAt = peerRec.read_at;
        }
      } catch (err) {
        DuitKu.showToast(err.message || "Gagal memuat riwayat pesan terenkripsi.", "warning");
      }

      activeRoomSub = sbTransport.subscribeRoom(conv, {
        async onNewMessage(newRow) {
          if (!activeConv || String(newRow.conversation_id).toLowerCase() !== activeConv.conversationUuid) {
            return;
          }
          const msgId = String(newRow.id || "").toLowerCase();
          const existingOwn = renderedMessages.find((m) => m.id === msgId);
          if (existingOwn) {
            if (existingOwn.sending) {
              existingOwn.sending = false;
              renderMessageStream(false);
            }
            return;
          }
          const [item] = await decryptAndNormalizeRows([newRow]);
          renderedMessages.push(item);
          peerIsTyping = false;
          updateThreadHeaderUi();
          renderMessageStream(true);
          if (item.senderUuid !== myPublicUuid) {
            markActiveThreadReadIfNeeded({ immediateApiSync: false });
          }
        },
        onReadReceipt(receiptRow) {
          if (
            activeConv &&
            String(receiptRow.user_uuid || "").toLowerCase() === activeConv.peer.publicUuid &&
            receiptRow.read_at
          ) {
            peerLastReadAt = receiptRow.read_at;
            renderMessageStream(false);
          }
        },
        onTyping(payload) {
          if (
            activeConv &&
            activeConv.realtimePrivacy?.showTypingIndicator &&
            String(payload.senderUuid || "").toLowerCase() === activeConv.peer.publicUuid
          ) {
            peerIsTyping = true;
            updateThreadHeaderUi();
            if (typingClearTimer) clearTimeout(typingClearTimer);
            typingClearTimer = setTimeout(() => {
              peerIsTyping = false;
              updateThreadHeaderUi();
            }, 3000);
          }
        },
        onPresenceChange(isOnline) {
          peerIsOnline = Boolean(isOnline);
          updateThreadHeaderUi();
        }
      });
    }

    renderMessageStream(true);
    if (conv.unreadCount > 0) {
      markActiveThreadReadIfNeeded({ immediateApiSync: true });
    }
  }

  async function loadOlderMessages() {
    if (!activeConv || !sbTransport || !renderedMessages.length) return;
    const oldest = renderedMessages[0];
    const olderBtn = document.getElementById("btn-load-older-messages");
    if (olderBtn) olderBtn.textContent = "Memuat...";
    try {
      const deletedAfterIso = activeConv.deletedBeforeAt
        ? new Date(activeConv.deletedBeforeAt).toISOString()
        : null;
      const rowsDesc = await sbTransport.fetchMessages(activeConv.conversationUuid, {
        limit: PAGE_SIZE,
        beforeCreatedAt: oldest.createdAt,
        afterCreatedAt: deletedAfterIso
      });
      const olderChron = await decryptAndNormalizeRows(rowsDesc.slice().reverse());
      const existingIds = new Set(renderedMessages.map((m) => m.id));
      const deduped = olderChron.filter((m) => !existingIds.has(m.id));
      renderedMessages = deduped.concat(renderedMessages);
      renderMessageStream(false);
      if (olderBtn) {
        olderBtn.textContent = "Muat Pesan Lama";
        olderBtn.classList.toggle("hidden", rowsDesc.length < PAGE_SIZE);
      }
    } catch (err) {
      if (olderBtn) olderBtn.textContent = "Muat Pesan Lama";
      DuitKu.showToast(err.message || "Gagal memuat pesan lama.", "error");
    }
  }

  async function openConversationWithTarget(targetIdentifier, openOptions = {}) {
    const clean = String(targetIdentifier || "").trim().replace(/^@+/, "");
    if (!clean) return;
    try {
      const res = await DuitKu.api.chat.openConversation(clean, openOptions);
      const conv = res.conversation;
      await refreshAllLists();
      if (conv.state === "PENDING_REQUEST") {
        switchSubTab("requests");
      } else {
        switchSubTab("inbox");
      }
      await openConversationByObject(conv);
    } catch (err) {
      DuitKu.showToast(err.message || "Tidak dapat membuka ruang percakapan.", "error");
    }
  }

  /**
   * Smart Vercel Quota Saver:
   * - PENDING_REQUEST always notifies API (enforces persistent 3-message request quota).
   * - ACTIVE conversation skips redundant push-wake calls if peer is actively online in room
   *   (throttled to 180s) or if a wake ping was already dispatched within the last 45s.
   */
  function shouldDispatchVercelNotifyPing(conv) {
    if (!conv) return false;
    if (conv.state !== "ACTIVE") return true;
    const now = Date.now();
    const lastAt = lastNotifyPingByConv.get(conv.conversationUuid) || 0;
    const minIntervalMs = peerIsOnline ? 180000 : 45000;
    if (now - lastAt < minIntervalMs) {
      return false;
    }
    lastNotifyPingByConv.set(conv.conversationUuid, now);
    return true;
  }

  async function uploadAndConfirmStagedMedia(convUuid) {
    const media = stagedMedia;
    if (!media) return null;

    const ttlSelect = document.getElementById("chat-media-ttl-select");
    const ttlHours = parseInt(ttlSelect?.value || "720", 10) || 720;
    const retryBtn = document.getElementById("btn-retry-staged-media");
    if (retryBtn) retryBtn.classList.add("hidden");

    isUploadingMedia = true;
    updateThreadHeaderUi();
    updateStagedProgressUi({
      visible: true,
      percent: 4,
      label: "Meminta slot unggah terenkripsi..."
    });

    const predictedMainBytes = DuitKuE2EEMedia.predictEncryptedByteLength(
      media.mainBytes.byteLength
    );
    const predictedThumbBytes = media.thumbBytes
      ? DuitKuE2EEMedia.predictEncryptedByteLength(media.thumbBytes.byteLength)
      : null;

    const intentRes = await DuitKu.api.media.createUploadIntent({
      conversationUuid: convUuid,
      mediaKind: media.kind,
      mimeType: media.mimeType,
      encryptedSize: predictedMainBytes,
      thumbEncryptedSize: predictedThumbBytes,
      ttlHours
    });
    const intent = intentRes.intent;

    updateStagedProgressUi({
      visible: true,
      percent: 12,
      label: "Mengenkripsi dengan AES-256-GCM di perangkat..."
    });

    const mainCipher = await DuitKuE2EEMedia.encryptBytesAesGcm(media.mainBytes, {
      convUuid,
      mediaUuid: intent.mediaUuid,
      role: "main"
    });
    const thumbCipher =
      media.thumbBytes && intent.thumbUploadUrl
        ? await DuitKuE2EEMedia.encryptBytesAesGcm(media.thumbBytes, {
            convUuid,
            mediaUuid: intent.mediaUuid,
            role: "thumb"
          })
        : null;

    if (thumbCipher && intent.thumbUploadUrl) {
      const thumbTask = DuitKuE2EEMedia.uploadCiphertextPut(
        intent.thumbUploadUrl,
        thumbCipher.cipherBytes
      );
      activeUploadAbort = thumbTask.abort;
      await thumbTask.promise;
    }

    const mainTask = DuitKuE2EEMedia.uploadCiphertextPut(
      intent.mainUploadUrl,
      mainCipher.cipherBytes,
      {
        onProgress({ percent }) {
          const scaled = 18 + Math.round((percent / 100) * 74);
          updateStagedProgressUi({
            visible: true,
            percent: scaled,
            label: `Mengunggah ciphertext langsung ke penyimpanan...`
          });
        }
      }
    );
    activeUploadAbort = mainTask.abort;
    await mainTask.promise;
    activeUploadAbort = null;

    updateStagedProgressUi({
      visible: true,
      percent: 96,
      label: "Memverifikasi integritas objek..."
    });

    const confirmRes = await DuitKu.api.media.confirmUpload(intent.mediaUuid, {
      ciphertextSha256: mainCipher.sha256Hex,
      thumbCiphertextSha256: thumbCipher ? thumbCipher.sha256Hex : null
    });
    const confirmed = confirmRes.attachment;

    // Pre-warm local decrypted blob cache so sender sees instant high-res render with 0 re-download!
    const cleanId = String(confirmed.mediaUuid).toLowerCase();
    const mainBlobUrl = URL.createObjectURL(
      new Blob([media.mainBytes], { type: media.mimeType })
    );
    mediaMainUrlCache.set(cleanId, mainBlobUrl);
    if (media.thumbBytes) {
      const thumbBlobUrl = URL.createObjectURL(
        new Blob([media.thumbBytes], { type: "image/jpeg" })
      );
      mediaThumbUrlCache.set(cleanId, thumbBlobUrl);
    }

    updateStagedProgressUi({
      visible: true,
      percent: 100,
      label: "Terenkripsi & siap dikirim!"
    });

    return {
      v: 1,
      mediaUuid: confirmed.mediaUuid,
      provider: confirmed.storageProvider,
      bucket: confirmed.bucketName,
      objectKey: confirmed.objectKey,
      thumbObjectKey: confirmed.thumbObjectKey,
      kind: media.kind,
      mime: media.mimeType,
      width: media.width,
      height: media.height,
      durationSec: media.durationSec,
      size: media.compressedSize,
      encryptedSize: confirmed.encryptedSize,
      expiresAt: confirmed.expiresAt,
      fileKey: mainCipher.keyB64Url,
      fileIv: mainCipher.ivB64Url,
      sha256: mainCipher.sha256Hex,
      thumbKey: thumbCipher ? thumbCipher.keyB64Url : null,
      thumbIv: thumbCipher ? thumbCipher.ivB64Url : null,
      thumbSha256: thumbCipher ? thumbCipher.sha256Hex : null
    };
  }

  async function handleSendMessage(e) {
    if (e && typeof e.preventDefault === "function") e.preventDefault();
    if (!activeConv || !sbTransport || isUploadingMedia) return;

    const input = document.getElementById("chat-composer-input");
    const btn = document.getElementById("btn-send-encrypted-msg");
    const rawText = String(input?.value || "").trim();
    const hasStagedMedia = Boolean(stagedMedia);
    if (!rawText && !hasStagedMedia) return;

    const targetConv = activeConv;
    const convUuid = targetConv.conversationUuid;
    let optimisticItem = null;

    if (hasStagedMedia) {
      DuitKu.form.setButtonLoading(btn, true, "...");
    }

    try {
      let mediaEnvelope = null;
      if (hasStagedMedia) {
        mediaEnvelope = await uploadAndConfirmStagedMedia(convUuid);
      }

      // Immediately clear composer input for instant WhatsApp/Telegram-grade typing responsiveness
      if (input) input.value = "";
      if (hasStagedMedia) {
        clearStagedMedia({ cancelInFlight: false });
        DuitKu.form.setButtonLoading(btn, false);
      }

      const msgUuid = crypto.randomUUID().toLowerCase();
      const sentAtIso = new Date().toISOString();
      const localPayloadObj = {
        v: 1,
        kind: mediaEnvelope ? mediaEnvelope.kind : "text",
        text: rawText,
        media: mediaEnvelope || undefined,
        sentAt: sentAtIso
      };

      const allowClaimOpk = targetConv.state === "ACTIVE";
      const packet = await DuitKuE2EE.encryptMessageForConversation({
        convUuid,
        msgUuid,
        senderUuid: myPublicUuid,
        peerUuid: targetConv.peer.publicUuid,
        payloadObj: localPayloadObj,
        allowClaimOpk
      });
      packet.hasMedia = Boolean(mediaEnvelope);
      packet.mediaRefUuid = mediaEnvelope ? mediaEnvelope.mediaUuid : null;

      // Render optimistic bubble immediately (~3ms) without re-decrypting our own ciphertext!
      if (activeConv && activeConv.conversationUuid === convUuid && !renderedMessages.some((m) => m.id === packet.id)) {
        optimisticItem = {
          id: packet.id,
          createdAt: sentAtIso,
          senderUuid: myPublicUuid,
          sending: true,
          decrypted: { ok: true, payload: localPayloadObj },
          raw: {
            id: packet.id,
            conversation_id: packet.conversationId,
            sender_uuid: packet.senderUuid,
            sender_device_id: packet.senderDeviceId,
            ciphertext: packet.ciphertext,
            content_iv: packet.contentIv,
            aad: packet.aad,
            sender_signature: packet.senderSignature,
            device_envelopes: packet.deviceEnvelopes,
            has_media: Boolean(mediaEnvelope),
            media_ref_uuid: mediaEnvelope ? mediaEnvelope.mediaUuid : null,
            created_at: sentAtIso
          }
        };
        renderedMessages.push(optimisticItem);
        renderMessageStream(true);
      }

      await sbTransport.insertMessage(packet);

      if (optimisticItem) {
        optimisticItem.sending = false;
        if (activeConv && activeConv.conversationUuid === convUuid) {
          renderMessageStream(false);
        }
      }

      targetConv.lastMessageAt = sentAtIso;
      renderConversationsList();

      // Non-blocking background wake/quota sync to Vercel API (never freezes the chat UI!)
      const shouldNotifyApi = shouldDispatchVercelNotifyPing(targetConv);
      if (shouldNotifyApi) {
        DuitKu.api.chat
          .notifyMessage(convUuid, {
            messageId: packet.id,
            hasMedia: Boolean(mediaEnvelope)
          })
          .then((notifyRes) => {
            if (notifyRes && notifyRes.conversation) {
              if (activeConv && activeConv.conversationUuid === convUuid) {
                activeConv = notifyRes.conversation;
                updateThreadHeaderUi();
              }
            }
            if (targetConv.state !== "ACTIVE") {
              refreshAllLists().catch(() => {});
            }
          })
          .catch(() => {});
      }
    } catch (err) {
      isUploadingMedia = false;
      activeUploadAbort = null;

      // Roll back optimistic bubble & restore unsent input text so user never loses what they typed
      if (optimisticItem) {
        renderedMessages = renderedMessages.filter((m) => m.id !== optimisticItem.id);
        if (activeConv && activeConv.conversationUuid === convUuid) {
          renderMessageStream(false);
        }
      }
      if (input && !input.value && rawText) {
        input.value = rawText;
      }

      updateThreadHeaderUi();
      if (err && err.isAborted) {
        DuitKu.showToast("Unggahan media terenkripsi dibatalkan.", "info");
      } else {
        if (stagedMedia) {
          const retryBtn = document.getElementById("btn-retry-staged-media");
          if (retryBtn) retryBtn.classList.remove("hidden");
          updateStagedProgressUi({
            visible: true,
            percent: 0,
            label: "Unggahan gagal — ketuk Coba Lagi"
          });
        }
        DuitKu.showToast(
          err.message || "Gagal mengenkripsi atau mengirim pesan.",
          "error",
          6000
        );
      }
    } finally {
      isUploadingMedia = false;
      DuitKu.form.setButtonLoading(btn, false);
      updateThreadHeaderUi();
    }
  }

  /* ------------------------------------------------------------------------
   * 60-Digit Safety Number Verification Modal & Devices / PIN Backup Tab
   * ------------------------------------------------------------------------ */
  async function openSafetyNumberModal() {
    if (!activeConv) return;
    const modal = document.getElementById("modal-safety-number");
    const grid = document.getElementById("safety-number-grid");
    const desc = document.getElementById("safety-modal-desc");
    if (!modal || !grid) return;

    modal.classList.remove("hidden");
    modal.classList.add("flex");
    grid.textContent = "Menghitung sidik jari kriptografi...";
    currentSafetyNumber = "";

    if (desc) {
      desc.textContent = `Cocokkan 60 digit angka di bawah ini dengan layar @${activeConv.peer.username}. Jika sama persis, kunci publik ECDSA P-256 kedua pihak dijamin otentik.`;
    }

    try {
      const [myBundle, peerBundle] = await Promise.all([
        DuitKu.api.chat.getKeyBundles(myPublicUuid, false),
        DuitKu.api.chat.getKeyBundles(activeConv.peer.publicUuid, false)
      ]);
      const safetyStr = await DuitKuE2EE.computeSafetyNumber(
        myPublicUuid,
        myBundle.devices || [],
        activeConv.peer.publicUuid,
        peerBundle.devices || []
      );
      currentSafetyNumber = safetyStr;
      const groups = safetyStr.split(" ");
      const rows = [
        groups.slice(0, 4).join("  "),
        groups.slice(4, 8).join("  "),
        groups.slice(8, 12).join("  ")
      ];
      grid.innerHTML = rows
        .map((r) => `<div>${DuitKu.escapeHtml(r)}</div>`)
        .join("");
    } catch (err) {
      grid.textContent = err.message || "Gagal menghitung kode keamanan.";
    }
  }

  function closeSafetyModal() {
    const modal = document.getElementById("modal-safety-number");
    if (modal) {
      modal.classList.add("hidden");
      modal.classList.remove("flex");
    }
  }

  async function loadDevicesAndBackupPanel() {
    const devWrap = document.getElementById("e2ee-devices-list");
    const backupText = document.getElementById("key-backup-status-text");
    const delBackupBtn = document.getElementById("btn-delete-key-backup");
    if (!devWrap) return;

    try {
      const res = await DuitKu.api.chat.listDevices();
      const esc = DuitKu.escapeHtml;

      if (backupText) {
        if (res.hasKeyBackup) {
          const dt = formatShortTime(res.backupUpdatedAt);
          backupText.innerHTML = `<span class="text-secondary font-bold">Cadangan Kunci PIN Aktif</span> (diperbarui ${esc(
            dt
          )}). Masukkan PIN untuk memperbarui atau memulihkan riwayat di perangkat ini.`;
        } else {
          backupText.textContent =
            "Belum ada cadangan kunci di server (Forward Secrecy murni). Buat PIN minimal 6 karakter jika ingin dapat memulihkan riwayat chat saat ganti HP.";
        }
      }
      if (delBackupBtn) {
        delBackupBtn.classList.toggle("hidden", !res.hasKeyBackup);
      }

      const list = res.devices || [];
      if (!list.length) {
        devWrap.innerHTML = `<p class="font-body-sm text-on-surface-variant py-3 text-center">Belum ada perangkat terdaftar.</p>`;
        return;
      }

      devWrap.innerHTML = list
        .map((d) => {
          const isCurrent = d.deviceUuid === myDeviceUuid;
          const isActive = d.status === "ACTIVE";
          const shortId = d.deviceUuid.slice(0, 8);
          return `
            <div class="p-2.5 rounded-xl bg-surface-container-low flex items-center justify-between gap-2">
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="font-label-md text-label-md text-primary font-bold truncate">${esc(
                    d.deviceLabel
                  )}</span>
                  ${
                    isCurrent
                      ? `<span class="px-2 py-0.5 rounded-full bg-secondary-container text-primary font-label-sm text-[10px] font-bold">Perangkat Ini</span>`
                      : ""
                  }
                  ${
                    !isActive
                      ? `<span class="px-2 py-0.5 rounded-full bg-error-container/60 text-on-error-container font-label-sm text-[10px] font-bold">Dicabut</span>`
                      : ""
                  }
                </div>
                <span class="font-body-sm text-[11px] text-on-surface-variant block mt-0.5">
                  ID #${esc(shortId)} • SPK v${d.spkId} • ${d.unclaimedOpkCount} OPK tersedia
                </span>
              </div>
              ${
                isActive && !isCurrent
                  ? `<button type="button" data-revoke-device="${esc(
                      d.deviceUuid
                    )}" class="px-2.5 py-1.5 rounded-lg bg-error-container/50 hover:bg-error-container text-on-error-container font-label-sm text-[11px] font-bold shrink-0 transition-colors">Cabut</button>`
                  : ""
              }
            </div>`;
        })
        .join("");
    } catch (err) {
      devWrap.innerHTML = `<p class="font-body-sm text-error py-3 text-center">${DuitKu.escapeHtml(
        err.message || "Gagal memuat daftar perangkat."
      )}</p>`;
    }
  }

  /* ------------------------------------------------------------------------
   * Bootstrap & Event Bindings
   * ------------------------------------------------------------------------ */
  document.addEventListener("DOMContentLoaded", async () => {
    DuitKu.renderAppShell({ activePage: "chat", pageTitle: "Chat Privat" });

    // Badge counts (pending follow requests) live in the synced app state, which can land AFTER the
    // first list render. Without this the badge stayed stale/0 depending on request timing.
    window.addEventListener("duitku:state-updated", () => updateBadges());

    // Sub-tab buttons
    document.querySelectorAll(".chat-subtab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        switchSubTab(btn.getAttribute("data-chat-tab") || "inbox");
      });
    });

    document.getElementById("btn-chat-back-inbox")?.addEventListener("click", () => {
      setMobileViewMode("inbox");
    });

    document.getElementById("chat-start-user-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = document.getElementById("chat-start-username-input");
      const val = String(input?.value || "").trim();
      if (!val) return;

      const officialToggle = document.getElementById("toggle-official-contact");
      const isOfficial = Boolean(officialToggle && officialToggle.checked);
      const openOpts = {};
      if (isOfficial) {
        const cat = document.getElementById("select-official-category")?.value || "MODERATION_FOLLOWUP";
        const reason = String(document.getElementById("input-official-reason")?.value || "").trim();
        if (reason.length < 12) {
          DuitKu.showToast("Alasan kontak resmi wajib minimal 12 karakter untuk audit.", "warning");
          return;
        }
        openOpts.officialContact = true;
        openOpts.contactCategory = cat;
        openOpts.contactReason = reason;
      }

      await openConversationWithTarget(val, openOpts);
      if (input) input.value = "";
      const reasonInput = document.getElementById("input-official-reason");
      if (reasonInput) reasonInput.value = "";
    });

    document.getElementById("toggle-official-contact")?.addEventListener("change", (e) => {
      const fields = document.getElementById("official-contact-fields");
      if (!fields) return;
      if (e.target.checked) {
        fields.classList.remove("hidden");
        fields.classList.add("flex");
      } else {
        fields.classList.add("hidden");
        fields.classList.remove("flex");
      }
    });

    document.getElementById("chat-composer-form")?.addEventListener("submit", handleSendMessage);

    // Phase 4: Media Attachment Picker, Cancel, Retry, & Lightbox Controls
    document.getElementById("btn-attach-media")?.addEventListener("click", () => {
      if (!activeConv || !sbTransport || !activeConv.canSend) {
        DuitKu.showToast("Percakapan belum aktif untuk pengiriman media.", "warning");
        return;
      }
      if (activeConv.state === "PENDING_REQUEST") {
        DuitKu.showToast(
          "Lampiran foto & video dikunci selama permintaan pesan belum disetujui penerima.",
          "warning"
        );
        return;
      }
      if (activeConv.canSendMedia === false) {
        DuitKu.showToast(
          "Penerima menonaktifkan kiriman foto/video dari kontak yang belum diikuti balik.",
          "warning"
        );
        return;
      }
      document.getElementById("chat-media-file-input")?.click();
    });

    document.getElementById("chat-media-file-input")?.addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0] ? e.target.files[0] : null;
      if (file) {
        await handleSelectMediaFile(file);
      }
    });

    document.getElementById("btn-clear-staged-media")?.addEventListener("click", () => {
      clearStagedMedia({ cancelInFlight: true });
    });

    document.getElementById("btn-retry-staged-media")?.addEventListener("click", () => {
      handleSendMessage(null);
    });

    document.getElementById("btn-download-lightbox-media")?.addEventListener("click", async (e) => {
      const dlBtn = e.currentTarget;
      if (
        !window.DuitKuNativeShare ||
        typeof window.DuitKuNativeShare.saveFile !== "function" ||
        !dlBtn?.href
      ) {
        return;
      }
      e.preventDefault();
      try {
        const resp = await fetch(dlBtn.href);
        const blob = await resp.blob();
        const fileName = dlBtn.getAttribute("download") || `duitku-e2ee-${Date.now()}.jpg`;
        const res = await DuitKu.saveBlobToDevice(blob, fileName, blob.type || "image/jpeg");
        DuitKu.showToast(`Foto E2EE tersimpan di HP: ${res.displayPath}`, "success", 4500);
      } catch (err) {
        DuitKu.showToast(err?.message || "Gagal menyimpan foto ke perangkat.", "error");
      }
    });

    document.querySelectorAll("[data-close-media-lightbox]").forEach((btn) => {
      btn.addEventListener("click", closeMediaLightbox);
    });
    document.getElementById("modal-media-lightbox")?.addEventListener("click", (e) => {
      if (e.target && e.target.id === "modal-media-lightbox") {
        closeMediaLightbox();
      }
    });

    document.getElementById("chat-composer-input")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        document.getElementById("chat-composer-form")?.requestSubmit();
        return;
      }
      if (activeRoomSub && Date.now() - lastTypingSentAt > 1800) {
        lastTypingSentAt = Date.now();
        activeRoomSub.sendTyping();
      }
    });

    document
      .getElementById("btn-load-older-messages")
      ?.addEventListener("click", loadOlderMessages);

    document
      .getElementById("btn-open-safety-number")
      ?.addEventListener("click", openSafetyNumberModal);

    document.querySelectorAll("[data-close-safety-modal]").forEach((btn) => {
      btn.addEventListener("click", closeSafetyModal);
    });

    document.getElementById("btn-copy-safety-number")?.addEventListener("click", async () => {
      if (!currentSafetyNumber) return;
      try {
        await navigator.clipboard.writeText(currentSafetyNumber);
        DuitKu.showToast("60 digit Kode Keamanan berhasil disalin!", "success");
      } catch (_) {
        DuitKu.showToast(currentSafetyNumber, "info");
      }
    });

    document.getElementById("btn-toggle-mute-chat")?.addEventListener("click", async () => {
      if (!activeConv) return;
      try {
        const res = await DuitKu.api.chat.setMute(
          activeConv.conversationUuid,
          !activeConv.isMuted
        );
        activeConv.isMuted = res.isMuted;
        updateThreadHeaderUi();
        await refreshAllLists();
        DuitKu.showToast(res.message, "success");
      } catch (err) {
        DuitKu.showToast(err.message || "Gagal memperbarui status bisu.", "error");
      }
    });

    document.getElementById("btn-delete-chat-view")?.addEventListener("click", async () => {
      if (!activeConv) return;
      try {
        const res = await DuitKu.api.chat.deleteConversation(activeConv.conversationUuid);
        DuitKu.showToast(res.message, "info");
        if (activeRoomSub) {
          activeRoomSub.unsubscribe();
          activeRoomSub = null;
        }
        activeConv = null;
        document.getElementById("chat-thread-active")?.classList.add("hidden");
        document.getElementById("chat-thread-empty")?.classList.remove("hidden");
        setMobileViewMode("inbox");
        await refreshAllLists();
      } catch (err) {
        DuitKu.showToast(err.message || "Gagal menghapus tampilan percakapan.", "error");
      }
    });

    document.getElementById("btn-block-chat-peer")?.addEventListener("click", async () => {
      if (!activeConv) return;
      const handle = activeConv.peer.username;
      if (!window.confirm(`Blokir @${handle}? Pengiriman pesan E2EE akan segera dihentikan.`)) {
        return;
      }
      try {
        const res = await DuitKu.api.social.block(activeConv.peer.publicUuid, "Diblokir dari chat");
        DuitKu.showToast(res.message || `@${handle} telah diblokir.`, "info");
        if (activeRoomSub) {
          activeRoomSub.unsubscribe();
          activeRoomSub = null;
        }
        activeConv = null;
        document.getElementById("chat-thread-active")?.classList.add("hidden");
        document.getElementById("chat-thread-empty")?.classList.remove("hidden");
        setMobileViewMode("inbox");
        await refreshAllLists();
      } catch (err) {
        DuitKu.showToast(err.message || "Gagal memblokir pengguna.", "error");
      }
    });

    document.getElementById("btn-accept-chat-req")?.addEventListener("click", async () => {
      if (!activeConv) return;
      try {
        const res = await DuitKu.api.chat.acceptRequest(activeConv.conversationUuid);
        DuitKu.showToast(res.message || "Permintaan pesan diterima!", "success");
        await refreshAllLists();
        await openConversationByObject(res.conversation);
      } catch (err) {
        DuitKu.showToast(err.message || "Gagal menerima permintaan pesan.", "error");
      }
    });

    document.getElementById("btn-reject-chat-req")?.addEventListener("click", async () => {
      if (!activeConv) return;
      try {
        const res = await DuitKu.api.chat.rejectRequest(activeConv.conversationUuid);
        DuitKu.showToast(res.message || "Permintaan pesan ditolak.", "info");
        if (activeRoomSub) {
          activeRoomSub.unsubscribe();
          activeRoomSub = null;
        }
        activeConv = null;
        document.getElementById("chat-thread-active")?.classList.add("hidden");
        document.getElementById("chat-thread-empty")?.classList.remove("hidden");
        setMobileViewMode("inbox");
        await refreshAllLists();
      } catch (err) {
        DuitKu.showToast(err.message || "Gagal menolak permintaan pesan.", "error");
      }
    });

    // Delegated clicks inside Left Pane (open conversation, accept/reject request, revoke device)
    document.getElementById("chat-inbox-pane")?.addEventListener("click", async (e) => {
      const acceptBtn = e.target.closest("[data-accept-conv]");
      if (acceptBtn) {
        e.stopPropagation();
        const cid = acceptBtn.getAttribute("data-accept-conv");
        try {
          const res = await DuitKu.api.chat.acceptRequest(cid);
          DuitKu.showToast(res.message || "Permintaan diterima!", "success");
          await refreshAllLists();
          switchSubTab("inbox");
          await openConversationByObject(res.conversation);
        } catch (err) {
          DuitKu.showToast(err.message || "Gagal menyetujui permintaan.", "error");
        }
        return;
      }

      const rejectBtn = e.target.closest("[data-reject-conv]");
      if (rejectBtn) {
        e.stopPropagation();
        const cid = rejectBtn.getAttribute("data-reject-conv");
        try {
          const res = await DuitKu.api.chat.rejectRequest(cid);
          DuitKu.showToast(res.message || "Permintaan ditolak.", "info");
          await refreshAllLists();
        } catch (err) {
          DuitKu.showToast(err.message || "Gagal menolak permintaan.", "error");
        }
        return;
      }

      const revokeBtn = e.target.closest("[data-revoke-device]");
      if (revokeBtn) {
        const devId = revokeBtn.getAttribute("data-revoke-device");
        try {
          const res = await DuitKu.api.chat.revokeDevice(devId);
          DuitKu.showToast(res.message || "Perangkat berhasil dicabut.", "info");
          await loadDevicesAndBackupPanel();
        } catch (err) {
          DuitKu.showToast(err.message || "Gagal mencabut perangkat.", "error");
        }
        return;
      }

      const openBtn = e.target.closest("[data-open-conv]");
      if (openBtn) {
        const cid = openBtn.getAttribute("data-open-conv");
        const found =
          conversations.find((c) => c.conversationUuid === cid) ||
          incomingRequests.find((c) => c.conversationUuid === cid) ||
          outgoingRequests.find((c) => c.conversationUuid === cid);
        if (found) {
          await openConversationByObject(found);
        } else {
          try {
            const res = await DuitKu.api.chat.getConversation(cid);
            if (res.conversation) await openConversationByObject(res.conversation);
          } catch (_) {}
        }
      }
    });

    document
      .getElementById("btn-refresh-devices")
      ?.addEventListener("click", loadDevicesAndBackupPanel);

    // PIN Key Backup Create / Restore / Delete
    document.getElementById("e2ee-pin-backup-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const pinInput = document.getElementById("input-e2ee-backup-pin");
      const btn = document.getElementById("btn-create-key-backup");
      const pin = String(pinInput?.value || "");
      if (pin.length < 6) {
        DuitKu.showToast("PIN / Passphrase minimal 6 karakter.", "warning");
        return;
      }
      DuitKu.form.setButtonLoading(btn, true, "Mengenkripsi...");
      try {
        await DuitKuE2EE.createEncryptedKeyBackup(pin, myPublicUuid);
        if (pinInput) pinInput.value = "";
        DuitKu.showToast("Cadangan Kunci PIN (600.000 iterasi PBKDF2) tersimpan!", "success");
        await loadDevicesAndBackupPanel();
      } catch (err) {
        DuitKu.showToast(err.message || "Gagal membuat cadangan kunci.", "error");
      } finally {
        DuitKu.form.setButtonLoading(btn, false);
      }
    });

    document.getElementById("btn-restore-key-backup")?.addEventListener("click", async () => {
      const pinInput = document.getElementById("input-e2ee-backup-pin");
      const btn = document.getElementById("btn-restore-key-backup");
      const pin = String(pinInput?.value || "");
      if (pin.length < 6) {
        DuitKu.showToast("Masukkan PIN cadangan minimal 6 karakter untuk memulihkan.", "warning");
        return;
      }
      DuitKu.form.setButtonLoading(btn, true, "Memulihkan...");
      try {
        const res = await DuitKuE2EE.restoreEncryptedKeyBackup(pin, myPublicUuid);
        if (pinInput) pinInput.value = "";
        DuitKu.showToast(
          `Kunci pemulihan berhasil dibuka (${res.restoredHistoricalKeyCount} kunci sesi lokal dipulihkan)!`,
          "success"
        );
        if (activeConv) {
          await openConversationByObject(activeConv);
        }
      } catch (err) {
        DuitKu.showToast(err.message || "PIN salah atau cadangan tidak ditemukan.", "error");
      } finally {
        DuitKu.form.setButtonLoading(btn, false);
      }
    });

    document.getElementById("btn-delete-key-backup")?.addEventListener("click", async () => {
      try {
        const res = await DuitKu.api.chat.deleteKeyBackup();
        DuitKu.showToast(res.message || "Cadangan kunci dihapus dari server.", "info");
        await loadDevicesAndBackupPanel();
      } catch (err) {
        DuitKu.showToast(err.message || "Gagal menghapus cadangan kunci.", "error");
      }
    });

    // Phase 3: E2EE-Compatible Report Modal & Official Staff Controls
    const chatReportModal = document.getElementById("modal-chat-report");
    function closeChatReportModal() {
      if (chatReportModal) {
        chatReportModal.classList.add("hidden");
        chatReportModal.classList.remove("flex");
      }
      reportSelectedMsgId = null;
    }

    function serializeRenderedMsgForEvidence(msgObj) {
      if (!msgObj || !msgObj.raw) return null;
      const raw = msgObj.raw;
      const envs =
        typeof raw.device_envelopes === "string"
          ? JSON.parse(raw.device_envelopes)
          : raw.device_envelopes || raw.deviceEnvelopes || {};
      const envelopeTranscript =
        DuitKuE2EE.canonicalizeEnvelopesForSignature
          ? DuitKuE2EE.canonicalizeEnvelopesForSignature(envs)
          : "";
      const payload =
        msgObj.decrypted && msgObj.decrypted.ok ? msgObj.decrypted.payload : null;
      let plainSummary = payload ? String(payload.text || "") : "";
      if (payload && payload.media && payload.media.mediaUuid) {
        const mediaTag = `[Lampiran ${
          payload.media.kind === "video" ? "Video" : "Foto"
        } E2EE: ${payload.media.mediaUuid}]`;
        plainSummary = plainSummary ? `${mediaTag} ${plainSummary}` : mediaTag;
      }
      return {
        messageId: msgObj.id,
        senderUuid: msgObj.senderUuid,
        senderDeviceId: String(raw.sender_device_id || raw.senderDeviceId || "").toLowerCase(),
        createdAt: msgObj.createdAt,
        plaintext: plainSummary,
        aad: String(raw.aad || ""),
        ciphertext: String(raw.ciphertext || ""),
        envelopeTranscript,
        senderSignature: String(raw.sender_signature || raw.senderSignature || "")
      };
    }

    function openChatReportModal(preselectedMsgId = null, forceAdminMisconduct = false) {
      if (!activeConv || !chatReportModal) return;
      reportSelectedMsgId = preselectedMsgId;
      const peerIsStaff = Boolean(activeConv.peer.verifiedRole) || forceAdminMisconduct;

      document.getElementById("chat-report-modal-title").textContent = peerIsStaff
        ? `Laporkan Staf @${activeConv.peer.username}`
        : `Laporkan @${activeConv.peer.username}`;

      const catSel = document.getElementById("chat-report-category");
      if (catSel) {
        catSel.innerHTML = peerIsStaff
          ? `<option value="UNWANTED_ADMIN_CONTACT">Kontak Staf Tidak Diinginkan</option>
             <option value="ABUSE_OF_PRIVILEGES">Penyalahgunaan Wewenang</option>
             <option value="HARASSMENT">Pelecehan / Intimidasi</option>
             <option value="PRIVACY_VIOLATION">Pelanggaran Privasi</option>
             <option value="IMPERSONATION">Peniruan Identitas</option>
             <option value="OTHER_MISCONDUCT">Pelanggaran Staf Lainnya</option>`
          : `<option value="HARASSMENT">Pelecehan / Pesan Mengganggu</option>
             <option value="SPAM">Spam / Pesan Berulang</option>
             <option value="SCAM_FRAUD">Penipuan</option>
             <option value="IMPERSONATION">Peniruan Identitas</option>
             <option value="INAPPROPRIATE_CONTENT">Konten Tidak Pantas</option>
             <option value="PRIVACY_VIOLATION">Pelanggaran Privasi</option>
             <option value="OTHER">Lainnya</option>`;
      }

      const evSec = document.getElementById("chat-report-evidence-section");
      const previewEl = document.getElementById("report-selected-msg-preview");
      const attachToggle = document.getElementById("toggle-attach-msg-evidence");
      const ctxToggle = document.getElementById("toggle-attach-ctx-evidence");

      // Pick either clicked message or most recent peer message if available
      let candidateMsg = preselectedMsgId
        ? renderedMessages.find((m) => m.id === preselectedMsgId)
        : renderedMessages
            .slice()
            .reverse()
            .find((m) => m.senderUuid !== myPublicUuid && m.decrypted?.ok);

      if (candidateMsg && candidateMsg.decrypted?.ok) {
        reportSelectedMsgId = candidateMsg.id;
        evSec.classList.remove("hidden");
        evSec.classList.add("flex");
        const txt = String(candidateMsg.decrypted.payload?.text || "");
        previewEl.textContent = `@${activeConv.peer.username}: "${txt}"`;
        attachToggle.checked = Boolean(preselectedMsgId);
        ctxToggle.checked = false;
      } else {
        reportSelectedMsgId = null;
        evSec.classList.add("hidden");
        evSec.classList.remove("flex");
        attachToggle.checked = false;
        ctxToggle.checked = false;
      }

      document.getElementById("chat-report-description").value = "";
      document.getElementById("chat-report-also-block").checked = true;
      chatReportModal.classList.remove("hidden");
      chatReportModal.classList.add("flex");
    }

    document.querySelectorAll("[data-close-chat-report]").forEach((b) => {
      b.addEventListener("click", closeChatReportModal);
    });
    chatReportModal?.addEventListener("click", (e) => {
      if (e.target === chatReportModal) closeChatReportModal();
    });

    document.getElementById("btn-report-chat-thread")?.addEventListener("click", () => {
      openChatReportModal(null, false);
    });
    document.getElementById("btn-report-official-misconduct")?.addEventListener("click", () => {
      openChatReportModal(null, true);
    });
    document.getElementById("btn-block-official-staff")?.addEventListener("click", () => {
      document.getElementById("btn-block-chat-peer")?.click();
    });

    document.getElementById("chat-messages-list")?.addEventListener("click", (e) => {
      const delMediaBtn = e.target.closest("[data-delete-media-uuid]");
      if (delMediaBtn) {
        e.stopPropagation();
        handleSenderDeleteMedia(delMediaBtn.getAttribute("data-delete-media-uuid"));
        return;
      }
      const openImgBtn = e.target.closest("[data-open-image-uuid]");
      if (openImgBtn) {
        openImageInLightbox(openImgBtn.getAttribute("data-open-image-uuid"));
        return;
      }
      const playVidBtn = e.target.closest("[data-play-video-uuid]");
      if (playVidBtn) {
        decryptAndPlayInlineVideo(playVidBtn.getAttribute("data-play-video-uuid"));
        return;
      }
      const repBtn = e.target.closest("[data-report-msg-id]");
      if (repBtn) {
        openChatReportModal(repBtn.getAttribute("data-report-msg-id"), false);
      }
    });

    document.getElementById("chat-report-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!activeConv) return;

      const category = document.getElementById("chat-report-category").value;
      const description = document.getElementById("chat-report-description").value.trim();
      const blockTarget = document.getElementById("chat-report-also-block").checked;
      const attachMsg = document.getElementById("toggle-attach-msg-evidence").checked;
      const attachCtx = document.getElementById("toggle-attach-ctx-evidence").checked;
      const submitBtn = document.getElementById("btn-submit-chat-report");

      if (description.length < 5) {
        DuitKu.showToast("Jelaskan keterangan laporan minimal 5 karakter.", "warning");
        return;
      }

      const peerIsStaff = Boolean(activeConv.peer.verifiedRole);
      let targetType = peerIsStaff ? "ADMIN_MISCONDUCT" : "USER";
      let evidence = undefined;
      let targetRefUuid = undefined;

      if (attachMsg && reportSelectedMsgId) {
        const idx = renderedMessages.findIndex((m) => m.id === reportSelectedMsgId);
        if (idx >= 0) {
          if (!peerIsStaff) targetType = "MESSAGE";
          const selItem = serializeRenderedMsgForEvidence(renderedMessages[idx]);
          targetRefUuid = selItem.messageId;
          const contextMessages = [];
          if (attachCtx) {
            const start = Math.max(0, idx - 2);
            const end = Math.min(renderedMessages.length - 1, idx + 1);
            for (let i = start; i <= end; i += 1) {
              if (i !== idx && contextMessages.length < 3) {
                const serialized = serializeRenderedMsgForEvidence(renderedMessages[i]);
                if (serialized) contextMessages.push(serialized);
              }
            }
          }
          evidence = {
            consentConfirmed: true,
            selectedMessage: selItem,
            contextMessages
          };
        }
      }

      DuitKu.form.setButtonLoading(submitBtn, true, "Mengirim...");
      try {
        const res = await DuitKu.api.reports.submit({
          targetUuid: activeConv.peer.publicUuid,
          targetType,
          category,
          description,
          blockTarget,
          conversationUuid: activeConv.conversationUuid,
          targetRefUuid,
          evidence
        });
        closeChatReportModal();
        DuitKu.showToast(res.message || "Laporan berhasil dikirim.", "success");
        if (blockTarget) {
          if (activeRoomSub) {
            activeRoomSub.unsubscribe();
            activeRoomSub = null;
          }
          activeConv = null;
          document.getElementById("chat-thread-active")?.classList.add("hidden");
          document.getElementById("chat-thread-empty")?.classList.remove("hidden");
          setMobileViewMode("inbox");
        }
        await refreshAllLists();
      } catch (err) {
        DuitKu.showToast(err.message || "Gagal mengirim laporan.", "error");
      } finally {
        DuitKu.form.setButtonLoading(submitBtn, false);
      }
    });

    async function loadStaffOfficialControlsIfEligible() {
      if (!mySocial || !mySocial.profile?.verifiedRole) return;
      const staffBox = document.getElementById("staff-official-contact-box");
      if (staffBox) {
        staffBox.classList.remove("hidden");
        staffBox.classList.add("flex");
      }
      try {
        const restrRes = await DuitKu.api.reports.listMyRestrictions();
        const activeList = (restrRes.restrictions || []).filter(
          (r) => r.status === "ACTIVE" || r.status === "APPEALED"
        );
        const banner = document.getElementById("staff-restrictions-banner");
        if (!banner) return;
        if (!activeList.length) {
          banner.classList.add("hidden");
          banner.classList.remove("flex");
          return;
        }
        const esc = DuitKu.escapeHtml;
        banner.classList.remove("hidden");
        banner.classList.add("flex");
        banner.innerHTML = activeList
          .map(
            (r) => `
            <div class="flex flex-col gap-1">
              <div class="flex items-center justify-between gap-2">
                <span class="font-label-sm text-[11px] font-bold">Pembatasan Kontak Aktif (${
                  r.scope === "SPECIFIC_USER"
                    ? `@${esc(r.targetUsername || "pengguna")}`
                    : "Seluruh Kontak Resmi"
                })</span>
                ${
                  r.status === "ACTIVE"
                    ? `<button type="button" data-appeal-restr="${esc(
                        r.restrictionUuid
                      )}" class="px-2 py-0.5 rounded bg-primary-container text-on-primary font-label-sm text-[10px] font-bold">Ajukan Banding</button>`
                    : `<span class="font-label-sm text-[10px] font-bold">Menunggu Tinjauan Banding</span>`
                }
              </div>
              <p class="font-body-sm text-[11px]">${esc(r.reason)}</p>
            </div>`
          )
          .join("");

        banner.onclick = async (ev) => {
          const btn = ev.target.closest("[data-appeal-restr]");
          if (!btn) return;
          const rUuid = btn.getAttribute("data-appeal-restr");
          const note = window.prompt("Masukkan alasan permohonan banding (minimal 8 karakter):");
          if (!note || note.trim().length < 8) return;
          try {
            const res = await DuitKu.api.reports.appealRestriction(rUuid, note.trim());
            DuitKu.showToast(res.message, "success");
            await loadStaffOfficialControlsIfEligible();
          } catch (err) {
            DuitKu.showToast(err.message || "Gagal mengajukan banding.", "error");
          }
        };
      } catch (_) {}
    }

    // Initialize Authenticated Session, E2EE Device Keys, & Transport with Zero Sequential Waterfalls
    try {
      // 0ms instant inbox & identity hydration from local snapshot
      const cachedSoc = DuitKu.loadState()?.socialSummary || {};
      if (cachedSoc.publicUuid) {
        myPublicUuid = String(cachedSoc.publicUuid).toLowerCase();
      }
      hydrateCachedChatLists();

      const listsPromise = refreshAllLists();
      const mePromise = DuitKu.api.social.getMe();

      // If publicUuid is already cached locally, kick off E2EE device check & Supabase transport immediately in parallel!
      let earlyDevicePromise = null;
      let earlySbPromise = null;
      if (myPublicUuid) {
        earlyDevicePromise = DuitKuE2EE.ensureDeviceInitialized(myPublicUuid);
        earlySbPromise = initSupabaseTransport();
      }

      const meBundle = await mePromise;
      mySocial = meBundle;
      myPublicUuid = String(meBundle.profile.publicUuid || "").toLowerCase();

      const [dev] = await Promise.all([
        earlyDevicePromise || DuitKuE2EE.ensureDeviceInitialized(myPublicUuid),
        earlySbPromise || initSupabaseTransport(),
        listsPromise
      ]);

      myDeviceUuid = dev.deviceUuid;
      const pillText = document.getElementById("e2ee-device-pill-text");
      if (pillText) {
        pillText.textContent = `Kunci E2EE Aktif • #${myDeviceUuid.slice(0, 6)}`;
      }
      updateThreadHeaderUi();

      // Non-blocking staff restriction check
      loadStaffOfficialControlsIfEligible();

      const params = new URLSearchParams(location.search);
      const withParam = params.get("with");
      const convParam = params.get("conv");
      if (withParam) {
        history.replaceState({}, "", "chat.html");
        await openConversationWithTarget(withParam);
      } else if (convParam) {
        history.replaceState({}, "", "chat.html");
        const cachedConv =
          conversations.find((c) => c.conversationUuid === convParam) ||
          incomingRequests.find((c) => c.conversationUuid === convParam) ||
          outgoingRequests.find((c) => c.conversationUuid === convParam);
        if (cachedConv) {
          await openConversationByObject(cachedConv);
        } else {
          const res = await DuitKu.api.chat.getConversation(convParam);
          if (res.conversation) {
            await openConversationByObject(res.conversation);
          }
        }
      }
    } catch (err) {
      const pillText = document.getElementById("e2ee-device-pill-text");
      if (pillText) pillText.textContent = "Periksa Koneksi E2EE";
      DuitKu.showToast(err.message || "Gagal menyiapkan modul Chat Privat E2EE.", "error");
    }
  });
})();
