(function () {
  let myBundle = null;
  let activeTab = "search";
  let activeConnSubtab = "followers";
  let searchTimer = null;
  let inspectedUuid = null;

  function renderAvatarHtml(avatarUrl, displayName, sizeCls = "w-11 h-11", iconSize = "text-[22px]") {
    const esc = DuitKu.escapeHtml;
    if (avatarUrl) {
      return `<div class="${sizeCls} rounded-full bg-primary-container overflow-hidden shrink-0"><img src="${esc(avatarUrl)}" alt="${esc(displayName || "Profil")}" referrerpolicy="no-referrer" class="w-full h-full object-cover" /></div>`;
    }
    return `<div class="${sizeCls} rounded-full bg-primary-container text-secondary-container flex items-center justify-center shrink-0"><span class="material-symbols-outlined ${iconSize}">person</span></div>`;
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

  async function refreshAllSocialViews() {
    try {
      myBundle = await DuitKu.api.social.getMe();
      renderHeroSummary();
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

    window.openSocialReportModal = function openSocialReportModal({ targetUuid, handle, isStaff }) {
      if (!reportModal) return;
      document.getElementById("social-report-target-uuid").value = targetUuid;
      document.getElementById("social-report-target-type").value = isStaff
        ? "ADMIN_MISCONDUCT"
        : "PROFILE";
      document.getElementById("social-report-modal-title").textContent = isStaff
        ? `Laporkan Staf @${handle}`
        : `Laporkan @${handle}`;
      document.getElementById("social-report-modal-desc").textContent = isStaff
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
          category,
          description,
          blockTarget
        });
        closeSocialReportModal();
        closeProfileModal();
        DuitKu.showToast(res.message || "Laporan berhasil dikirim.", "success");
        await refreshAllSocialViews();
      } catch (err) {
        DuitKu.showToast(err.message || "Gagal mengirim laporan.", "error");
      } finally {
        DuitKu.form.setButtonLoading(submitBtn, false);
      }
    });

    refreshAllSocialViews();
  });
})();
