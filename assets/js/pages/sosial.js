(function () {
  let myBundle = null;
  let activeTab = "search";
  let activeConnSubtab = "followers";
  let searchTimer = null;
  let inspectedUuid = null;

  // Phases 5 & 6: Story & Expense Recap Studio State
  const STORY_CHROME_PREFS_KEY = "duitku_story_chrome_prefs_v1";

  function loadSavedStoryChromePrefs() {
    try {
      const raw = localStorage.getItem(STORY_CHROME_PREFS_KEY);
      if (!raw) return { showProfileHeader: true, showWatermark: true };
      const parsed = JSON.parse(raw);
      return {
        showProfileHeader: parsed?.showProfileHeader !== false,
        showWatermark: parsed?.showWatermark !== false
      };
    } catch (_) {
      return { showProfileHeader: true, showWatermark: true };
    }
  }

  function saveStoryChromePrefs(showProfileHeader, showWatermark) {
    try {
      localStorage.setItem(
        STORY_CHROME_PREFS_KEY,
        JSON.stringify({
          showProfileHeader: Boolean(showProfileHeader),
          showWatermark: Boolean(showWatermark)
        })
      );
    } catch (_) {}
  }

  const initialChromePrefs = loadSavedStoryChromePrefs();
  let storyRings = [];
  let creatorState = {
    templateType: "EXPENSE_RECAP",
    themeKey: "emerald_mint",
    showProfileHeader: initialChromePrefs.showProfileHeader,
    showWatermark: initialChromePrefs.showWatermark,
    recapPeriod: "TODAY",
    recapDisplayMode: "FULL",
    recapCaption: "",
    quoteText: "Jangan menabung apa yang tersisa setelah belanja, tapi belanjakan apa yang tersisa setelah menabung.",
    quoteAuthor: "Warren Buffett",
    quoteCaption: "",
    statusHeadline: "CATATAN HARI INI",
    statusBody: "Disiplin catat pengeluaran kecil setiap hari biar akhir bulan tetap tenang!",
    activityIcon: "bolt",
    activityTitle: "Evaluasi Anggaran Mingguan",
    activityNote: "Cek pos pengeluaran makan & transportasi minggu ini.",
    activityLocation: "Jakarta • Malam Ini",
    musicTrack: "Hati-Hati di Jalan",
    musicArtist: "Tulus",
    musicMood: "Teman Fokus Malam",
    musicLyric: "Perjalanan membawamu bertemu denganku...",
    profileInvite: "Yuk saling terhubung di Jejaring Privat & Chat E2EE DuitKu!",
    announceBadge: "PENGUMUMAN",
    announceTitle: "Target Tabungan Bulan Ini Tercapai!",
    announceBody: "Konsisten menyisihkan 20% pemasukan di awal bulan terbukti efektif menjaga arus kas.",
    announceFooter: "#DisiplinFinansial",
    photoHeadline: "",
    photoCaption: "",
    stagedPhoto: null // { bytes, blob, previewUrl, mimeType, byteLength }
  };
  let activeViewerRingIdx = -1;
  let activeViewerStoryIdx = 0;
  let storyAutoTimer = null;

  function renderAvatarHtml(avatarUrl, displayName, sizeCls = "w-11 h-11", iconSize = "text-[22px]") {
    const esc = DuitKu.escapeHtml;
    if (avatarUrl) {
      return `<div class="${sizeCls} rounded-full bg-primary-container overflow-hidden shrink-0"><img src="${esc(avatarUrl)}" alt="${esc(displayName || "Profil")}" referrerpolicy="no-referrer" class="w-full h-full object-cover" /></div>`;
    }
    return `<div class="${sizeCls} rounded-full bg-primary-container text-secondary-container flex items-center justify-center shrink-0"><span class="material-symbols-outlined ${iconSize}">person</span></div>`;
  }

  function renderChatBadge() {
    const st = DuitKu.loadState();
    const chatCount =
      Math.max(0, Number(st?.socialSummary?.unreadChatCount) || 0) +
      Math.max(0, Number(st?.socialSummary?.pendingChatRequests) || 0);
    const toChatBadge = document.getElementById("social-to-chat-badge");
    if (toChatBadge) {
      if (chatCount > 0) {
        toChatBadge.textContent = String(chatCount);
        toChatBadge.classList.remove("hidden");
        toChatBadge.classList.add("inline-flex");
      } else {
        toChatBadge.classList.add("hidden");
        toChatBadge.classList.remove("inline-flex");
      }
    }
  }

  function renderHeroSummary() {
    if (!myBundle) return;
    const esc = DuitKu.escapeHtml;
    const p = myBundle.profile;
    const c = myBundle.counts;

    const avatarEl = document.getElementById("my-social-avatar");
    if (avatarEl) {
      avatarEl.innerHTML = p.avatarUrl
        ? `<img src="${esc(p.avatarUrl)}" alt="${esc(p.displayName)}" referrerpolicy="no-referrer" class="w-full h-full object-cover" />`
        : `<span class="material-symbols-outlined text-[30px]">person</span>`;
    }

    document.getElementById("my-social-name").textContent = p.displayName || "Pengguna";
    document.getElementById("my-social-verified").innerHTML = DuitKu.renderVerifiedBadge(p.verifiedRole);
    document.getElementById("my-social-username").textContent = `@${p.username}`;
    document.getElementById("my-social-bio").textContent =
      p.bio || "Belum ada bio singkat. Tambahkan bio pada tab Privasi.";

    const privPill = document.getElementById("my-social-privacy-pill");
    if (privPill) {
      privPill.innerHTML = p.isPrivate
        ? `<span class="material-symbols-outlined text-[13px]">lock</span><span>Privat</span>`
        : `<span class="material-symbols-outlined text-[13px]">public</span><span>Publik</span>`;
    }

    document.getElementById("stat-my-followers").textContent = String(c.followers || 0);
    document.getElementById("stat-my-following").textContent = String(c.following || 0);
    document.getElementById("stat-my-requests").textContent = String(c.pendingIncoming || 0);

    const reqBadge = document.getElementById("tab-requests-badge");
    if (reqBadge) {
      if (c.pendingIncoming > 0) {
        reqBadge.textContent = String(c.pendingIncoming);
        reqBadge.classList.remove("hidden");
        reqBadge.classList.add("inline-flex");
      } else {
        reqBadge.classList.add("hidden");
        reqBadge.classList.remove("inline-flex");
      }
    }

    renderChatBadge();

    // Populate settings forms
    const unameIn = document.getElementById("input-social-username");
    const nameIn = document.getElementById("input-social-displayname");
    const bioIn = document.getElementById("input-social-bio");
    if (unameIn && document.activeElement !== unameIn) unameIn.value = p.username || "";
    if (nameIn && document.activeElement !== nameIn) nameIn.value = p.displayName || "";
    if (bioIn && document.activeElement !== bioIn) {
      bioIn.value = p.bio || "";
      updateBioCounter();
    }
    const privToggle = document.getElementById("toggle-is-private");
    const discToggle = document.getElementById("toggle-is-discoverable");
    if (privToggle) privToggle.checked = Boolean(p.isPrivate);
    if (discToggle) discToggle.checked = Boolean(p.isDiscoverable);

    const priv = myBundle.privacy || {};
    const polSel = document.getElementById("select-stranger-policy");
    if (polSel) polSel.value = priv.strangerChatPolicy || "FOLLOWERS";
    const setChk = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.checked = Boolean(val);
    };
    setChk("toggle-allow-stranger-chat", priv.allowStrangerChat);
    setChk("toggle-allow-stranger-media", priv.allowStrangerMedia);
    setChk("toggle-allow-group-invites", priv.allowGroupInvites);
    setChk("toggle-show-read-receipts", priv.showReadReceipts);
    setChk("toggle-show-online-status", priv.showOnlineStatus);
    setChk("toggle-show-typing", priv.showTypingIndicator);
  }

  function updateBioCounter() {
    const bioIn = document.getElementById("input-social-bio");
    const counter = document.getElementById("bio-char-counter");
    if (bioIn && counter) {
      counter.textContent = `${bioIn.value.length} / 240`;
    }
  }

  function switchTab(tabName) {
    activeTab = tabName;
    document.querySelectorAll(".social-tab-btn").forEach((btn) => {
      const isAct = btn.getAttribute("data-social-tab") === tabName;
      btn.className = isAct
        ? "social-tab-btn py-2 px-1 sm:px-3 rounded-lg font-label-sm sm:font-label-md text-label-sm sm:text-label-md text-center justify-center inline-flex items-center gap-1 bg-surface-container-lowest text-primary font-bold shadow-sm transition-all relative"
        : "social-tab-btn py-2 px-1 sm:px-3 rounded-lg font-label-sm sm:font-label-md text-label-sm sm:text-label-md text-center justify-center inline-flex items-center gap-1 text-on-surface-variant hover:text-primary transition-all relative";
    });

    ["search", "requests", "connections", "settings"].forEach((t) => {
      const panel = document.getElementById(`panel-social-${t}`);
      if (!panel) return;
      if (t === tabName) {
        panel.classList.remove("hidden");
        panel.classList.add("flex");
      } else {
        panel.classList.add("hidden");
        panel.classList.remove("flex");
      }
    });

    if (tabName === "requests") loadFollowRequests();
    if (tabName === "connections") loadConnections(activeConnSubtab);
    if (tabName === "settings") loadBlockedUsers();
  }

  function renderRelationshipActionBtn(user) {
    const esc = DuitKu.escapeHtml;
    const uuid = esc(user.publicUuid);
    const rel = user.relationship || "NONE";

    if (rel === "SELF") {
      return `<span class="px-3 py-1.5 rounded-xl bg-surface-container text-on-surface-variant font-label-sm text-label-sm font-bold">Akunmu</span>`;
    }
    if (rel === "FOLLOWING") {
      return `<button type="button" data-action-unfollow="${uuid}" class="px-3 py-1.5 rounded-xl bg-secondary-container text-primary font-label-sm text-label-sm font-bold hover:opacity-90 transition-all shrink-0">Mengikuti</button>`;
    }
    if (rel === "REQUESTED") {
      return `<button type="button" data-action-cancel-req="${uuid}" class="px-3 py-1.5 rounded-xl bg-surface-container-high text-primary font-label-sm text-label-sm font-bold hover:bg-error-container/50 hover:text-on-error-container transition-all shrink-0">Menunggu</button>`;
    }
    if (rel === "REJECTED") {
      return `<span class="px-3 py-1.5 rounded-xl bg-surface-container text-outline font-label-sm text-label-sm font-semibold shrink-0">Tertunda</span>`;
    }
    return `<button type="button" data-action-follow="${uuid}" class="px-3.5 py-1.5 rounded-xl bg-primary-container hover:bg-primary text-on-primary font-label-sm text-label-sm font-bold shadow-sm transition-all shrink-0">Ikuti</button>`;
  }

  async function executeSearch(rawQuery) {
    const wrap = document.getElementById("social-search-results");
    const q = String(rawQuery || "").trim();
    const clearBtn = document.getElementById("btn-clear-social-search");
    if (clearBtn) {
      clearBtn.classList.toggle("hidden", !q);
    }

    if (!q || !/[a-zA-Z0-9]/.test(q)) {
      wrap.innerHTML = `
        <div class="bg-surface-container-lowest rounded-2xl p-space-xl text-center shadow-sm">
          <div class="w-12 h-12 rounded-full bg-surface-container mx-auto flex items-center justify-center text-primary mb-2.5">
            <span class="material-symbols-outlined text-[24px]">person_search</span>
          </div>
          <p class="font-headline-sm text-headline-sm text-primary font-bold">Temukan Teman di DuitKu</p>
          <p class="font-body-sm text-body-sm text-on-surface-variant max-w-sm mx-auto mt-1">Ketik minimal 1 huruf atau angka pada kolom pencarian di atas untuk mencari \`@username\` pengguna lain.</p>
        </div>`;
      return;
    }

    wrap.innerHTML = `<div class="bg-surface-container-lowest rounded-2xl p-space-lg text-center font-body-sm text-on-surface-variant shadow-sm">Mencari pengguna...</div>`;

    try {
      const res = await DuitKu.api.social.search(q, 20);
      const users = res.users || [];
      if (!users.length) {
        wrap.innerHTML = `
          <div class="bg-surface-container-lowest rounded-2xl p-space-xl text-center shadow-sm">
            <span class="material-symbols-outlined text-outline text-[30px] mb-1">search_off</span>
            <p class="font-headline-sm text-headline-sm text-primary font-bold">Pengguna Tidak Ditemukan</p>
            <p class="font-body-sm text-body-sm text-on-surface-variant mt-1">Tidak ada profil yang cocok atau pengguna menonaktifkan penemuan username.</p>
          </div>`;
        return;
      }

      const esc = DuitKu.escapeHtml;
      wrap.innerHTML = users
        .map(
          (u) => `
          <div class="bg-surface-container-lowest rounded-2xl p-3.5 shadow-sm flex items-center justify-between gap-3 hover:bg-surface-container-low/40 transition-colors">
            <button type="button" data-open-profile="${esc(u.publicUuid)}" class="flex items-center gap-3 min-w-0 flex-1 text-left">
              ${renderAvatarHtml(u.avatarUrl, u.displayName)}
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="font-label-md text-label-md text-primary font-bold truncate">${esc(u.displayName)}</span>
                  ${DuitKu.renderVerifiedBadge(u.verifiedRole)}
                  ${
                    u.isPrivate
                      ? `<span class="material-symbols-outlined text-[14px] text-outline" title="Akun Privat">lock</span>`
                      : `<span class="material-symbols-outlined text-[14px] text-secondary" title="Akun Publik">public</span>`
                  }
                </div>
                <div class="flex flex-wrap items-center gap-1.5 mt-0.5">
                  <span class="font-body-sm text-body-sm text-on-surface-variant truncate">@${esc(u.username)}</span>
                  ${
                    u.followsYou
                      ? `<span class="px-2 py-0.5 rounded-full bg-surface-container-high text-primary font-label-sm text-[10px] font-bold">Mengikuti Kamu</span>`
                      : ""
                  }
                </div>
              </div>
            </button>
            <div class="flex items-center gap-1.5 shrink-0">
              ${
                u.relationship !== "SELF"
                  ? `<a href="chat.html?with=${esc(u.publicUuid)}" title="Kirim Pesan E2EE" aria-label="Chat @${esc(u.username)}" class="w-8 h-8 rounded-xl bg-surface-container hover:bg-secondary-container text-primary flex items-center justify-center transition-colors"><span class="material-symbols-outlined text-[17px]">chat</span></a>`
                  : ""
              }
              ${renderRelationshipActionBtn(u)}
            </div>
          </div>`
        )
        .join("");
    } catch (err) {
      wrap.innerHTML = `<div class="bg-error-container/40 text-on-error-container rounded-2xl p-space-md text-center font-body-sm">${DuitKu.escapeHtml(err.message || "Gagal mencari pengguna.")}</div>`;
    }
  }

  async function loadFollowRequests() {
    const inList = document.getElementById("incoming-requests-list");
    const outList = document.getElementById("outgoing-requests-list");
    if (!inList || !outList) return;

    try {
      const res = await DuitKu.api.social.getRequests();
      const incoming = res.incoming || [];
      const outgoing = res.outgoing || [];
      const esc = DuitKu.escapeHtml;

      document.getElementById("incoming-req-count-pill").textContent = `${incoming.length} Menunggu`;
      document.getElementById("outgoing-req-count-pill").textContent = `${outgoing.length} Terkirim`;

      inList.innerHTML = incoming.length
        ? incoming
            .map(
              (u) => `
              <div class="p-3 rounded-xl bg-surface-container-low/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <button type="button" data-open-profile="${esc(u.publicUuid)}" class="flex items-center gap-3 min-w-0 text-left">
                  ${renderAvatarHtml(u.avatarUrl, u.displayName, "w-10 h-10", "text-[20px]")}
                  <div class="min-w-0">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <span class="font-label-md text-label-md text-primary font-bold truncate">${esc(u.displayName)}</span>
                      ${DuitKu.renderVerifiedBadge(u.verifiedRole)}
                    </div>
                    <span class="font-body-sm text-body-sm text-on-surface-variant block truncate">@${esc(u.username)}</span>
                  </div>
                </button>
                <div class="grid grid-cols-2 sm:flex items-center gap-2 shrink-0">
                  <button type="button" data-accept-req="${esc(u.publicUuid)}" class="px-3.5 py-2 rounded-xl bg-primary-container hover:bg-primary text-on-primary font-label-sm text-label-sm font-bold text-center transition-all">
                    Terima
                  </button>
                  <button type="button" data-reject-req="${esc(u.publicUuid)}" class="px-3.5 py-2 rounded-xl bg-surface-container-highest hover:bg-error-container text-primary hover:text-on-error-container font-label-sm text-label-sm font-bold text-center transition-all">
                    Tolak
                  </button>
                </div>
              </div>`
            )
            .join("")
        : `<p class="font-body-sm text-body-sm text-on-surface-variant py-4 text-center">Belum ada permintaan mengikuti baru.</p>`;

      outList.innerHTML = outgoing.length
        ? outgoing
            .map(
              (u) => `
              <div class="p-3 rounded-xl bg-surface-container-low/50 flex items-center justify-between gap-3">
                <button type="button" data-open-profile="${esc(u.publicUuid)}" class="flex items-center gap-3 min-w-0 flex-1 text-left">
                  ${renderAvatarHtml(u.avatarUrl, u.displayName, "w-10 h-10", "text-[20px]")}
                  <div class="min-w-0">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <span class="font-label-md text-label-md text-primary font-bold truncate">${esc(u.displayName)}</span>
                      ${DuitKu.renderVerifiedBadge(u.verifiedRole)}
                    </div>
                    <span class="font-body-sm text-body-sm text-on-surface-variant block truncate">@${esc(u.username)}</span>
                  </div>
                </button>
                <button type="button" data-action-cancel-req="${esc(u.publicUuid)}" class="px-3 py-1.5 rounded-xl bg-surface-container-highest hover:bg-error-container text-primary hover:text-on-error-container font-label-sm text-label-sm font-bold shrink-0 transition-colors">
                  Batalkan
                </button>
              </div>`
            )
            .join("")
        : `<p class="font-body-sm text-body-sm text-on-surface-variant py-4 text-center">Tidak ada permintaan mengikuti terkirim yang sedang menunggu.</p>`;
    } catch (err) {
      inList.innerHTML = `<p class="font-body-sm text-error py-3 text-center">${DuitKu.escapeHtml(err.message)}</p>`;
    }
  }

  async function loadConnections(subtab = "followers") {
    activeConnSubtab = subtab;
    document.querySelectorAll(".conn-subtab-btn").forEach((btn) => {
      const act = btn.getAttribute("data-conn-subtab") === subtab;
      btn.className = act
        ? "conn-subtab-btn py-2 px-3 rounded-lg font-label-md text-label-md text-center justify-center bg-surface-container-lowest text-primary font-bold shadow-sm transition-all"
        : "conn-subtab-btn py-2 px-3 rounded-lg font-label-md text-label-md text-center justify-center text-on-surface-variant hover:text-primary transition-all";
    });

    const wrap = document.getElementById("connections-list-wrap");
    if (!wrap || !myBundle) return;
    wrap.innerHTML = `<p class="font-body-sm text-on-surface-variant py-4 text-center">Memuat daftar koneksi...</p>`;

    try {
      const myUuid = myBundle.profile.publicUuid;
      const res =
        subtab === "followers"
          ? await DuitKu.api.social.getFollowers(myUuid, 50)
          : await DuitKu.api.social.getFollowing(myUuid, 50);
      const users = res.users || [];
      const esc = DuitKu.escapeHtml;

      if (!users.length) {
        wrap.innerHTML = `<p class="font-body-sm text-body-sm text-on-surface-variant py-6 text-center">${
          subtab === "followers"
            ? "Belum ada pengikut yang disetujui."
            : "Kamu belum mengikuti pengguna mana pun."
        }</p>`;
        return;
      }

      wrap.innerHTML = users
        .map(
          (u) => `
          <div class="p-3 rounded-xl bg-surface-container-low/60 flex items-center justify-between gap-3">
            <button type="button" data-open-profile="${esc(u.publicUuid)}" class="flex items-center gap-3 min-w-0 flex-1 text-left">
              ${renderAvatarHtml(u.avatarUrl, u.displayName, "w-10 h-10", "text-[20px]")}
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="font-label-md text-label-md text-primary font-bold truncate">${esc(u.displayName)}</span>
                  ${DuitKu.renderVerifiedBadge(u.verifiedRole)}
                </div>
                <span class="font-body-sm text-body-sm text-on-surface-variant block truncate">@${esc(u.username)}</span>
              </div>
            </button>
            <div class="flex items-center gap-1.5 shrink-0">
              <a href="chat.html?with=${esc(u.publicUuid)}" title="Kirim Pesan E2EE" class="px-2.5 py-1.5 rounded-xl bg-surface-container hover:bg-secondary-container text-primary font-label-sm text-label-sm font-bold inline-flex items-center gap-1 transition-colors">
                <span class="material-symbols-outlined text-[15px]">lock</span>
                <span>Chat</span>
              </a>
              ${
                subtab === "followers"
                  ? `<button type="button" data-remove-follower="${esc(u.publicUuid)}" class="px-3 py-1.5 rounded-xl bg-surface-container-highest hover:bg-error-container text-primary hover:text-on-error-container font-label-sm text-label-sm font-bold shrink-0 transition-colors">Hapus</button>`
                  : `<button type="button" data-action-unfollow="${esc(u.publicUuid)}" class="px-3 py-1.5 rounded-xl bg-secondary-container hover:bg-error-container text-primary hover:text-on-error-container font-label-sm text-label-sm font-bold shrink-0 transition-colors">Berhenti Ikuti</button>`
              }
            </div>
          </div>`
        )
        .join("");
    } catch (err) {
      wrap.innerHTML = `<p class="font-body-sm text-error py-4 text-center">${DuitKu.escapeHtml(err.message)}</p>`;
    }
  }

  async function loadBlockedUsers() {
    const wrap = document.getElementById("blocked-users-list");
    const pill = document.getElementById("blocked-users-count-pill");
    if (!wrap) return;

    try {
      const res = await DuitKu.api.social.getBlocks();
      const blocked = res.blocked || [];
      const esc = DuitKu.escapeHtml;
      if (pill) pill.textContent = `${blocked.length} Akun`;

      if (!blocked.length) {
        wrap.innerHTML = `<p class="font-body-sm text-body-sm text-on-surface-variant py-3 text-center">Tidak ada akun yang diblokir.</p>`;
        return;
      }

      wrap.innerHTML = blocked
        .map(
          (b) => `
          <div class="p-3 rounded-xl bg-surface-container-low flex items-center justify-between gap-3">
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="font-label-md text-label-md text-primary font-bold truncate">${esc(b.displayName)}</span>
                ${DuitKu.renderVerifiedBadge(b.verifiedRole)}
              </div>
              <span class="font-body-sm text-body-sm text-on-surface-variant block truncate">@${esc(b.username)}</span>
            </div>
            <button type="button" data-unblock-user="${esc(b.publicUuid)}" class="px-3 py-1.5 rounded-xl bg-secondary-container hover:bg-secondary-fixed text-primary font-label-sm text-label-sm font-bold shrink-0 transition-colors">
              Buka Blokir
            </button>
          </div>`
        )
        .join("");
    } catch (err) {
      wrap.innerHTML = `<p class="font-body-sm text-error py-3 text-center">${DuitKu.escapeHtml(err.message)}</p>`;
    }
  }

  async function openProfileModal(identifier) {
    const modal = document.getElementById("modal-social-profile");
    const body = document.getElementById("modal-profile-body");
    if (!modal || !body) return;

    inspectedUuid = identifier;
    modal.classList.remove("hidden");
    modal.classList.add("flex");
    body.innerHTML = `<p class="font-body-sm text-on-surface-variant py-6 text-center">Memuat profil...</p>`;

    try {
      const res = await DuitKu.api.social.getProfile(identifier);
      const p = res.profile;
      inspectedUuid = p.publicUuid;
      const esc = DuitKu.escapeHtml;

      const statsOrLockHtml =
        p.relationship === "BLOCKED"
          ? `<div class="rounded-xl bg-error-container/40 p-3.5 text-center">
               <p class="font-label-md text-label-md text-on-error-container font-bold">Pengguna Ini Kamu Blokir</p>
               <p class="font-body-sm text-body-sm text-on-error-container/90 mt-0.5">Ia tidak dapat mencari profilmu, mengikuti, atau mengirim pesan.</p>
             </div>`
          : p.canViewContent
          ? `<p class="font-body-md text-body-md text-on-surface bg-surface-container-low rounded-xl p-3">${esc(
              p.bio || "Belum menulis bio profil."
            )}</p>
             <div class="grid grid-cols-2 gap-2">
               <div class="rounded-xl bg-surface-container-low p-2.5 text-center">
                 <span class="font-headline-sm text-headline-sm text-primary font-bold block tabular-nums">${p.followersCount ?? 0}</span>
                 <span class="font-label-sm text-label-sm text-on-surface-variant font-bold uppercase">Pengikut</span>
               </div>
               <div class="rounded-xl bg-surface-container-low p-2.5 text-center">
                 <span class="font-headline-sm text-headline-sm text-primary font-bold block tabular-nums">${p.followingCount ?? 0}</span>
                 <span class="font-label-sm text-label-sm text-on-surface-variant font-bold uppercase">Mengikuti</span>
               </div>
             </div>`
          : `<div class="rounded-xl bg-surface-container-low p-4 text-center flex flex-col items-center gap-1">
               <span class="material-symbols-outlined text-primary text-[24px]">lock</span>
               <p class="font-label-md text-label-md text-primary font-bold">Akun Ini Bersifat Privat</p>
               <p class="font-body-sm text-body-sm text-on-surface-variant">Kirim permintaan mengikuti untuk melihat bio, koneksi, dan story pengguna ini.</p>
             </div>`;

      let actionRowHtml = "";
      if (p.relationship !== "SELF") {
        if (p.relationship === "BLOCKED") {
          actionRowHtml = `
            <button type="button" data-unblock-user="${esc(p.publicUuid)}" class="w-full py-2.5 rounded-xl bg-secondary-container text-primary font-label-md text-label-md font-bold">
              Buka Blokir @${esc(p.username)}
            </button>`;
        } else {
          const primaryBtn = p.incomingRequestPending
            ? `<button type="button" data-accept-req="${esc(p.publicUuid)}" class="flex-1 py-2.5 rounded-xl bg-primary-container text-on-primary font-label-md text-label-md font-bold">Terima Permintaan</button>`
            : p.relationship === "FOLLOWING"
            ? `<button type="button" data-action-unfollow="${esc(p.publicUuid)}" class="flex-1 py-2.5 rounded-xl bg-secondary-container text-primary font-label-md text-label-md font-bold">Berhenti Mengikuti</button>`
            : p.relationship === "REQUESTED"
            ? `<button type="button" data-action-cancel-req="${esc(p.publicUuid)}" class="flex-1 py-2.5 rounded-xl bg-surface-container-high text-primary font-label-md text-label-md font-bold">Batalkan Permintaan</button>`
            : p.relationship === "REJECTED"
            ? `<button type="button" disabled class="flex-1 py-2.5 rounded-xl bg-surface-container text-outline font-label-md text-label-md font-bold cursor-not-allowed">Menunggu Cooldown 24j</button>`
            : `<button type="button" data-action-follow="${esc(p.publicUuid)}" class="flex-1 py-2.5 rounded-xl bg-primary-container hover:bg-primary text-on-primary font-label-md text-label-md font-bold shadow-sm">Ikuti @${esc(p.username)}</button>`;

          actionRowHtml = `
            <div class="flex flex-col gap-2">
              <div class="flex items-center gap-2">
                ${primaryBtn}
                <a href="chat.html?with=${esc(p.publicUuid)}" class="px-3.5 py-2.5 rounded-xl bg-secondary-container hover:bg-secondary-fixed text-primary font-label-md text-label-md font-bold shrink-0 inline-flex items-center gap-1.5 transition-colors">
                  <span class="material-symbols-outlined text-[17px]">lock</span>
                  <span>Chat E2EE</span>
                </a>
              </div>
              <div class="grid grid-cols-2 gap-2">
                <button type="button" data-report-user="${esc(p.publicUuid)}" data-report-handle="${esc(p.username)}" data-report-staff="${p.verifiedRole ? "1" : "0"}" class="py-2 rounded-xl bg-surface-container-high hover:bg-error-container/50 text-primary hover:text-on-error-container font-label-sm text-label-sm font-bold flex items-center justify-center gap-1 transition-colors">
                  <span class="material-symbols-outlined text-[16px]">flag</span>
                  <span>Laporkan</span>
                </button>
                <button type="button" data-block-user="${esc(p.publicUuid)}" data-block-handle="${esc(p.username)}" class="py-2 rounded-xl bg-error-container/50 hover:bg-error-container text-on-error-container font-label-sm text-label-sm font-bold flex items-center justify-center gap-1 transition-colors" title="Blokir pengguna">
                  <span class="material-symbols-outlined text-[16px]">block</span>
                  <span>Blokir</span>
                </button>
              </div>
            </div>`;
        }
      }

      body.innerHTML = `
        <div class="flex items-center gap-3.5">
          ${renderAvatarHtml(p.avatarUrl, p.displayName, "w-16 h-16", "text-[30px]")}
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-1.5">
              <h3 class="font-headline-sm text-headline-sm text-primary font-bold truncate">${esc(p.displayName)}</h3>
              ${DuitKu.renderVerifiedBadge(p.verifiedRole)}
            </div>
            <p class="font-body-md text-body-md text-on-surface-variant truncate">@${esc(p.username)}</p>
            <div class="flex flex-wrap items-center gap-1.5 mt-1">
              <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-surface-container text-on-surface-variant font-label-sm text-[10px] font-bold">
                <span class="material-symbols-outlined text-[12px]">${p.isPrivate ? "lock" : "public"}</span>
                <span>${p.isPrivate ? "Profil Privat" : "Profil Publik"}</span>
              </span>
              ${
                p.isMutual
                  ? `<span class="px-2 py-0.5 rounded-full bg-secondary-container text-primary font-label-sm text-[10px] font-bold">Saling Mengikuti</span>`
                  : p.followsYou
                  ? `<span class="px-2 py-0.5 rounded-full bg-surface-container-high text-primary font-label-sm text-[10px] font-bold">Mengikuti Kamu</span>`
                  : ""
              }
            </div>
          </div>
        </div>
        ${statsOrLockHtml}
        ${actionRowHtml}
      `;
    } catch (err) {
      body.innerHTML = `<div class="rounded-xl bg-error-container/40 text-on-error-container p-4 text-center font-body-sm">${DuitKu.escapeHtml(err.message || "Profil tidak dapat diakses.")}</div>`;
    }
  }

  function closeProfileModal() {
    const modal = document.getElementById("modal-social-profile");
    if (modal) {
      modal.classList.add("hidden");
      modal.classList.remove("flex");
    }
    inspectedUuid = null;
  }

  /* ========================================================================
   * Phases 5 & 6: Story Ring Bar, 8-Template Creator Studio, & Viewer
   * ======================================================================== */
  function formatRelativeStoryAge(isoStr) {
    if (!isoStr) return "Baru saja";
    const diffMin = Math.max(0, Math.floor((Date.now() - new Date(isoStr).getTime()) / 60000));
    if (diffMin < 1) return "Baru saja";
    if (diffMin < 60) return `${diffMin} mnt lalu`;
    const hrs = Math.floor(diffMin / 60);
    return `${hrs} jam lalu`;
  }

  async function loadStoriesFeed() {
    try {
      const res = await DuitKu.api.stories.getFeed();
      storyRings = Array.isArray(res.rings) ? res.rings : [];
      renderStoryRingsBar();
    } catch (_) {
      storyRings = [];
      renderStoryRingsBar();
    }
  }

  function renderStoryRingsBar() {
    const wrap = document.getElementById("story-rings-list");
    if (!wrap) return;
    const esc = DuitKu.escapeHtml;
    const meProfile = myBundle?.profile || {};
    const myRingIdx = storyRings.findIndex((r) => r.isMe);
    const myRing = myRingIdx >= 0 ? storyRings[myRingIdx] : null;

    const createCardHtml = `
      <button type="button" data-open-creator-default class="flex flex-col items-center gap-1.5 w-16 shrink-0 group text-center">
        <div class="w-14 h-14 rounded-full p-0.5 bg-gradient-to-tr from-primary-container to-secondary relative flex items-center justify-center shadow-sm group-hover:scale-105 transition-transform">
          <div class="w-full h-full rounded-full bg-surface-container-lowest flex items-center justify-center text-primary">
            <span class="material-symbols-outlined text-[24px]">add</span>
          </div>
        </div>
        <span class="font-label-sm text-[11px] text-primary font-bold truncate w-full">Buat Baru</span>
      </button>`;

    const myStoryRingHtml = myRing
      ? `
      <button type="button" data-open-story-ring="${myRingIdx}" class="flex flex-col items-center gap-1.5 w-16 shrink-0 group text-center">
        <div class="w-14 h-14 rounded-full p-0.5 bg-gradient-to-tr from-secondary to-[#34d399] flex items-center justify-center shadow-sm group-hover:scale-105 transition-transform">
          <div class="w-full h-full rounded-full border-2 border-surface-container-lowest overflow-hidden bg-primary-container text-secondary-container flex items-center justify-center">
            ${
              meProfile.avatarUrl
                ? `<img src="${esc(meProfile.avatarUrl)}" alt="Story Saya" referrerpolicy="no-referrer" class="w-full h-full object-cover" />`
                : `<span class="material-symbols-outlined text-[22px]">person</span>`
            }
          </div>
        </div>
        <span class="font-label-sm text-[11px] text-secondary font-bold truncate w-full">Story Saya (${myRing.stories.length})</span>
      </button>`
      : "";

    const peerRingsHtml = storyRings
      .map((ring, idx) => {
        if (ring.isMe) return "";
        const ringBorderCls = ring.hasUnviewed
          ? "bg-gradient-to-tr from-[#163d32] via-secondary to-[#34d399]"
          : "bg-outline-variant/60";
        return `
          <button type="button" data-open-story-ring="${idx}" class="flex flex-col items-center gap-1.5 w-16 shrink-0 group text-center">
            <div class="w-14 h-14 rounded-full p-0.5 ${ringBorderCls} flex items-center justify-center shadow-sm group-hover:scale-105 transition-transform">
              <div class="w-full h-full rounded-full border-2 border-surface-container-lowest overflow-hidden bg-primary-container text-secondary-container flex items-center justify-center">
                ${
                  ring.author.avatarUrl
                    ? `<img src="${esc(ring.author.avatarUrl)}" alt="${esc(ring.author.displayName)}" referrerpolicy="no-referrer" class="w-full h-full object-cover" />`
                    : `<span class="material-symbols-outlined text-[22px]">person</span>`
                }
              </div>
            </div>
            <span class="font-label-sm text-[11px] ${
              ring.hasUnviewed ? "text-primary font-bold" : "text-on-surface-variant font-medium"
            } truncate w-full">@${esc(ring.author.username)}</span>
          </button>`;
      })
      .join("");

    const emptyHintHtml =
      !myRing && storyRings.length === 0
        ? `<div class="py-2 px-2 font-body-sm text-[12px] text-on-surface-variant">
             Belum ada Story aktif dalam 24 jam terakhir. Buat Kartu Rekap Pengeluaran atau Kutipan lalu bagikan ke teman atau WhatsApp!
           </div>`
        : "";

    wrap.innerHTML = `${createCardHtml}${myStoryRingHtml}${peerRingsHtml}${emptyHintHtml}`;
  }

  function buildCurrentCreatorStorySpec() {
    const p = myBundle?.profile || {};
    const st = DuitKu.loadState();
    const fallbackUser = st?.user || {};
    const fallbackSoc = st?.socialSummary || {};
    const effectiveUsername = p.username || fallbackSoc.username || "pengguna";
    const effectiveDisplayName = p.displayName || fallbackUser.name || "Pengguna DuitKu";
    const effectiveAvatarUrl = p.avatarUrl || fallbackUser.avatarUrl || "";
    const effectiveVerifiedRole =
      p.verifiedRole !== undefined ? p.verifiedRole : fallbackSoc.verifiedRole || null;
    const showProfileHeader = creatorState.showProfileHeader !== false;
    const showWatermark = creatorState.showWatermark !== false;

    const txs = Array.isArray(st?.transactions) ? st.transactions : [];
    const tpl = creatorState.templateType;
    let payload = {};

    if (tpl === "EXPENSE_RECAP") {
      const recap = DuitKuStoryEngine.computeExpenseRecap(
        txs,
        creatorState.recapPeriod,
        creatorState.recapDisplayMode
      );
      payload = {
        periodKey: recap.periodKey,
        periodLabel: recap.periodLabel,
        displayMode: recap.displayMode,
        totalDisplay: recap.totalDisplay,
        txCount: recap.txCount,
        topCategories: recap.topCategories,
        caption: creatorState.recapCaption
      };
    } else if (tpl === "QUOTE") {
      payload = {
        quoteText: creatorState.quoteText,
        authorName: creatorState.quoteAuthor,
        caption: creatorState.quoteCaption
      };
    } else if (tpl === "TEXT_STATUS") {
      payload = {
        headline: creatorState.statusHeadline,
        bodyText: creatorState.statusBody
      };
    } else if (tpl === "DAILY_ACTIVITY") {
      payload = {
        activityIcon: creatorState.activityIcon,
        activityTitle: creatorState.activityTitle,
        activityNote: creatorState.activityNote,
        locationOrTime: creatorState.activityLocation
      };
    } else if (tpl === "MUSIC_CARD") {
      payload = {
        trackTitle: creatorState.musicTrack,
        artistName: creatorState.musicArtist,
        moodTag: creatorState.musicMood,
        lyricSnippet: creatorState.musicLyric
      };
    } else if (tpl === "PROFILE_CARD") {
      payload = {
        username: effectiveUsername,
        displayName: effectiveDisplayName,
        verifiedRole: effectiveVerifiedRole,
        bio: p.bio || "",
        inviteText: creatorState.profileInvite
      };
    } else if (tpl === "ANNOUNCEMENT") {
      payload = {
        badgeLabel: creatorState.announceBadge,
        title: creatorState.announceTitle,
        bodyText: creatorState.announceBody,
        footerNote: creatorState.announceFooter
      };
    } else if (tpl === "PHOTO_STORY") {
      payload = {
        headline: creatorState.photoHeadline,
        caption: creatorState.photoCaption
      };
    }

    payload.showProfileHeader = showProfileHeader;
    payload.showWatermark = showWatermark;

    return {
      templateType: tpl,
      themeKey: creatorState.themeKey,
      showProfileHeader,
      showWatermark,
      payload,
      localPhotoPreviewUrl: creatorState.stagedPhoto?.previewUrl || null,
      author: {
        username: effectiveUsername,
        displayName: effectiveDisplayName,
        avatarUrl: effectiveAvatarUrl,
        verifiedRole: effectiveVerifiedRole
      }
    };
  }

  let previewRafId = 0;
  let previewInFlight = false;
  let previewNeedsRerun = false;

  async function runCreatorCanvasPreviewNow() {
    const canvas = document.getElementById("story-creator-canvas");
    if (!canvas || !window.DuitKuStoryEngine) return;
    if (previewInFlight) {
      previewNeedsRerun = true;
      return;
    }
    previewInFlight = true;
    try {
      do {
        previewNeedsRerun = false;
        const spec = buildCurrentCreatorStorySpec();
        await DuitKuStoryEngine.renderStoryToCanvas(canvas, spec, { previewScale: 0.5 });
      } while (previewNeedsRerun);
    } finally {
      previewInFlight = false;
    }
  }

  function scheduleCreatorCanvasPreview() {
    if (previewRafId) return;
    const raf = window.requestAnimationFrame || ((cb) => setTimeout(cb, 16));
    previewRafId = raf(() => {
      previewRafId = 0;
      runCreatorCanvasPreviewNow();
    });
  }

  function syncCreatorChromeControls() {
    const hdrChk = document.getElementById("toggle-story-show-header");
    const wmkChk = document.getElementById("toggle-story-show-watermark");
    if (hdrChk) hdrChk.checked = creatorState.showProfileHeader !== false;
    if (wmkChk) wmkChk.checked = creatorState.showWatermark !== false;
  }

  function syncCreatorThemeSwatches() {
    document.querySelectorAll(".story-theme-btn").forEach((btn) => {
      const act = btn.getAttribute("data-story-theme") === creatorState.themeKey;
      btn.classList.toggle("ring-2", act);
      btn.classList.toggle("ring-offset-2", act);
      btn.classList.toggle("ring-secondary", act);
    });
  }

  function syncRecapPeriodButtons() {
    document.querySelectorAll("[data-recap-period]").forEach((btn) => {
      const act = btn.getAttribute("data-recap-period") === creatorState.recapPeriod;
      btn.className = `py-2 px-2.5 rounded-xl font-label-sm text-[11px] font-bold text-center transition-colors ${
        act
          ? "bg-secondary-container text-primary ring-1 ring-secondary/40"
          : "bg-surface-container-low text-on-surface-variant hover:text-primary"
      }`;
    });
  }

  function renderCreatorDynamicFields() {
    const box = document.getElementById("story-dynamic-fields");
    if (!box) return;
    const esc = DuitKu.escapeHtml;
    const tpl = creatorState.templateType;

    document.querySelectorAll(".story-tpl-chip").forEach((btn) => {
      const act = btn.getAttribute("data-story-tpl") === tpl;
      btn.className = act
        ? "story-tpl-chip px-3 py-1.5 rounded-xl bg-primary-container text-on-primary font-label-sm text-[11px] font-bold shrink-0 shadow-sm"
        : "story-tpl-chip px-3 py-1.5 rounded-xl bg-surface-container-low hover:bg-surface-container text-on-surface-variant font-label-sm text-[11px] font-bold shrink-0";
    });

    syncCreatorThemeSwatches();
    syncCreatorChromeControls();

    if (tpl === "EXPENSE_RECAP") {
      const periods = [
        ["TODAY", "Hari Ini"],
        ["YESTERDAY", "Kemarin"],
        ["LAST_WEEK", "Minggu Kemarin"],
        ["LAST_MONTH", "Bulan Kemarin"]
      ];
      box.innerHTML = `
        <div class="flex flex-col gap-1.5">
          <span class="font-label-sm text-[11px] text-primary font-bold">Pilih Periode Rekap Pengeluaran</span>
          <div class="grid grid-cols-2 gap-1.5">
            ${periods
              .map(
                ([k, lbl]) => `
                <button type="button" data-recap-period="${k}" class="py-2 px-2.5 rounded-xl font-label-sm text-[11px] font-bold text-center transition-colors ${
                  creatorState.recapPeriod === k
                    ? "bg-secondary-container text-primary ring-1 ring-secondary/40"
                    : "bg-surface-container-low text-on-surface-variant hover:text-primary"
                }">${lbl}</button>`
              )
              .join("")}
          </div>
        </div>
        <div class="flex flex-col">
          <label for="inp-recap-mode" class="font-label-sm text-[11px] text-primary font-bold mb-1">Mode Tampilan Nominal</label>
          <select id="inp-recap-mode" class="w-full bg-surface-container-low text-primary font-label-sm text-label-sm font-bold px-3 py-2 rounded-xl outline-none">
            <option value="FULL" ${creatorState.recapDisplayMode === "FULL" ? "selected" : ""}>Tampilkan Total Rp &amp; Top 3 Kategori</option>
            <option value="PERCENT_ONLY" ${creatorState.recapDisplayMode === "PERCENT_ONLY" ? "selected" : ""}>Mode Privasi: Hanya Persentase Kategori (Sembunyikan Rp)</option>
          </select>
        </div>
        <div class="flex flex-col">
          <label for="inp-recap-caption" class="font-label-sm text-[11px] text-primary font-bold mb-1">Catatan Singkat (Opsional)</label>
          <input id="inp-recap-caption" type="text" maxlength="160" value="${esc(creatorState.recapCaption)}" placeholder="Contoh: Alhamdulillah minggu ini lebih hemat!" class="w-full bg-surface-container-low px-3 py-2 rounded-xl font-body-sm text-body-sm text-on-surface outline-none" />
        </div>`;
    } else if (tpl === "QUOTE") {
      box.innerHTML = `
        <div class="flex flex-col">
          <label for="inp-quote-text" class="font-label-sm text-[11px] text-primary font-bold mb-1">Isi Kutipan</label>
          <textarea id="inp-quote-text" rows="3" maxlength="280" class="w-full bg-surface-container-low px-3 py-2 rounded-xl font-body-sm text-body-sm text-on-surface outline-none resize-none">${esc(creatorState.quoteText)}</textarea>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div class="flex flex-col">
            <label for="inp-quote-author" class="font-label-sm text-[11px] text-primary font-bold mb-1">Penulis / Sumber</label>
            <input id="inp-quote-author" type="text" maxlength="60" value="${esc(creatorState.quoteAuthor)}" class="w-full bg-surface-container-low px-3 py-2 rounded-xl font-body-sm text-body-sm text-on-surface outline-none" />
          </div>
          <div class="flex flex-col">
            <label for="inp-quote-caption" class="font-label-sm text-[11px] text-primary font-bold mb-1">Tag / Catatan</label>
            <input id="inp-quote-caption" type="text" maxlength="120" value="${esc(creatorState.quoteCaption)}" placeholder="#MotivasiKeuangan" class="w-full bg-surface-container-low px-3 py-2 rounded-xl font-body-sm text-body-sm text-on-surface outline-none" />
          </div>
        </div>`;
    } else if (tpl === "TEXT_STATUS") {
      box.innerHTML = `
        <div class="flex flex-col">
          <label for="inp-status-head" class="font-label-sm text-[11px] text-primary font-bold mb-1">Judul Kecil (Opsional)</label>
          <input id="inp-status-head" type="text" maxlength="60" value="${esc(creatorState.statusHeadline)}" class="w-full bg-surface-container-low px-3 py-2 rounded-xl font-body-sm text-body-sm text-on-surface outline-none" />
        </div>
        <div class="flex flex-col">
          <label for="inp-status-body" class="font-label-sm text-[11px] text-primary font-bold mb-1">Teks Status</label>
          <textarea id="inp-status-body" rows="3" maxlength="320" class="w-full bg-surface-container-low px-3 py-2 rounded-xl font-body-sm text-body-sm text-on-surface outline-none resize-none">${esc(creatorState.statusBody)}</textarea>
        </div>`;
    } else if (tpl === "DAILY_ACTIVITY") {
      box.innerHTML = `
        <div class="flex flex-col">
          <label for="inp-act-title" class="font-label-sm text-[11px] text-primary font-bold mb-1">Aktivitas Saat Ini</label>
          <input id="inp-act-title" type="text" maxlength="80" value="${esc(creatorState.activityTitle)}" class="w-full bg-surface-container-low px-3 py-2 rounded-xl font-body-sm text-body-sm text-on-surface outline-none" />
        </div>
        <div class="flex flex-col">
          <label for="inp-act-note" class="font-label-sm text-[11px] text-primary font-bold mb-1">Deskripsi Singkat</label>
          <textarea id="inp-act-note" rows="2" maxlength="200" class="w-full bg-surface-container-low px-3 py-2 rounded-xl font-body-sm text-body-sm text-on-surface outline-none resize-none">${esc(creatorState.activityNote)}</textarea>
        </div>
        <div class="flex flex-col">
          <label for="inp-act-loc" class="font-label-sm text-[11px] text-primary font-bold mb-1">Lokasi / Waktu (Opsional)</label>
          <input id="inp-act-loc" type="text" maxlength="60" value="${esc(creatorState.activityLocation)}" class="w-full bg-surface-container-low px-3 py-2 rounded-xl font-body-sm text-body-sm text-on-surface outline-none" />
        </div>`;
    } else if (tpl === "MUSIC_CARD") {
      box.innerHTML = `
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div class="flex flex-col">
            <label for="inp-mus-track" class="font-label-sm text-[11px] text-primary font-bold mb-1">Judul Lagu</label>
            <input id="inp-mus-track" type="text" maxlength="80" value="${esc(creatorState.musicTrack)}" class="w-full bg-surface-container-low px-3 py-2 rounded-xl font-body-sm text-body-sm text-on-surface outline-none" />
          </div>
          <div class="flex flex-col">
            <label for="inp-mus-artist" class="font-label-sm text-[11px] text-primary font-bold mb-1">Artis / Penyanyi</label>
            <input id="inp-mus-artist" type="text" maxlength="70" value="${esc(creatorState.musicArtist)}" class="w-full bg-surface-container-low px-3 py-2 rounded-xl font-body-sm text-body-sm text-on-surface outline-none" />
          </div>
        </div>
        <div class="flex flex-col">
          <label for="inp-mus-lyric" class="font-label-sm text-[11px] text-primary font-bold mb-1">Penggalan Lirik / Mood</label>
          <input id="inp-mus-lyric" type="text" maxlength="180" value="${esc(creatorState.musicLyric)}" class="w-full bg-surface-container-low px-3 py-2 rounded-xl font-body-sm text-body-sm text-on-surface outline-none" />
        </div>`;
    } else if (tpl === "PROFILE_CARD") {
      box.innerHTML = `
        <div class="rounded-xl bg-surface-container-low p-3 font-body-sm text-[12px] text-on-surface-variant">
          Menampilkan kartu undangan resmi untuk <strong class="text-primary">@${esc(myBundle?.profile?.username || "pengguna")}</strong> agar teman di WhatsApp mudah menambahkan akunmu.
        </div>
        <div class="flex flex-col">
          <label for="inp-prof-invite" class="font-label-sm text-[11px] text-primary font-bold mb-1">Pesan Ajakan</label>
          <input id="inp-prof-invite" type="text" maxlength="120" value="${esc(creatorState.profileInvite)}" class="w-full bg-surface-container-low px-3 py-2 rounded-xl font-body-sm text-body-sm text-on-surface outline-none" />
        </div>`;
    } else if (tpl === "ANNOUNCEMENT") {
      box.innerHTML = `
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div class="flex flex-col">
            <label for="inp-ann-badge" class="font-label-sm text-[11px] text-primary font-bold mb-1">Label Atas</label>
            <input id="inp-ann-badge" type="text" maxlength="32" value="${esc(creatorState.announceBadge)}" class="w-full bg-surface-container-low px-3 py-2 rounded-xl font-body-sm text-body-sm text-on-surface outline-none" />
          </div>
          <div class="flex flex-col">
            <label for="inp-ann-foot" class="font-label-sm text-[11px] text-primary font-bold mb-1">Catatan Kaki</label>
            <input id="inp-ann-foot" type="text" maxlength="90" value="${esc(creatorState.announceFooter)}" class="w-full bg-surface-container-low px-3 py-2 rounded-xl font-body-sm text-body-sm text-on-surface outline-none" />
          </div>
        </div>
        <div class="flex flex-col">
          <label for="inp-ann-title" class="font-label-sm text-[11px] text-primary font-bold mb-1">Judul Pengumuman</label>
          <input id="inp-ann-title" type="text" maxlength="90" value="${esc(creatorState.announceTitle)}" class="w-full bg-surface-container-low px-3 py-2 rounded-xl font-body-sm text-body-sm text-on-surface outline-none" />
        </div>
        <div class="flex flex-col">
          <label for="inp-ann-body" class="font-label-sm text-[11px] text-primary font-bold mb-1">Isi Pengumuman</label>
          <textarea id="inp-ann-body" rows="3" maxlength="360" class="w-full bg-surface-container-low px-3 py-2 rounded-xl font-body-sm text-body-sm text-on-surface outline-none resize-none">${esc(creatorState.announceBody)}</textarea>
        </div>`;
    } else if (tpl === "PHOTO_STORY") {
      const sizeInfo = creatorState.stagedPhoto
        ? `Foto siap (${Math.round(creatorState.stagedPhoto.byteLength / 1024)} KB, EXIF dihapus)`
        : "Belum ada foto dipilih (maks 4 MB setelah kompresi)";
      box.innerHTML = `
        <div class="flex flex-col gap-1.5">
          <button id="btn-pick-story-photo" type="button" class="py-2.5 px-3 rounded-xl bg-secondary-container/80 hover:bg-secondary-container text-primary font-label-sm text-label-sm font-bold inline-flex items-center justify-center gap-1.5">
            <span class="material-symbols-outlined text-[18px]">add_a_photo</span>
            <span>Pilih Foto Latar Story</span>
          </button>
          <span class="font-body-sm text-[11px] text-on-surface-variant">${esc(sizeInfo)}</span>
        </div>
        <div class="flex flex-col">
          <label for="inp-photo-head" class="font-label-sm text-[11px] text-primary font-bold mb-1">Judul Overlay (Opsional)</label>
          <input id="inp-photo-head" type="text" maxlength="70" value="${esc(creatorState.photoHeadline)}" placeholder="Momen hari ini..." class="w-full bg-surface-container-low px-3 py-2 rounded-xl font-body-sm text-body-sm text-on-surface outline-none" />
        </div>
        <div class="flex flex-col">
          <label for="inp-photo-cap" class="font-label-sm text-[11px] text-primary font-bold mb-1">Keterangan Foto (Opsional)</label>
          <textarea id="inp-photo-cap" rows="2" maxlength="220" class="w-full bg-surface-container-low px-3 py-2 rounded-xl font-body-sm text-body-sm text-on-surface outline-none resize-none">${esc(creatorState.photoCaption)}</textarea>
        </div>`;
    }

    scheduleCreatorCanvasPreview();
  }

  function syncVisibilityDropdownWithPrivacy() {
    const isPriv = Boolean(myBundle?.profile?.isPrivate);
    const visSelect = document.getElementById("story-visibility-select");
    const pubOpt = document.getElementById("opt-story-vis-public");
    const hint = document.getElementById("story-visibility-hint");
    if (!visSelect || !pubOpt) return;

    if (isPriv) {
      pubOpt.disabled = true;
      pubOpt.textContent = "Publik (Nonaktif — Akun Anda Berstatus Privat)";
      if (visSelect.value === "PUBLIC") visSelect.value = "FOLLOWERS";
      if (hint) {
        hint.textContent =
          "Karena profilmu berstatus Privat, opsi Publik dikunci otomatis demi menjaga privasi kartu rekapmu.";
      }
    } else {
      pubOpt.disabled = false;
      pubOpt.textContent = "Publik (Semua Pengguna DuitKu — 24 Jam)";
      if (hint) {
        hint.textContent =
          "Data transaksi asli tidak pernah dibagikan otomatis; hanya kartu pratinjau yang dipublikasikan selama 24 jam.";
      }
    }
  }

  function openStoryCreatorModal(initialTemplate = null) {
    if (initialTemplate && DuitKuStoryEngine?.TEMPLATE_LABELS?.[initialTemplate]) {
      creatorState.templateType = initialTemplate;
    }
    syncVisibilityDropdownWithPrivacy();
    renderCreatorDynamicFields();
    const modal = document.getElementById("modal-story-creator");
    if (modal) {
      modal.classList.remove("hidden");
      modal.classList.add("flex");
    }
  }

  function closeStoryCreatorModal() {
    const modal = document.getElementById("modal-story-creator");
    if (modal) {
      modal.classList.add("hidden");
      modal.classList.remove("flex");
    }
  }

  async function uploadStoryPhotoBytes(uploadUrl, bytes, mimeType) {
    if (
      window.__DUITKU_TEST_STORY_MEDIA_UPLOAD__ &&
      typeof window.__DUITKU_TEST_STORY_MEDIA_UPLOAD__ === "function"
    ) {
      return window.__DUITKU_TEST_STORY_MEDIA_UPLOAD__(uploadUrl, bytes, mimeType);
    }
    const headers = { "Content-Type": mimeType || "image/jpeg" };
    if (/\.supabase\.co\/storage\/v1\//i.test(uploadUrl)) {
      headers["x-upsert"] = "false";
    }
    const res = await fetch(uploadUrl, {
      method: "PUT",
      headers,
      body: new Blob([bytes], { type: mimeType || "image/jpeg" })
    });
    if (!res.ok) {
      throw new Error(`Gagal mengunggah foto Story ke penyimpanan (HTTP ${res.status}).`);
    }
  }

  async function handlePostStorySubmit() {
    const btn = document.getElementById("btn-submit-post-story");
    const visSelect = document.getElementById("story-visibility-select");
    const spec = buildCurrentCreatorStorySpec();

    if (spec.templateType === "PHOTO_STORY" && !creatorState.stagedPhoto) {
      DuitKu.showToast("Pilih foto terlebih dahulu untuk Story Foto.", "warning");
      return;
    }

    DuitKu.form.setButtonLoading(btn, true, "Memposting...");
    try {
      let mediaUuid = undefined;
      if (spec.templateType === "PHOTO_STORY" && creatorState.stagedPhoto) {
        const intentRes = await DuitKu.api.stories.createMediaUploadIntent({
          mimeType: creatorState.stagedPhoto.mimeType,
          byteSize: creatorState.stagedPhoto.byteLength
        });
        const intent = intentRes.intent;
        await uploadStoryPhotoBytes(
          intent.uploadUrl,
          creatorState.stagedPhoto.bytes,
          creatorState.stagedPhoto.mimeType
        );
        mediaUuid = intent.mediaUuid;
      }

      const res = await DuitKu.api.stories.create({
        templateType: spec.templateType,
        themeKey: spec.themeKey,
        visibility: visSelect?.value || "FOLLOWERS",
        payload: spec.payload,
        mediaUuid
      });

      if (creatorState.stagedPhoto?.previewUrl) {
        DuitKuStoryEngine?.evictCachedImage?.(creatorState.stagedPhoto.previewUrl);
        URL.revokeObjectURL(creatorState.stagedPhoto.previewUrl);
        creatorState.stagedPhoto = null;
      }

      closeStoryCreatorModal();
      DuitKu.showToast(res.message || "Story berhasil diposting!", "success");
      await loadStoriesFeed();
    } catch (err) {
      DuitKu.showToast(err.message || "Gagal memposting Story.", "error");
    } finally {
      DuitKu.form.setButtonLoading(btn, false);
    }
  }

  function clearStoryViewerTimer() {
    if (storyAutoTimer) {
      clearTimeout(storyAutoTimer);
      storyAutoTimer = null;
    }
  }

  function closeStoryViewerModal() {
    clearStoryViewerTimer();
    activeViewerRingIdx = -1;
    activeViewerStoryIdx = 0;
    document.getElementById("story-viewers-drawer")?.classList.add("hidden");
    const modal = document.getElementById("modal-story-viewer");
    if (modal) {
      modal.classList.add("hidden");
      modal.classList.remove("flex");
    }
  }

  function getActiveViewedStory() {
    if (activeViewerRingIdx < 0 || activeViewerRingIdx >= storyRings.length) return null;
    const ring = storyRings[activeViewerRingIdx];
    if (!ring || !ring.stories.length) return null;
    const story = ring.stories[activeViewerStoryIdx] || null;
    return story ? { ring, story } : null;
  }

  async function renderActiveStoryInViewer() {
    clearStoryViewerTimer();
    const cur = getActiveViewedStory();
    if (!cur) {
      closeStoryViewerModal();
      return;
    }

    const { ring, story } = cur;
    const esc = DuitKu.escapeHtml;
    document.getElementById("story-viewers-drawer")?.classList.add("hidden");

    const barsEl = document.getElementById("story-viewer-progress-bars");
    if (barsEl) {
      barsEl.innerHTML = ring.stories
        .map(
          (_, idx) => `
          <div class="h-1 flex-1 rounded-full overflow-hidden bg-white/25">
            <div class="h-full ${
              idx <= activeViewerStoryIdx ? "bg-white w-full" : "bg-transparent w-0"
            } transition-all"></div>
          </div>`
        )
        .join("");
    }

    const avEl = document.getElementById("story-viewer-avatar");
    if (avEl) {
      avEl.innerHTML = ring.author.avatarUrl
        ? `<img src="${esc(ring.author.avatarUrl)}" alt="${esc(ring.author.displayName)}" referrerpolicy="no-referrer" class="w-full h-full object-cover" />`
        : `<span class="material-symbols-outlined text-[18px]">person</span>`;
    }
    document.getElementById("story-viewer-author-name").textContent = ring.author.displayName;
    document.getElementById("story-viewer-verified").innerHTML = DuitKu.renderVerifiedBadge(
      ring.author.verifiedRole
    );
    const visBadge =
      story.visibility === "PRIVATE"
        ? "Hanya Saya"
        : story.visibility === "FOLLOWERS"
        ? "Pengikut"
        : "Publik";
    document.getElementById("story-viewer-meta").textContent = `@${
      ring.author.username
    } • ${formatRelativeStoryAge(story.createdAt)} • ${visBadge}`;

    const viewsBtn = document.getElementById("btn-viewer-open-views");
    const delBtn = document.getElementById("btn-viewer-delete-story");
    const repBtn = document.getElementById("btn-viewer-report-story");

    if (story.isMine) {
      viewsBtn?.classList.remove("hidden");
      viewsBtn?.classList.add("inline-flex");
      delBtn?.classList.remove("hidden");
      delBtn?.classList.add("inline-flex");
      repBtn?.classList.add("hidden");
      repBtn?.classList.remove("inline-flex");
      document.getElementById("story-viewer-views-count").textContent = String(
        story.viewCount || 0
      );
    } else {
      viewsBtn?.classList.add("hidden");
      viewsBtn?.classList.remove("inline-flex");
      delBtn?.classList.add("hidden");
      delBtn?.classList.remove("inline-flex");
      repBtn?.classList.remove("hidden");
      repBtn?.classList.add("inline-flex");
    }

    const canvas = document.getElementById("story-viewer-canvas");
    if (canvas && window.DuitKuStoryEngine) {
      await DuitKuStoryEngine.renderStoryToCanvas(canvas, story);
    }

    if (!story.isMine && !story.viewedByMe) {
      story.viewedByMe = true;
      ring.hasUnviewed = ring.stories.some((s) => !s.viewedByMe);
      renderStoryRingsBar();
      DuitKu.api.stories.markViewed(story.storyUuid).catch(() => {});
    }

    storyAutoTimer = setTimeout(() => {
      stepStoryViewer(1);
    }, 7000);
  }

  function stepStoryViewer(delta) {
    const ring = storyRings[activeViewerRingIdx];
    if (!ring) {
      closeStoryViewerModal();
      return;
    }
    const nextIdx = activeViewerStoryIdx + delta;
    if (nextIdx >= 0 && nextIdx < ring.stories.length) {
      activeViewerStoryIdx = nextIdx;
      renderActiveStoryInViewer();
      return;
    }
    if (delta > 0 && activeViewerRingIdx + 1 < storyRings.length) {
      activeViewerRingIdx += 1;
      activeViewerStoryIdx = 0;
      renderActiveStoryInViewer();
      return;
    }
    if (delta < 0 && activeViewerRingIdx > 0) {
      activeViewerRingIdx -= 1;
      activeViewerStoryIdx = Math.max(0, storyRings[activeViewerRingIdx].stories.length - 1);
      renderActiveStoryInViewer();
      return;
    }
    if (delta > 0) {
      closeStoryViewerModal();
    }
  }

  function openStoryRingViewer(ringIdx, storyIdx = 0) {
    if (ringIdx < 0 || ringIdx >= storyRings.length) return;
    activeViewerRingIdx = ringIdx;
    activeViewerStoryIdx = storyIdx;
    const modal = document.getElementById("modal-story-viewer");
    if (modal) {
      modal.classList.remove("hidden");
      modal.classList.add("flex");
    }
    renderActiveStoryInViewer();
  }

  function getSocialCacheKey(suffix) {
    const uid = DuitKu.loadState()?.user?.id || "anon";
    return `duitku_soc_${suffix}_v1_${uid}`;
  }

  function hydrateInstantSocialSnapshot() {
    const st = DuitKu.loadState();
    try {
      const cachedBundle = JSON.parse(localStorage.getItem(getSocialCacheKey("bundle")) || "null");
      if (cachedBundle && cachedBundle.profile) {
        myBundle = cachedBundle;
      }
    } catch (_) {}

    if (!myBundle && st?.user) {
      const soc = st.socialSummary || {};
      myBundle = {
        profile: {
          publicUuid: soc.publicUuid || "",
          username: soc.username || "pengguna",
          displayName: st.user.name || "Pengguna",
          avatarUrl: st.user.avatarUrl || "",
          bio: "",
          isPrivate: soc.isPrivate !== false,
          isDiscoverable: true,
          systemRole: soc.systemRole || "USER",
          verifiedRole: soc.verifiedRole || null
        },
        counts: {
          followers: 0,
          following: 0,
          pendingIncoming: Number(soc.pendingFollowRequests) || 0,
          pendingOutgoing: 0,
          blockedUsers: 0
        },
        privacy: {}
      };
    }

    try {
      const cachedRings = JSON.parse(localStorage.getItem(getSocialCacheKey("rings")) || "null");
      if (Array.isArray(cachedRings)) {
        storyRings = cachedRings;
      }
    } catch (_) {}

    if (myBundle) renderHeroSummary();
    renderStoryRingsBar();
  }

  async function refreshAllSocialViews() {
    try {
      const [freshBundle, feedRes] = await Promise.all([
        DuitKu.api.social.getMe(),
        DuitKu.api.stories.getFeed().catch(() => ({ rings: [] }))
      ]);
      myBundle = freshBundle;
      storyRings = Array.isArray(feedRes?.rings) ? feedRes.rings : [];

      try {
        localStorage.setItem(getSocialCacheKey("bundle"), JSON.stringify(myBundle));
        localStorage.setItem(getSocialCacheKey("rings"), JSON.stringify(storyRings));
      } catch (_) {}

      renderHeroSummary();
      renderStoryRingsBar();

      // If Story Creator modal is currently open, refresh preview & visibility options with fresh profile/avatar
      const creatorModal = document.getElementById("modal-story-creator");
      if (creatorModal && !creatorModal.classList.contains("hidden")) {
        syncVisibilityDropdownWithPrivacy();
        scheduleCreatorCanvasPreview();
      }

      const q = document.getElementById("social-search-input")?.value || "";
      if (activeTab === "search" && q.trim()) {
        await executeSearch(q);
      } else if (activeTab === "requests") {
        await loadFollowRequests();
      } else if (activeTab === "connections") {
        await loadConnections(activeConnSubtab);
      } else if (activeTab === "settings") {
        await loadBlockedUsers();
      }
      if (inspectedUuid) {
        const modal = document.getElementById("modal-social-profile");
        if (modal && !modal.classList.contains("hidden")) {
          await openProfileModal(inspectedUuid);
        }
      }
    } catch (err) {
      DuitKu.showToast(err.message || "Gagal memuat data sosial.", "error");
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    DuitKu.renderAppShell({ activePage: "sosial", pageTitle: "Sosial & Teman" });

    const profileForm = document.getElementById("social-profile-form");
    const privacyForm = document.getElementById("social-privacy-form");
    DuitKu.form.bindAutoClear(profileForm);
    DuitKu.form.bindAutoClear(privacyForm);

    document.getElementById("input-social-bio")?.addEventListener("input", updateBioCounter);
    document.getElementById("input-social-username")?.addEventListener("input", (e) => {
      e.target.value = e.target.value.replace(/^@+/, "").toLowerCase();
    });

    document.getElementById("btn-copy-my-username")?.addEventListener("click", async () => {
      if (!myBundle) return;
      const handle = `@${myBundle.profile.username}`;
      try {
        await navigator.clipboard.writeText(handle);
        DuitKu.showToast(`Username ${handle} disalin!`, "success");
      } catch (_) {
        DuitKu.showToast(`Username kamu: ${handle}`, "info");
      }
    });

    document.querySelectorAll(".social-tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.getAttribute("data-social-tab")));
    });

    document.querySelectorAll("[data-jump-tab]").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.getAttribute("data-jump-tab")));
    });

    document.querySelectorAll("[data-jump-connections]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeConnSubtab = btn.getAttribute("data-jump-connections");
        switchTab("connections");
      });
    });

    document.querySelectorAll(".conn-subtab-btn").forEach((btn) => {
      btn.addEventListener("click", () => loadConnections(btn.getAttribute("data-conn-subtab")));
    });

    const searchInput = document.getElementById("social-search-input");
    searchInput?.addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => executeSearch(searchInput.value), 280);
    });
    document.getElementById("btn-clear-social-search")?.addEventListener("click", () => {
      if (searchInput) {
        searchInput.value = "";
        executeSearch("");
        searchInput.focus();
      }
    });

    profileForm?.addEventListener("submit", async (e) => {
      e.preventDefault();
      DuitKu.form.clearAllErrors(profileForm);
      const btn = document.getElementById("btn-save-social-profile");
      DuitKu.form.setButtonLoading(btn, true, "Menyimpan...");
      try {
        const res = await DuitKu.api.social.updateMe({
          username: document.getElementById("input-social-username").value.trim(),
          displayName: document.getElementById("input-social-displayname").value.trim(),
          bio: document.getElementById("input-social-bio").value.trim(),
          isPrivate: document.getElementById("toggle-is-private").checked,
          isDiscoverable: document.getElementById("toggle-is-discoverable").checked
        });
        myBundle = { profile: res.profile, counts: res.counts, privacy: res.privacy };
        renderHeroSummary();
        DuitKu.showToast(res.message || "Profil sosial diperbarui!", "success");
      } catch (err) {
        DuitKu.form.applyApiErrors(
          {
            username: "input-social-username",
            displayName: "input-social-displayname",
            bio: "input-social-bio"
          },
          err.fields
        );
        DuitKu.showToast(err.message || "Gagal menyimpan profil sosial.", "error");
      } finally {
        DuitKu.form.setButtonLoading(btn, false);
      }
    });

    privacyForm?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = document.getElementById("btn-save-social-privacy");
      DuitKu.form.setButtonLoading(btn, true, "Menyimpan...");
      try {
        const res = await DuitKu.api.social.updatePrivacy({
          strangerChatPolicy: document.getElementById("select-stranger-policy").value,
          allowStrangerChat: document.getElementById("toggle-allow-stranger-chat").checked,
          allowStrangerMedia: document.getElementById("toggle-allow-stranger-media").checked,
          allowGroupInvites: document.getElementById("toggle-allow-group-invites").checked,
          showReadReceipts: document.getElementById("toggle-show-read-receipts").checked,
          showOnlineStatus: document.getElementById("toggle-show-online-status").checked,
          showTypingIndicator: document.getElementById("toggle-show-typing").checked
        });
        if (myBundle) myBundle.privacy = res.privacy;
        DuitKu.showToast(res.message || "Pengaturan privasi disimpan!", "success");
      } catch (err) {
        DuitKu.showToast(err.message || "Gagal menyimpan pengaturan privasi.", "error");
      } finally {
        DuitKu.form.setButtonLoading(btn, false);
      }
    });

    // Delegated action handlers for search cards, requests, connections, blocks, & modal
    document.addEventListener("click", async (e) => {
      const closeBtn = e.target.closest("[data-close-social-modal]");
      if (closeBtn) {
        closeProfileModal();
        return;
      }

      const openProf = e.target.closest("[data-open-profile]");
      if (openProf) {
        openProfileModal(openProf.getAttribute("data-open-profile"));
        return;
      }

      const followBtn = e.target.closest("[data-action-follow]");
      if (followBtn) {
        const uuid = followBtn.getAttribute("data-action-follow");
        followBtn.disabled = true;
        try {
          const res = await DuitKu.api.social.sendFollowRequest(uuid);
          DuitKu.showToast(res.message || "Permintaan mengikuti terkirim!", "success");
          await refreshAllSocialViews();
        } catch (err) {
          DuitKu.showToast(err.message || "Gagal mengirim permintaan.", "error");
        } finally {
          followBtn.disabled = false;
        }
        return;
      }

      const cancelBtn = e.target.closest("[data-action-cancel-req]");
      if (cancelBtn) {
        const uuid = cancelBtn.getAttribute("data-action-cancel-req");
        cancelBtn.disabled = true;
        try {
          const res = await DuitKu.api.social.cancelRequest(uuid);
          DuitKu.showToast(res.message || "Permintaan dibatalkan.", "info");
          await refreshAllSocialViews();
        } catch (err) {
          DuitKu.showToast(err.message || "Gagal membatalkan permintaan.", "error");
        } finally {
          cancelBtn.disabled = false;
        }
        return;
      }

      const acceptBtn = e.target.closest("[data-accept-req]");
      if (acceptBtn) {
        const uuid = acceptBtn.getAttribute("data-accept-req");
        acceptBtn.disabled = true;
        try {
          const res = await DuitKu.api.social.acceptRequest(uuid);
          DuitKu.showToast(res.message || "Permintaan diterima!", "success");
          await refreshAllSocialViews();
        } catch (err) {
          DuitKu.showToast(err.message || "Gagal menerima permintaan.", "error");
        } finally {
          acceptBtn.disabled = false;
        }
        return;
      }

      const rejectBtn = e.target.closest("[data-reject-req]");
      if (rejectBtn) {
        const uuid = rejectBtn.getAttribute("data-reject-req");
        rejectBtn.disabled = true;
        try {
          const res = await DuitKu.api.social.rejectRequest(uuid);
          DuitKu.showToast(res.message || "Permintaan ditolak.", "info");
          await refreshAllSocialViews();
        } catch (err) {
          DuitKu.showToast(err.message || "Gagal menolak permintaan.", "error");
        } finally {
          rejectBtn.disabled = false;
        }
        return;
      }

      const unfollowBtn = e.target.closest("[data-action-unfollow]");
      if (unfollowBtn) {
        const uuid = unfollowBtn.getAttribute("data-action-unfollow");
        unfollowBtn.disabled = true;
        try {
          const res = await DuitKu.api.social.unfollow(uuid);
          DuitKu.showToast(res.message || "Berhenti mengikuti.", "info");
          await refreshAllSocialViews();
        } catch (err) {
          DuitKu.showToast(err.message || "Gagal berhenti mengikuti.", "error");
        } finally {
          unfollowBtn.disabled = false;
        }
        return;
      }

      const rmFollowerBtn = e.target.closest("[data-remove-follower]");
      if (rmFollowerBtn) {
        const uuid = rmFollowerBtn.getAttribute("data-remove-follower");
        rmFollowerBtn.disabled = true;
        try {
          const res = await DuitKu.api.social.removeFollower(uuid);
          DuitKu.showToast(res.message || "Pengikut dihapus.", "info");
          await refreshAllSocialViews();
        } catch (err) {
          DuitKu.showToast(err.message || "Gagal menghapus pengikut.", "error");
        } finally {
          rmFollowerBtn.disabled = false;
        }
        return;
      }

      const reportBtn = e.target.closest("[data-report-user]");
      if (reportBtn) {
        const uuid = reportBtn.getAttribute("data-report-user");
        const handle = reportBtn.getAttribute("data-report-handle") || "pengguna";
        const isStaff = reportBtn.getAttribute("data-report-staff") === "1";
        openSocialReportModal({ targetUuid: uuid, handle, isStaff });
        return;
      }

      const blockBtn = e.target.closest("[data-block-user]");
      if (blockBtn) {
        const uuid = blockBtn.getAttribute("data-block-user");
        const handle = blockBtn.getAttribute("data-block-handle") || "pengguna ini";
        if (!confirm(`Blokir @${handle}? Hubungan pengikut akan diputus dan ia tidak dapat menghubungimu lagi.`)) {
          return;
        }
        blockBtn.disabled = true;
        try {
          const res = await DuitKu.api.social.block(uuid);
          closeProfileModal();
          DuitKu.showToast(res.message || "Pengguna diblokir.", "warning");
          await refreshAllSocialViews();
        } catch (err) {
          DuitKu.showToast(err.message || "Gagal memblokir pengguna.", "error");
        } finally {
          blockBtn.disabled = false;
        }
        return;
      }

      const unblockBtn = e.target.closest("[data-unblock-user]");
      if (unblockBtn) {
        const uuid = unblockBtn.getAttribute("data-unblock-user");
        unblockBtn.disabled = true;
        try {
          const res = await DuitKu.api.social.unblock(uuid);
          DuitKu.showToast(res.message || "Blokir dibuka.", "success");
          await refreshAllSocialViews();
        } catch (err) {
          DuitKu.showToast(err.message || "Gagal membuka blokir.", "error");
        } finally {
          unblockBtn.disabled = false;
        }
      }
    });

    const profModal = document.getElementById("modal-social-profile");
    profModal?.addEventListener("click", (e) => {
      if (e.target === profModal) closeProfileModal();
    });

    const reportModal = document.getElementById("modal-social-report");
    function closeSocialReportModal() {
      if (reportModal) {
        reportModal.classList.add("hidden");
        reportModal.classList.remove("flex");
      }
    }

    window.openSocialReportModal = function openSocialReportModal({
      targetUuid,
      handle,
      isStaff,
      targetType = null,
      targetRefUuid = ""
    }) {
      if (!reportModal) return;
      document.getElementById("social-report-target-uuid").value = targetUuid;
      const effectiveType =
        targetType || (isStaff ? "ADMIN_MISCONDUCT" : "PROFILE");
      document.getElementById("social-report-target-type").value = effectiveType;
      const refInput = document.getElementById("social-report-target-ref-uuid");
      if (refInput) refInput.value = targetRefUuid || "";

      document.getElementById("social-report-modal-title").textContent =
        effectiveType === "STORY"
          ? `Laporkan Story @${handle}`
          : isStaff
          ? `Laporkan Staf @${handle}`
          : `Laporkan @${handle}`;
      document.getElementById("social-report-modal-desc").textContent =
        effectiveType === "STORY"
          ? "Snapshot Story ini akan dibekukan secara aman untuk ditinjau moderator meskipun Story habis masa 24 jamnya."
          : isStaff
          ? "Laporan penyalahgunaan wewenang staf diisolasi secara ketat — staf yang dilaporkan tidak dapat melihat atau mengubah laporan ini."
          : "Laporan profil disimpan secara rahasia untuk ditinjau tim moderasi.";
      const catSel = document.getElementById("social-report-category");
      if (catSel) {
        catSel.innerHTML = isStaff
          ? `<option value="UNWANTED_ADMIN_CONTACT">Kontak Staf Tidak Diinginkan</option>
             <option value="ABUSE_OF_PRIVILEGES">Penyalahgunaan Wewenang</option>
             <option value="HARASSMENT">Pelecehan / Intimidasi</option>
             <option value="PRIVACY_VIOLATION">Pelanggaran Privasi</option>
             <option value="IMPERSONATION">Peniruan Identitas</option>
             <option value="OTHER_MISCONDUCT">Pelanggaran Staf Lainnya</option>`
          : `<option value="IMPERSONATION">Peniruan Identitas</option>
             <option value="HARASSMENT">Pelecehan / Perundungan</option>
             <option value="SPAM">Spam / Promosi Mengganggu</option>
             <option value="SCAM_FRAUD">Penipuan</option>
             <option value="INAPPROPRIATE_CONTENT">Bio / Foto Tidak Pantas</option>
             <option value="PRIVACY_VIOLATION">Pelanggaran Privasi</option>
             <option value="OTHER">Lainnya</option>`;
      }
      document.getElementById("social-report-description").value = "";
      document.getElementById("social-report-also-block").checked = true;
      reportModal.classList.remove("hidden");
      reportModal.classList.add("flex");
    };

    document.querySelectorAll("[data-close-report-modal]").forEach((btn) => {
      btn.addEventListener("click", closeSocialReportModal);
    });
    reportModal?.addEventListener("click", (e) => {
      if (e.target === reportModal) closeSocialReportModal();
    });

    document.getElementById("social-report-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const targetUuid = document.getElementById("social-report-target-uuid").value;
      const targetType = document.getElementById("social-report-target-type").value;
      const targetRefUuid =
        document.getElementById("social-report-target-ref-uuid")?.value || undefined;
      const category = document.getElementById("social-report-category").value;
      const description = document.getElementById("social-report-description").value.trim();
      const blockTarget = document.getElementById("social-report-also-block").checked;
      const submitBtn = document.getElementById("btn-submit-social-report");

      if (description.length < 5) {
        DuitKu.showToast("Jelaskan kronologi singkat minimal 5 karakter.", "warning");
        return;
      }

      DuitKu.form.setButtonLoading(submitBtn, true, "Mengirim...");
      try {
        const res = await DuitKu.api.reports.submit({
          targetUuid,
          targetType,
          targetRefUuid: targetRefUuid || undefined,
          category,
          description,
          blockTarget
        });
        closeSocialReportModal();
        closeProfileModal();
        closeStoryViewerModal();
        DuitKu.showToast(res.message || "Laporan berhasil dikirim.", "success");
        await refreshAllSocialViews();
      } catch (err) {
        DuitKu.showToast(err.message || "Gagal mengirim laporan.", "error");
      } finally {
        DuitKu.form.setButtonLoading(submitBtn, false);
      }
    });

    // Phases 5 & 6: Story Ring Bar, Creator Studio, WhatsApp Share, & Viewer Bindings
    document.getElementById("btn-quick-recap-card")?.addEventListener("click", () => {
      openStoryCreatorModal("EXPENSE_RECAP");
    });
    document.getElementById("btn-open-story-creator")?.addEventListener("click", () => {
      openStoryCreatorModal(null);
    });

    document.getElementById("story-rings-list")?.addEventListener("click", (e) => {
      if (e.target.closest("[data-open-creator-default]")) {
        openStoryCreatorModal("EXPENSE_RECAP");
        return;
      }
      const ringBtn = e.target.closest("[data-open-story-ring]");
      if (ringBtn) {
        const idx = parseInt(ringBtn.getAttribute("data-open-story-ring"), 10);
        if (Number.isInteger(idx)) openStoryRingViewer(idx, 0);
      }
    });

    document.querySelectorAll("[data-close-story-creator]").forEach((b) => {
      b.addEventListener("click", closeStoryCreatorModal);
    });
    document.getElementById("modal-story-creator")?.addEventListener("click", (e) => {
      if (e.target && e.target.id === "modal-story-creator") closeStoryCreatorModal();
    });

    document.getElementById("story-template-chips")?.addEventListener("click", (e) => {
      const chip = e.target.closest("[data-story-tpl]");
      if (!chip) return;
      creatorState.templateType = chip.getAttribute("data-story-tpl") || "EXPENSE_RECAP";
      renderCreatorDynamicFields();
    });

    document.getElementById("story-theme-swatches")?.addEventListener("click", (e) => {
      const sw = e.target.closest("[data-story-theme]");
      if (!sw) return;
      creatorState.themeKey = sw.getAttribute("data-story-theme") || "emerald_mint";
      syncCreatorThemeSwatches();
      scheduleCreatorCanvasPreview();
    });

    document.getElementById("toggle-story-show-header")?.addEventListener("change", (e) => {
      creatorState.showProfileHeader = Boolean(e.target.checked);
      saveStoryChromePrefs(creatorState.showProfileHeader, creatorState.showWatermark);
      scheduleCreatorCanvasPreview();
    });

    document.getElementById("toggle-story-show-watermark")?.addEventListener("change", (e) => {
      creatorState.showWatermark = Boolean(e.target.checked);
      saveStoryChromePrefs(creatorState.showProfileHeader, creatorState.showWatermark);
      scheduleCreatorCanvasPreview();
    });

    document.getElementById("story-dynamic-fields")?.addEventListener("click", (e) => {
      const perBtn = e.target.closest("[data-recap-period]");
      if (perBtn) {
        creatorState.recapPeriod = perBtn.getAttribute("data-recap-period") || "TODAY";
        syncRecapPeriodButtons();
        scheduleCreatorCanvasPreview();
        return;
      }
      if (e.target.closest("#btn-pick-story-photo")) {
        document.getElementById("story-photo-file-input")?.click();
      }
    });

    document.getElementById("story-dynamic-fields")?.addEventListener("input", (e) => {
      const t = e.target;
      if (!t || !t.id) return;
      const val = t.value;
      if (t.id === "inp-recap-mode") creatorState.recapDisplayMode = val;
      else if (t.id === "inp-recap-caption") creatorState.recapCaption = val;
      else if (t.id === "inp-quote-text") creatorState.quoteText = val;
      else if (t.id === "inp-quote-author") creatorState.quoteAuthor = val;
      else if (t.id === "inp-quote-caption") creatorState.quoteCaption = val;
      else if (t.id === "inp-status-head") creatorState.statusHeadline = val;
      else if (t.id === "inp-status-body") creatorState.statusBody = val;
      else if (t.id === "inp-act-title") creatorState.activityTitle = val;
      else if (t.id === "inp-act-note") creatorState.activityNote = val;
      else if (t.id === "inp-act-loc") creatorState.activityLocation = val;
      else if (t.id === "inp-mus-track") creatorState.musicTrack = val;
      else if (t.id === "inp-mus-artist") creatorState.musicArtist = val;
      else if (t.id === "inp-mus-lyric") creatorState.musicLyric = val;
      else if (t.id === "inp-prof-invite") creatorState.profileInvite = val;
      else if (t.id === "inp-ann-badge") creatorState.announceBadge = val;
      else if (t.id === "inp-ann-foot") creatorState.announceFooter = val;
      else if (t.id === "inp-ann-title") creatorState.announceTitle = val;
      else if (t.id === "inp-ann-body") creatorState.announceBody = val;
      else if (t.id === "inp-photo-head") creatorState.photoHeadline = val;
      else if (t.id === "inp-photo-cap") creatorState.photoCaption = val;
      scheduleCreatorCanvasPreview();
    });

    document.getElementById("story-photo-file-input")?.addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0] ? e.target.files[0] : null;
      if (!file || !window.DuitKuStoryEngine) return;
      try {
        if (creatorState.stagedPhoto?.previewUrl) {
          DuitKuStoryEngine.evictCachedImage?.(creatorState.stagedPhoto.previewUrl);
          URL.revokeObjectURL(creatorState.stagedPhoto.previewUrl);
        }
        creatorState.stagedPhoto = await DuitKuStoryEngine.compressStoryPhotoFile(file);
        renderCreatorDynamicFields();
      } catch (err) {
        DuitKu.showToast(err.message || "Gagal mengompresi foto Story.", "error");
      }
    });

    document.getElementById("btn-creator-share-wa")?.addEventListener("click", async () => {
      try {
        const spec = buildCurrentCreatorStorySpec();
        const res = await DuitKuStoryEngine.exportAndShareStoryCard({
          storySpec: spec,
          mode: "whatsapp"
        });
        if (res.method === "desktop_whatsapp") {
          DuitKu.showToast(
            res.copiedToClipboard
              ? "Kartu HD disalin ke Clipboard & diunduh! Tekan Ctrl+V langsung di WhatsApp Web."
              : "Kartu HD diunduh & WhatsApp dibuka!",
            "success",
            4500
          );
        }
      } catch (err) {
        if (err && err.name === "AbortError") return;
        DuitKu.showToast(err.message || "Gagal membagikan kartu ke WhatsApp.", "error");
      }
    });

    document.getElementById("btn-creator-download-png")?.addEventListener("click", async () => {
      try {
        const spec = buildCurrentCreatorStorySpec();
        const res = await DuitKuStoryEngine.exportAndShareStoryCard({
          storySpec: spec,
          mode: "download"
        });
        DuitKu.showToast(
          res?.method === "cordova_downloads"
            ? `Kartu HD tersimpan di HP: ${res.displayPath}`
            : "Kartu HD (1080×1920) berhasil disimpan!",
          "success",
          4500
        );
      } catch (err) {
        DuitKu.showToast(err.message || "Gagal menyimpan gambar kartu.", "error");
      }
    });

    document
      .getElementById("btn-submit-post-story")
      ?.addEventListener("click", handlePostStorySubmit);

    // Fullscreen Story Viewer Controls
    document.querySelectorAll("[data-close-story-viewer]").forEach((b) => {
      b.addEventListener("click", closeStoryViewerModal);
    });
    document.getElementById("btn-story-prev")?.addEventListener("click", () => stepStoryViewer(-1));
    document.getElementById("btn-story-next")?.addEventListener("click", () => stepStoryViewer(1));

    document.getElementById("btn-viewer-share-wa")?.addEventListener("click", async () => {
      const cur = getActiveViewedStory();
      if (!cur) return;
      clearStoryViewerTimer();
      try {
        const res = await DuitKuStoryEngine.exportAndShareStoryCard({
          storySpec: cur.story,
          mode: "whatsapp"
        });
        if (res.method === "desktop_whatsapp") {
          DuitKu.showToast(
            res.copiedToClipboard
              ? "Kartu HD disalin ke Clipboard & diunduh! Tekan Ctrl+V di WhatsApp Web."
              : "Kartu HD diunduh & WhatsApp dibuka!",
            "success",
            4500
          );
        }
      } catch (err) {
        if (err && err.name === "AbortError") return;
        DuitKu.showToast(err.message || "Gagal membagikan Story.", "error");
      }
    });

    document.getElementById("btn-viewer-download-png")?.addEventListener("click", async () => {
      const cur = getActiveViewedStory();
      if (!cur) return;
      try {
        const res = await DuitKuStoryEngine.exportAndShareStoryCard({
          storySpec: cur.story,
          mode: "download"
        });
        DuitKu.showToast(
          res?.method === "cordova_downloads"
            ? `Story HD tersimpan di HP: ${res.displayPath}`
            : "Gambar Story HD berhasil disimpan!",
          "success",
          4500
        );
      } catch (err) {
        DuitKu.showToast(err.message || "Gagal menyimpan Story.", "error");
      }
    });

    document.getElementById("btn-viewer-open-views")?.addEventListener("click", async () => {
      const cur = getActiveViewedStory();
      if (!cur || !cur.story.isMine) return;
      clearStoryViewerTimer();
      const drawer = document.getElementById("story-viewers-drawer");
      const list = document.getElementById("story-viewers-list");
      const title = document.getElementById("story-viewers-drawer-title");
      if (!drawer || !list) return;

      drawer.classList.remove("hidden");
      drawer.classList.add("flex");
      list.innerHTML = `<p class="font-body-sm text-on-surface-variant py-3 text-center">Memuat daftar penonton...</p>`;
      try {
        const res = await DuitKu.api.stories.getViewers(cur.story.storyUuid);
        const esc = DuitKu.escapeHtml;
        if (title) title.textContent = `Dilihat oleh ${res.viewCount} Pengguna`;
        document.getElementById("story-viewer-views-count").textContent = String(res.viewCount);
        cur.story.viewCount = res.viewCount;

        list.innerHTML = res.viewers.length
          ? res.viewers
              .map(
                (v) => `
              <div class="flex items-center justify-between gap-2 py-1.5 border-b border-outline-variant/15 last:border-b-0">
                <div class="flex items-center gap-2 min-w-0">
                  ${renderAvatarHtml(v.avatarUrl, v.displayName, "w-8 h-8", "text-[16px]")}
                  <div class="min-w-0">
                    <div class="flex items-center gap-1">
                      <span class="font-label-sm text-label-sm text-primary font-bold truncate">${esc(v.displayName)}</span>
                      ${DuitKu.renderVerifiedBadge(v.verifiedRole)}
                    </div>
                    <span class="font-body-sm text-[11px] text-on-surface-variant block truncate">@${esc(v.username)}</span>
                  </div>
                </div>
                <span class="font-label-sm text-[10px] text-outline shrink-0">${esc(
                  formatRelativeStoryAge(v.viewedAt)
                )}</span>
              </div>`
              )
              .join("")
          : `<p class="font-body-sm text-on-surface-variant py-3 text-center">Belum ada penonton lain pada Story ini.</p>`;
      } catch (err) {
        list.innerHTML = `<p class="font-body-sm text-error py-3 text-center">${DuitKu.escapeHtml(
          err.message || "Gagal memuat penonton."
        )}</p>`;
      }
    });

    document.getElementById("btn-close-viewers-drawer")?.addEventListener("click", () => {
      document.getElementById("story-viewers-drawer")?.classList.add("hidden");
    });

    document.getElementById("btn-viewer-delete-story")?.addEventListener("click", async () => {
      const cur = getActiveViewedStory();
      if (!cur || !cur.story.isMine) return;
      clearStoryViewerTimer();
      if (!window.confirm("Hapus Story ini secara permanen sebelum masa 24 jamnya habis?")) {
        return;
      }
      try {
        await DuitKu.api.stories.remove(cur.story.storyUuid);
        closeStoryViewerModal();
        DuitKu.showToast("Story berhasil dihapus.", "info");
        await loadStoriesFeed();
      } catch (err) {
        DuitKu.showToast(err.message || "Gagal menghapus Story.", "error");
      }
    });

    document.getElementById("btn-viewer-report-story")?.addEventListener("click", () => {
      const cur = getActiveViewedStory();
      if (!cur || cur.story.isMine) return;
      clearStoryViewerTimer();
      window.openSocialReportModal({
        targetUuid: cur.ring.author.publicUuid,
        handle: cur.ring.author.username,
        isStaff: Boolean(cur.ring.author.verifiedRole),
        targetType: "STORY",
        targetRefUuid: cur.story.storyUuid
      });
    });

    hydrateInstantSocialSnapshot();

    // Badge counts live in the synced app state, which can land AFTER the first render.
    window.addEventListener("duitku:state-updated", renderChatBadge);

    const params = new URLSearchParams(location.search);
    const createTpl = params.get("createStory");
    if (createTpl) {
      history.replaceState({}, "", "sosial.html");
      openStoryCreatorModal(createTpl.toUpperCase());
    }

    refreshAllSocialViews();
  });
})();
