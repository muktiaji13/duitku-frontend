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
  let sbRefreshTimer = null;
  let activeRoomSub = null;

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

  /* ------------------------------------------------------------------------
   * Supabase PostgREST + Realtime Transport (with Mock Adapter Hook for QA)
   * ------------------------------------------------------------------------ */
  async function initSupabaseTransport() {
    if (window.__DUITKU_MOCK_SUPABASE_TRANSPORT__) {
      sbTransport = window.__DUITKU_MOCK_SUPABASE_TRANSPORT__;
      return true;
    }

    if (!chatConfig.configured) {
      const banner = document.getElementById("chat-supabase-setup-banner");
      if (banner) banner.classList.remove("hidden");
      return false;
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

    const tokenData = await DuitKu.api.chat.mintToken();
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
    const refreshMs = Math.max(60 * 1000, ((tokenData.ttlSeconds || 3300) - 240) * 1000);
    sbRefreshTimer = setTimeout(() => {
      initSupabaseTransport().catch(() => {});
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
        if (error) throw new Error(error.message || "Gagal memuat pesan terenkripsi dari Supabase.");
        return data || [];
      },

      async insertMessage(encryptedPacket) {
        const { data, error } = await client
          .from("chat_messages")
          .insert({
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
            has_media: false
          })
          .select("*")
          .single();
        if (error) {
          throw new Error(error.message || "Pengiriman pesan ditolak oleh kebijakan RLS Supabase.");
        }
        return data;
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

  async function refreshAllLists() {
    const [convRes, reqRes] = await Promise.all([
      DuitKu.api.chat.listConversations(),
      DuitKu.api.chat.listRequests()
    ]);
    conversations = convRes.conversations || [];
    incomingRequests = reqRes.incoming || [];
    outgoingRequests = reqRes.outgoing || [];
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
    if (composerInput && sendBtn) {
      composerInput.disabled = !canCompose;
      sendBtn.disabled = !canCompose;
      sendBtn.classList.toggle("opacity-50", !canCompose);
      sendBtn.classList.toggle("cursor-not-allowed", !canCompose);
      if (!transportReady) {
        composerInput.placeholder = "Aktifkan konfigurasi Supabase untuk mengirim pesan...";
      } else if (!activeConv.canSend) {
        composerInput.placeholder = !activeConv.initiatedByMe
          ? "Setujui permintaan pesan di atas untuk membalas..."
          : "Kuota 3 pesan perkenalan habis — menunggu persetujuan...";
      } else {
        composerInput.placeholder = "Tulis pesan terenkripsi...";
      }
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
            Kirim pesan pertamamu kepada @${esc(activeConv?.peer?.username || "teman")}. Setiap pesan dibungkus kunci unik AES-256-GCM.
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
          const text = String(m.decrypted.payload.text || "");
          bodyHtml = `<p class="font-body-md text-[14px] leading-relaxed whitespace-pre-wrap break-words">${esc(
            text
          )}</p>`;
        } else {
          bodyHtml = `<p class="font-body-sm text-[12px] italic opacity-85 flex items-center gap-1">
            <span class="material-symbols-outlined text-[14px]">key_off</span>
            <span>Pesan dienkripsi untuk sesi perangkat sebelumnya (pulihkan Cadangan Kunci PIN untuk membuka).</span>
          </p>`;
        }

        const receiptHtml = isMine
          ? `<span class="material-symbols-outlined text-[14px] ${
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

  async function markActiveThreadReadIfNeeded() {
    if (!activeConv) return;
    try {
      await DuitKu.api.chat.markRead(activeConv.conversationUuid);
      activeConv.unreadCount = 0;
      const idx = conversations.findIndex(
        (c) => c.conversationUuid === activeConv.conversationUuid
      );
      if (idx >= 0) conversations[idx].unreadCount = 0;
      updateBadges();
      renderConversationsList();

      if (sbTransport && activeConv.realtimePrivacy?.showReadReceipts && renderedMessages.length > 0) {
        const lastMsg = renderedMessages[renderedMessages.length - 1];
        await sbTransport.upsertMyReadReceipt(
          activeConv.conversationUuid,
          myPublicUuid,
          lastMsg.id
        );
      }
    } catch (_) {}
  }

  async function openConversationByObject(conv) {
    if (!conv) return;
    if (activeRoomSub) {
      activeRoomSub.unsubscribe();
      activeRoomSub = null;
    }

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

    if (sbTransport) {
      try {
        const deletedAfterIso = conv.deletedBeforeAt
          ? new Date(conv.deletedBeforeAt).toISOString()
          : null;
        const rowsDesc = await sbTransport.fetchMessages(conv.conversationUuid, {
          limit: PAGE_SIZE,
          afterCreatedAt: deletedAfterIso
        });
        const chronological = rowsDesc.slice().reverse();
        renderedMessages = await decryptAndNormalizeRows(chronological);

        if (olderBtn) {
          olderBtn.classList.toggle("hidden", rowsDesc.length < PAGE_SIZE);
        }

        if (conv.realtimePrivacy?.showReadReceipts) {
          const peerRec = await sbTransport.fetchPeerReadReceipt(
            conv.conversationUuid,
            conv.peer.publicUuid
          );
          if (peerRec && peerRec.read_at) {
            peerLastReadAt = peerRec.read_at;
          }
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
          if (renderedMessages.some((m) => m.id === msgId)) return;
          const [item] = await decryptAndNormalizeRows([newRow]);
          renderedMessages.push(item);
          peerIsTyping = false;
          updateThreadHeaderUi();
          renderMessageStream(true);
          if (item.senderUuid !== myPublicUuid) {
            await markActiveThreadReadIfNeeded();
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
      await markActiveThreadReadIfNeeded();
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

  async function handleSendMessage(e) {
    e.preventDefault();
    if (!activeConv || !sbTransport) return;

    const input = document.getElementById("chat-composer-input");
    const btn = document.getElementById("btn-send-encrypted-msg");
    const rawText = String(input?.value || "").trim();
    if (!rawText) return;

    DuitKu.form.setButtonLoading(btn, true, "...");
    try {
      const msgUuid = crypto.randomUUID().toLowerCase();
      const allowClaimOpk = activeConv.state === "ACTIVE";
      const packet = await DuitKuE2EE.encryptMessageForConversation({
        convUuid: activeConv.conversationUuid,
        msgUuid,
        senderUuid: myPublicUuid,
        peerUuid: activeConv.peer.publicUuid,
        payloadObj: {
          kind: "text",
          text: rawText,
          sentAt: new Date().toISOString()
        },
        allowClaimOpk
      });

      const insertedRow = await sbTransport.insertMessage(packet);
      const notifyRes = await DuitKu.api.chat.notifyMessage(activeConv.conversationUuid, {
        messageId: packet.id,
        hasMedia: false
      });

      input.value = "";
      if (notifyRes && notifyRes.conversation) {
        activeConv = notifyRes.conversation;
        updateThreadHeaderUi();
      }

      if (!renderedMessages.some((m) => m.id === packet.id)) {
        const [decItem] = await decryptAndNormalizeRows([
          insertedRow || {
            id: packet.id,
            conversation_id: packet.conversationId,
            sender_uuid: packet.senderUuid,
            sender_device_id: packet.senderDeviceId,
            ciphertext: packet.ciphertext,
            content_iv: packet.contentIv,
            aad: packet.aad,
            sender_signature: packet.senderSignature,
            device_envelopes: packet.deviceEnvelopes,
            created_at: new Date().toISOString()
          }
        ]);
        renderedMessages.push(decItem);
        renderMessageStream(true);
      }

      await refreshAllLists();
    } catch (err) {
      DuitKu.showToast(err.message || "Gagal mengenkripsi atau mengirim pesan.", "error", 5000);
    } finally {
      DuitKu.form.setButtonLoading(btn, false);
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
      return {
        messageId: msgObj.id,
        senderUuid: msgObj.senderUuid,
        senderDeviceId: String(raw.sender_device_id || raw.senderDeviceId || "").toLowerCase(),
        createdAt: msgObj.createdAt,
        plaintext:
          msgObj.decrypted && msgObj.decrypted.ok && msgObj.decrypted.payload
            ? String(msgObj.decrypted.payload.text || "")
            : "",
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

    // Initialize Authenticated Session, E2EE Device Keys, & Transport
    try {
      const [meBundle, cfg] = await Promise.all([
        DuitKu.api.social.getMe(),
        DuitKu.api.chat.getConfig()
      ]);
      mySocial = meBundle;
      myPublicUuid = meBundle.profile.publicUuid;
      chatConfig = cfg || { configured: false };

      const dev = await DuitKuE2EE.ensureDeviceInitialized(myPublicUuid);
      myDeviceUuid = dev.deviceUuid;
      const pillText = document.getElementById("e2ee-device-pill-text");
      if (pillText) {
        pillText.textContent = `Kunci E2EE Aktif • #${myDeviceUuid.slice(0, 6)}`;
      }

      await initSupabaseTransport();
      await loadStaffOfficialControlsIfEligible();
      await refreshAllLists();

      const params = new URLSearchParams(location.search);
      const withParam = params.get("with");
      const convParam = params.get("conv");
      if (withParam) {
        history.replaceState({}, "", "chat.html");
        await openConversationWithTarget(withParam);
      } else if (convParam) {
        history.replaceState({}, "", "chat.html");
        const res = await DuitKu.api.chat.getConversation(convParam);
        if (res.conversation) {
          await openConversationByObject(res.conversation);
        }
      }
    } catch (err) {
      const pillText = document.getElementById("e2ee-device-pill-text");
      if (pillText) pillText.textContent = "Periksa Koneksi E2EE";
      DuitKu.showToast(err.message || "Gagal menyiapkan modul Chat Privat E2EE.", "error");
    }
  });
})();
