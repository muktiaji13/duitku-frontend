/**
 * DuitKu Admin Panel & Testing Lab Controller
 * - Uses isolated Admin token (`duitku_admin_token_v1`) backed by `admins` table
 * - Zero access to user financial figures (income, expense, balance, budget amounts)
 * - Full self-testing lab (4 toast colors, random 12:00/21:00 reminders, TiDB schema ping, Resend email test)
 * - Send notifications to a specific user or broadcast to all users
 * - Manage fellow Admin accounts (`POST /api/admin/admins`, `DELETE /api/admin/admins/:id`)
 */
(function () {
  const ADMIN_TOKEN_KEY = "duitku_admin_token_v1";
  const ADMIN_PROFILE_KEY = "duitku_admin_profile_v1";

  const SAMPLE_USER_NOTIFS = [
    {
      title: "Pengingat Catatan Kas Hari Ini",
      message: "Halo! Ada pemasukan atau pengeluaran baru hari ini? Yuk catat sebentar supaya grafik keuanganmu tetap rapi."
    },
    {
      title: "Tips Hemat Pekan Ini",
      message: "Luangkan 1 menit untuk mengecek kuota anggaran bulananmu agar pengeluaran pekan ini tetap terkendali."
    },
    {
      title: "Pembaruan Fitur DuitKu",
      message: "Kenyamanan scroll dan mode offline otomatis telah ditingkatkan. Selamat mencatat keuangan dengan lebih nyaman!"
    },
    {
      title: "Evaluasi Kas Malam",
      message: "Sebelum beristirahat, pastikan transaksi QRIS maupun tunai hari ini sudah tercatat lengkap di buku kasmu."
    }
  ];

  let currentAdmin = null;
  let cachedUsers = [];
  let sampleIdx = 0;

  function getAdminToken() {
    try {
      return localStorage.getItem(ADMIN_TOKEN_KEY) || "";
    } catch (_) {
      return "";
    }
  }

  function clearAdminSession() {
    try {
      localStorage.removeItem(ADMIN_TOKEN_KEY);
      localStorage.removeItem(ADMIN_PROFILE_KEY);
    } catch (_) {}
  }

  function logoutAdmin() {
    clearAdminSession();
    location.replace("admin-login.html");
  }

  if (!getAdminToken()) {
    location.replace("admin-login.html");
    return;
  }

  async function adminApi(endpoint, options = {}) {
    const base = DuitKu.getApiBase();
    const token = getAdminToken();
    const headers = {
      "Content-Type": "application/json",
      ...(options.headers || {})
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    let res;
    try {
      res = await fetch(`${base}${endpoint}`, { ...options, headers });
    } catch (_) {
      throw new Error("Tidak dapat terhubung ke server API DuitKu.");
    }

    const data = await res.json().catch(() => ({}));
    if (res.status === 401 || (res.status === 403 && endpoint === "/api/admin/auth/me")) {
      clearAdminSession();
      location.replace("admin-login.html");
      throw new Error(data.error || "Sesi Admin telah berakhir.");
    }
    if (!res.ok) {
      const err = new Error(data.error || `Permintaan gagal (${res.status})`);
      err.status = res.status;
      err.fields = data.fields || null;
      throw err;
    }
    return data;
  }

  function formatDateTimeID(val) {
    if (!val) return "Belum pernah";
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return String(val);
    return d.toLocaleString("id-ID", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
  }

  function renderAdminIdentity(admin) {
    if (!admin) return;
    currentAdmin = admin;
    const esc = DuitKu.escapeHtml;
    const nameEl = document.getElementById("sidebar-admin-name");
    const userEl = document.getElementById("sidebar-admin-username");
    const bannerEl = document.getElementById("banner-admin-identity");
    const testEmailInput = document.getElementById("test-email-input");

    if (nameEl) nameEl.textContent = admin.name || "Administrator";
    if (userEl) userEl.textContent = `@${admin.username || "admin"}`;
    if (bannerEl) bannerEl.innerHTML = `${esc(admin.name)} <span class="opacity-80 font-normal">(@${esc(admin.username)})</span>`;
    if (testEmailInput && !testEmailInput.value) {
      testEmailInput.value = admin.email || "";
    }
  }

  function renderOverview(data) {
    const u = data.users || {};
    const r = data.records || {};
    const s = data.services || {};

    document.getElementById("stat-total-users").textContent = String(u.total ?? 0);
    document.getElementById("stat-users-breakdown").textContent =
      `${u.verified ?? 0} terverifikasi • ${u.google ?? 0} Google • ${u.local ?? 0} Email`;

    const totalRows = (r.transactionRowCount || 0) + (r.budgetRowCount || 0);
    document.getElementById("stat-total-records").textContent = String(totalRows);
    document.getElementById("stat-records-breakdown").textContent =
      `${r.transactionRowCount || 0} baris transaksi • ${r.budgetRowCount || 0} pos anggaran`;

    document.getElementById("stat-total-notifs").textContent = String(r.notificationsSentCount ?? 0);
    document.getElementById("stat-otp-active").textContent =
      `${r.pushSubscribedDevices ?? 0} device push aktif • ${r.activeOtpCount ?? 0} OTP aktif`;

    document.getElementById("stat-tidb-latency").textContent = `${s.tidbLatencyMs ?? 0} ms`;
    const uptimeMin = Math.max(1, Math.round((s.uptimeSeconds || 0) / 60));
    document.getElementById("stat-services-summary").textContent = `Server aktif ${uptimeMin} menit`;

    const emailFromEl = document.getElementById("label-email-from");
    if (emailFromEl && s.emailFrom) emailFromEl.textContent = s.emailFrom;

    const adminCountEl = document.getElementById("label-admin-count");
    if (adminCountEl) adminCountEl.textContent = `${r.adminAccountCount || 1} akun Admin terdaftar`;

    const resendBadge = document.getElementById("badge-resend-status");
    if (resendBadge) {
      resendBadge.textContent = s.resendConfigured ? "Siap Kirim" : "Belum Diisi";
      resendBadge.className = s.resendConfigured
        ? "px-2.5 py-1 rounded-full bg-secondary-container text-primary font-label-sm text-label-sm font-bold shrink-0"
        : "px-2.5 py-1 rounded-full bg-[#fef3c7] text-[#92400e] font-label-sm text-label-sm font-bold shrink-0";
    }

    const googleBadge = document.getElementById("badge-google-status");
    if (googleBadge) {
      googleBadge.textContent = s.googleOAuthConfigured ? "Terkonfigurasi" : "Nonaktif";
      googleBadge.className = s.googleOAuthConfigured
        ? "px-2.5 py-1 rounded-full bg-secondary-container text-primary font-label-sm text-label-sm font-bold shrink-0"
        : "px-2.5 py-1 rounded-full bg-surface-container-high text-on-surface-variant font-label-sm text-label-sm font-bold shrink-0";
    }
  }

  function populateUserSelect(users) {
    const sel = document.getElementById("notif-target-user");
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML =
      `<option value="">-- Pilih akun pengguna --</option>` +
      users
        .map(
          (u) =>
            `<option value="${u.id}">${DuitKu.escapeHtml(u.name)} (${DuitKu.escapeHtml(u.email)})</option>`
        )
        .join("");
    if (prev) sel.value = prev;
  }

  function renderUsersDirectory(filterQuery = "") {
    const esc = DuitKu.escapeHtml;
    const q = String(filterQuery || "").trim().toLowerCase();
    const list = cachedUsers.filter((u) => {
      if (!q) return true;
      return (
        String(u.name || "").toLowerCase().includes(q) ||
        String(u.email || "").toLowerCase().includes(q) ||
        String(u.username || "").toLowerCase().includes(q)
      );
    });

    const tbody = document.getElementById("admin-users-tbody");
    const mobileWrap = document.getElementById("admin-users-mobile");

    if (list.length === 0) {
      const emptyMsg = q ? "Tidak ada pengguna yang cocok dengan pencarian." : "Belum ada pengguna terdaftar.";
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="6" class="py-6 text-center text-on-surface-variant">${esc(emptyMsg)}</td></tr>`;
      }
      if (mobileWrap) {
        mobileWrap.innerHTML = `<p class="py-4 text-center text-body-sm text-on-surface-variant">${esc(emptyMsg)}</p>`;
      }
      return;
    }

    const roleSelectHtml = (u) => {
      const cur = u.systemRole || "USER";
      return `
        <select data-change-system-role="${u.id}" aria-label="Peran verifikasi sosial" class="bg-surface-container-low text-primary font-label-sm text-label-sm font-bold px-2 py-1 rounded-lg outline-none border border-outline-variant/30">
          <option value="USER" ${cur === "USER" ? "selected" : ""}>USER</option>
          <option value="MODERATOR" ${cur === "MODERATOR" ? "selected" : ""}>MODERATOR ✓</option>
          <option value="ADMIN" ${cur === "ADMIN" ? "selected" : ""}>ADMIN ✓</option>
          <option value="SUPER_ADMIN" ${cur === "SUPER_ADMIN" ? "selected" : ""}>SUPER_ADMIN ✓</option>
        </select>`;
    };

    if (tbody) {
      tbody.innerHTML = list
        .map((u) => {
          const providerBadge =
            u.authProvider === "google"
              ? '<span class="px-2.5 py-0.5 rounded-full bg-[#dbeafe] text-[#1e3a8a] font-label-sm text-label-sm font-semibold">Google</span>'
              : '<span class="px-2.5 py-0.5 rounded-full bg-surface-container text-on-surface font-label-sm text-label-sm font-semibold">Email OTP</span>';
          const verBadge = u.emailVerified
            ? '<span class="text-secondary font-semibold">Terverifikasi</span>'
            : '<span class="text-[#b45309] font-semibold">Belum Verifikasi</span>';

          return `
            <tr class="hover:bg-surface-container-low/60 transition-colors">
              <td class="py-3 px-3">
                <p class="font-semibold text-primary">${esc(u.name)} ${
            u.username ? `<span class="text-[11px] font-bold text-secondary">@${esc(u.username)}</span>` : ""
          }</p>
                <p class="text-[12px] text-on-surface-variant">${esc(u.email)}</p>
              </td>
              <td class="py-3 px-3">${providerBadge}</td>
              <td class="py-3 px-3">${verBadge}</td>
              <td class="py-3 px-3 tabular-nums text-on-surface-variant">
                ${u.txRecordCount} catatan • ${u.budgetRecordCount} anggaran
              </td>
              <td class="py-3 px-3">
                <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-surface-container text-on-surface-variant font-label-sm text-label-sm">
                  <span class="material-symbols-outlined text-[14px]">visibility_off</span>
                  Nominal Dirahasiakan
                </span>
              </td>
              <td class="py-3 px-3 text-right">
                <div class="inline-flex items-center gap-1.5 justify-end">
                  ${roleSelectHtml(u)}
                  <button type="button" data-quick-notif-user="${u.id}" class="px-3 py-1.5 rounded-lg bg-secondary-container hover:bg-secondary-fixed text-primary font-label-sm text-label-sm font-bold transition-colors">
                    Kirim Notif
                  </button>
                </div>
              </td>
            </tr>`;
        })
        .join("");
    }

    if (mobileWrap) {
      mobileWrap.innerHTML = list
        .map(
          (u) => `
          <div class="p-space-md rounded-xl bg-surface-container-low flex flex-col gap-2">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <p class="font-label-md text-label-md text-primary font-bold truncate">${esc(u.name)} ${
            u.username ? `<span class="text-secondary">@${esc(u.username)}</span>` : ""
          }</p>
                <p class="font-body-sm text-body-sm text-on-surface-variant truncate">${esc(u.email)}</p>
              </div>
              <button type="button" data-quick-notif-user="${u.id}" class="shrink-0 px-2.5 py-1 rounded-lg bg-secondary-container text-primary font-label-sm text-label-sm font-bold">
                Kirim Notif
              </button>
            </div>
            <div class="flex flex-wrap items-center justify-between gap-2 text-[12px] text-on-surface-variant pt-1 border-t border-surface-container">
              <span>${u.txRecordCount} catatan • ${u.budgetRecordCount} anggaran</span>
              ${roleSelectHtml(u)}
            </div>
          </div>`
        )
        .join("");
    }

    document.querySelectorAll("[data-change-system-role]").forEach((sel) => {
      sel.addEventListener("change", async () => {
        const uid = sel.getAttribute("data-change-system-role");
        const nextRole = sel.value;
        try {
          const res = await adminApi(`/api/admin/users/${uid}/role`, {
            method: "PUT",
            body: JSON.stringify({ systemRole: nextRole })
          });
          const target = cachedUsers.find((u) => String(u.id) === String(uid));
          if (target) target.systemRole = nextRole;
          DuitKu.showToast(res.message || "Peran verifikasi diperbarui!", "success");
        } catch (err) {
          DuitKu.showToast(err.message || "Gagal memperbarui peran verifikasi.", "error");
          await loadAllAdminData(false);
        }
      });
    });

    document.querySelectorAll("[data-quick-notif-user]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const uid = btn.getAttribute("data-quick-notif-user");
        const targetTypeEl = document.getElementById("notif-target-type");
        const userWrap = document.getElementById("notif-user-wrap");
        const userSel = document.getElementById("notif-target-user");
        if (targetTypeEl && userWrap && userSel) {
          targetTypeEl.value = "user";
          userWrap.classList.remove("hidden");
          userWrap.classList.add("flex");
          userSel.value = uid;
          document.getElementById("sec-testing")?.scrollIntoView({ behavior: "smooth" });
          document.getElementById("notif-title")?.focus();
        }
      });
    });
  }

  function renderSentNotifications(notifications) {
    const esc = DuitKu.escapeHtml;
    const countEl = document.getElementById("sent-notifs-count");
    const listEl = document.getElementById("sent-notifs-list");
    if (countEl) countEl.textContent = `${notifications.length} riwayat terakhir`;
    if (!listEl) return;

    if (!notifications.length) {
      listEl.innerHTML = `<p class="font-body-sm text-body-sm text-on-surface-variant py-3 text-center">Belum ada notifikasi yang dikirim.</p>`;
      return;
    }

    listEl.innerHTML = notifications
      .slice(0, 6)
      .map((n) => {
        const badgeCls =
          n.variant === "error"
            ? "bg-error-container text-on-error-container"
            : n.variant === "warning"
            ? "bg-[#fef3c7] text-[#92400e]"
            : n.variant === "success"
            ? "bg-secondary-container text-primary"
            : "bg-[#dbeafe] text-[#1e3a8a]";
        return `
          <div class="p-3 rounded-xl bg-surface-container-low flex flex-col gap-1">
            <div class="flex flex-wrap items-center justify-between gap-1.5">
              <div class="flex items-center gap-1.5">
                <span class="px-2 py-0.5 rounded-full font-label-sm text-[11px] font-bold uppercase ${badgeCls}">${esc(n.variant)}</span>
                <span class="font-label-md text-label-md text-primary font-bold">${esc(n.title)}</span>
              </div>
              <span class="font-label-sm text-label-sm text-on-surface-variant">${esc(formatDateTimeID(n.createdAt))}</span>
            </div>
            <p class="font-body-sm text-body-sm text-on-surface-variant">${esc(n.message)}</p>
            <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] text-outline mt-0.5">
              <span>Tujuan: <strong class="text-on-surface-variant">${esc(n.targetLabel)}</strong></span>
              <span>Dibaca: ${n.readCount} user • Oleh ${esc(n.sentByAdmin)}</span>
            </div>
          </div>`;
      })
      .join("");
  }

  function renderAdminsList(admins) {
    const esc = DuitKu.escapeHtml;
    const wrap = document.getElementById("admin-accounts-list");
    if (!wrap) return;
    const isSuper = Boolean(currentAdmin && Number(currentAdmin.authorityRank || 0) >= 3);

    wrap.innerHTML = admins
      .map((a) => {
        const isSelf = currentAdmin && Number(a.id) === Number(currentAdmin.id || currentAdmin.adminId);
        const userOpts =
          `<option value="">-- Tidak ditautkan ke profil user --</option>` +
          cachedUsers
            .map(
              (u) =>
                `<option value="${u.id}" ${Number(a.linkedUserId) === Number(u.id) ? "selected" : ""}>#${u.id} ${esc(
                  u.name
                )} (@${esc(u.username || "user")})</option>`
            )
            .join("");

        return `
          <div class="p-space-md rounded-xl bg-surface-container-low flex flex-col gap-2.5">
            <div class="flex items-center justify-between gap-3">
              <div class="flex items-center gap-3 min-w-0">
                <div class="w-10 h-10 rounded-full bg-primary-container text-secondary-container flex items-center justify-center shrink-0 font-bold">
                  <span class="material-symbols-outlined text-[20px]">shield_person</span>
                </div>
                <div class="min-w-0">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <p class="font-label-md text-label-md text-primary font-bold truncate">${esc(a.name)}</p>
                    <span class="px-2 py-0.5 rounded-full bg-secondary-container text-primary font-label-sm text-[11px] font-semibold">@${esc(a.username)}</span>
                    <span class="px-2 py-0.5 rounded-full bg-surface-container-highest text-primary font-label-sm text-[10px] font-bold">${esc(
                      a.authorityLevel || "ADMIN"
                    )}</span>
                    ${isSelf ? '<span class="px-2 py-0.5 rounded-full bg-primary text-on-primary font-label-sm text-[10px] font-bold">Akun Kamu</span>' : ""}
                  </div>
                  <p class="font-body-sm text-body-sm text-on-surface-variant truncate">${esc(a.email)} • ${esc(a.roleLabel)}</p>
                  <p class="font-label-sm text-[11px] text-outline mt-0.5">
                    ${
                      a.linkedUserId
                        ? `Tertaut ke profil sosial: @${esc(a.linkedUsername || a.linkedUserName || `user_${a.linkedUserId}`)} • `
                        : ""
                    }Login terakhir: ${esc(formatDateTimeID(a.lastLoginAt))}
                  </p>
                </div>
              </div>
              ${
                isSelf || !isSuper || a.isPrimaryOwner
                  ? ""
                  : `<button type="button" data-delete-admin="${a.id}" data-delete-admin-name="${esc(a.username)}" class="w-9 h-9 shrink-0 rounded-xl bg-surface-container-lowest hover:bg-error-container text-on-surface-variant hover:text-on-error-container flex items-center justify-center transition-colors" title="Hapus Admin">
                       <span class="material-symbols-outlined text-[18px]">delete</span>
                     </button>`
              }
            </div>
            ${
              isSuper
                ? `<div class="grid grid-cols-1 sm:grid-cols-12 gap-1.5 pt-2 border-t border-outline-variant/20 items-center">
                     <select data-link-user-sel="${a.id}" class="sm:col-span-6 bg-surface-container-lowest text-primary font-label-sm text-[11px] font-semibold px-2.5 py-1.5 rounded-lg outline-none">${userOpts}</select>
                     <select data-link-auth-sel="${a.id}" ${a.isPrimaryOwner ? "disabled" : ""} class="sm:col-span-3 bg-surface-container-lowest text-primary font-label-sm text-[11px] font-bold px-2 py-1.5 rounded-lg outline-none">
                       <option value="MODERATOR" ${a.authorityLevel === "MODERATOR" ? "selected" : ""}>MODERATOR</option>
                       <option value="ADMIN" ${a.authorityLevel === "ADMIN" ? "selected" : ""}>ADMIN</option>
                       <option value="SUPER_ADMIN" ${a.authorityLevel === "SUPER_ADMIN" ? "selected" : ""}>SUPER_ADMIN</option>
                     </select>
                     <button type="button" data-save-admin-link="${a.id}" class="sm:col-span-3 py-1.5 px-2.5 rounded-lg bg-primary-container hover:bg-primary text-on-primary font-label-sm text-[11px] font-bold text-center transition-colors">
                       Simpan Tautan
                     </button>
                   </div>`
                : ""
            }
          </div>`;
      })
      .join("");

    wrap.querySelectorAll("[data-delete-admin]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-delete-admin");
        const uname = btn.getAttribute("data-delete-admin-name");
        if (!confirm(`Hapus akun Admin @${uname}?`)) return;
        try {
          const res = await adminApi(`/api/admin/admins/${id}`, { method: "DELETE" });
          DuitKu.showToast(res.message || "Akun Admin berhasil dihapus.", "warning");
          await loadAllAdminData();
        } catch (err) {
          DuitKu.showToast(err.message || "Gagal menghapus Admin.", "error");
        }
      });
    });

    wrap.querySelectorAll("[data-save-admin-link]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-save-admin-link");
        const userSel = wrap.querySelector(`[data-link-user-sel="${id}"]`);
        const authSel = wrap.querySelector(`[data-link-auth-sel="${id}"]`);
        const linkedUserId = userSel && userSel.value ? Number(userSel.value) : null;
        const authorityLevel = authSel ? authSel.value : "ADMIN";
        try {
          const res = await adminApi(`/api/admin/admins/${id}/link-user`, {
            method: "PUT",
            body: JSON.stringify({ linkedUserId, authorityLevel })
          });
          DuitKu.showToast(res.message || "Tautan akun Admin berhasil disimpan!", "success");
          await loadAllAdminData(false);
        } catch (err) {
          DuitKu.showToast(err.message || "Gagal memperbarui tautan Admin.", "error");
        }
      });
    });
  }

  function renderAppReleaseConfig(rel) {
    if (!rel) return;
    const enabledEl = document.getElementById("apk-release-enabled");
    const verEl = document.getElementById("apk-latest-version");
    const urlEl = document.getElementById("apk-download-url");
    const notesEl = document.getElementById("apk-release-notes");
    const statusEl = document.getElementById("apk-release-status-label");

    const cfg = rel.adminConfig || {};
    if (enabledEl) enabledEl.checked = cfg.enabled !== false;
    if (verEl) verEl.value = cfg.latestVersion || "";
    if (urlEl) urlEl.value = cfg.downloadUrl || "";
    if (notesEl) notesEl.value = cfg.releaseNotes || "";

    if (statusEl) {
      const activeVer = rel.latestVersion ? `v${rel.latestVersion}` : "Belum ada";
      const srcLabel =
        rel.source === "github+admin"
          ? "GitHub Releases + Admin"
          : rel.source === "github"
          ? "Otomatis GitHub Releases"
          : rel.source === "admin"
          ? "Manual Panel Admin"
          : "Menunggu rilis pertama";
      statusEl.textContent = `Versi aktif: ${activeVer} (${srcLabel})`;
    }
  }

  function populateRestrictionSelects(users) {
    const staffSel = document.getElementById("restr-staff-select");
    const tgtSel = document.getElementById("restr-target-select");
    const esc = DuitKu.escapeHtml;
    if (staffSel) {
      const staffUsers = users.filter((u) => u.systemRole && u.systemRole !== "USER");
      staffSel.innerHTML = staffUsers.length
        ? staffUsers
            .map(
              (u) =>
                `<option value="${u.id}">@${esc(u.username || u.name)} (${esc(u.systemRole)})</option>`
            )
            .join("")
        : `<option value="">-- Belum ada user berstatus staf --</option>`;
    }
    if (tgtSel) {
      tgtSel.innerHTML =
        `<option value="">Seluruh Kontak Resmi (Global)</option>` +
        users
          .map((u) => `<option value="${u.id}">Spesifik: @${esc(u.username || u.name)}</option>`)
          .join("");
    }
  }

  function renderModerationReports(reports) {
    const wrap = document.getElementById("moderation-reports-list");
    const badge = document.getElementById("nav-open-reports-badge");
    const esc = DuitKu.escapeHtml;
    const openCount = (reports || []).filter((r) => r.status === "OPEN").length;
    if (badge) {
      if (openCount > 0) {
        badge.textContent = String(openCount);
        badge.classList.remove("hidden");
        badge.classList.add("inline-flex");
      } else {
        badge.classList.add("hidden");
        badge.classList.remove("inline-flex");
      }
    }
    if (!wrap) return;
    if (!reports || !reports.length) {
      wrap.innerHTML = `<p class="font-body-sm text-on-surface-variant py-4 text-center">Tidak ada laporan pelanggaran yang perlu ditinjau pada cakupan wewenang Anda.</p>`;
      return;
    }

    wrap.innerHTML = reports
      .map((r) => {
        const sevCls =
          r.severity === "CRITICAL"
            ? "bg-error text-on-error"
            : r.severity === "HIGH"
            ? "bg-error-container text-on-error-container"
            : "bg-surface-container-highest text-primary";
        const stCls =
          r.status === "OPEN"
            ? "bg-[#fef3c7] text-[#92400e]"
            : r.status === "IN_REVIEW"
            ? "bg-[#dbeafe] text-[#1e3a8a]"
            : "bg-secondary-container text-primary";
        return `
          <div class="p-3.5 rounded-xl bg-surface-container-low flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="px-2 py-0.5 rounded-full font-label-sm text-[10px] font-bold ${sevCls}">${esc(
                  r.severity
                )}</span>
                <span class="px-2 py-0.5 rounded-full font-label-sm text-[10px] font-bold ${stCls}">${esc(
                  r.status
                )}</span>
                <span class="font-label-md text-label-md text-primary font-bold">${esc(
                  r.targetType
                )} • ${esc(r.category)}</span>
                ${
                  r.hasMessageEvidence
                    ? `<span class="px-2 py-0.5 rounded-full ${
                        r.evidenceSignatureVerified
                          ? "bg-secondary-container text-primary"
                          : "bg-error-container text-on-error-container"
                      } font-label-sm text-[10px] font-bold">${
                        r.evidenceSignatureVerified ? "Bukti E2EE ECDSA Valid" : "Tanda Tangan Tidak Valid"
                      }</span>`
                    : ""
                }
              </div>
              <p class="font-body-sm text-body-sm text-on-surface mt-1 line-clamp-2">${esc(
                r.description
              )}</p>
              <p class="font-label-sm text-[11px] text-outline mt-1">
                Pelapor: <strong>@${esc(r.reporter.username)}</strong> → Dilaporkan: <strong>@${esc(
                  r.reportedUser.username
                )}</strong>${r.reportedUser.isStaff ? ` (${esc(r.reportedUser.staffRole)})` : ""} • ${esc(
                  formatDateTimeID(r.createdAt)
                )}
              </p>
            </div>
            <button type="button" data-open-report-detail="${esc(
              r.reportUuid
            )}" class="px-3.5 py-2 rounded-xl bg-primary-container hover:bg-primary text-on-primary font-label-sm text-label-sm font-bold shrink-0 transition-colors">
              Tinjau &amp; Putuskan
            </button>
          </div>`;
      })
      .join("");

    wrap.querySelectorAll("[data-open-report-detail]").forEach((btn) => {
      btn.addEventListener("click", () => {
        openAdminReportDetailModal(btn.getAttribute("data-open-report-detail"));
      });
    });
  }

  async function openAdminReportDetailModal(reportUuid) {
    const modal = document.getElementById("modal-admin-report-detail");
    const body = document.getElementById("admin-report-detail-body");
    if (!modal || !body) return;
    modal.classList.remove("hidden");
    modal.classList.add("flex");
    body.innerHTML = `<p class="font-body-sm text-on-surface-variant py-6 text-center">Memuat bukti &amp; jejak audit laporan...</p>`;

    try {
      const res = await adminApi(`/api/admin/reports/${encodeURIComponent(reportUuid)}`);
      const r = res.report;
      const esc = DuitKu.escapeHtml;

      let evidenceHtml = `<div class="rounded-xl bg-surface-container-low p-3 font-body-sm text-on-surface-variant">Pelapor mengirim laporan metadata tanpa melampirkan dekripsi pesan E2EE.</div>`;
      if (r.evidence && r.evidence.kind === "story_snapshot") {
        const sp = r.evidence.templatePayload || {};
        evidenceHtml = `
          <div class="rounded-xl bg-surface-container-low p-3.5 flex flex-col gap-2">
            <div class="flex flex-wrap items-center justify-between gap-1.5">
              <span class="font-label-sm text-label-sm text-primary font-bold">Snapshot Bukti Story 24 Jam (Dibekukan Server)</span>
              <span class="px-2 py-0.5 rounded-full bg-secondary-container text-primary font-label-sm text-[10px] font-bold">
                ${esc(r.evidence.templateType || "STORY")} • ${esc(r.evidence.visibility || "")}
              </span>
            </div>
            <div class="rounded-lg bg-surface-container-lowest p-3 border border-outline-variant/25 font-body-sm text-[12px] text-on-surface whitespace-pre-wrap">${esc(
              JSON.stringify(sp, null, 2)
            )}</div>
            ${
              r.evidence.mediaPreviewUrl
                ? `<img src="${esc(
                    r.evidence.mediaPreviewUrl
                  )}" alt="Bukti Foto Story" class="max-h-56 rounded-xl object-contain bg-black/10" />`
                : ""
            }
          </div>`;
      } else if (r.evidence && r.evidence.selectedMessage) {
        const sm = r.evidence.selectedMessage;
        const ctxList = Array.isArray(r.evidence.contextMessages) ? r.evidence.contextMessages : [];
        evidenceHtml = `
          <div class="rounded-xl bg-surface-container-low p-3.5 flex flex-col gap-2">
            <div class="flex flex-wrap items-center justify-between gap-1.5">
              <span class="font-label-sm text-label-sm text-primary font-bold">Bukti Pesan Terdekripsi (Persetujuan Eksplisit Pelapor)</span>
              <span class="px-2 py-0.5 rounded-full ${
                sm.signatureVerified
                  ? "bg-secondary-container text-primary"
                  : "bg-error-container text-on-error-container"
              } font-label-sm text-[10px] font-bold">
                ${
                  sm.signatureVerified
                    ? "Terverifikasi ECDSA P-256"
                    : `Gagal Verifikasi (${esc(sm.verificationReason || "INVALID")})`
                }
              </span>
            </div>
            <div class="rounded-lg bg-surface-container-lowest p-3 border border-outline-variant/25">
              <p class="font-body-sm text-body-sm text-on-surface whitespace-pre-wrap">${esc(
                sm.plaintext
              )}</p>
              <p class="font-label-sm text-[10px] text-outline mt-1">MsgID: ${esc(
                sm.messageId
              )} • Perangkat: ${esc(sm.senderDeviceId)}</p>
            </div>
            ${
              ctxList.length
                ? `<div class="flex flex-col gap-1 pt-1">
                     <span class="font-label-sm text-[11px] text-on-surface-variant font-bold">Pesan Konteks Sekitar (${ctxList.length}):</span>
                     ${ctxList
                       .map(
                         (cm) => `<div class="rounded bg-surface-container-lowest/80 p-2 font-body-sm text-[12px] text-on-surface-variant">
                           <span>${esc(cm.plaintext)}</span>
                           <span class="block text-[10px] text-outline">ECDSA: ${
                             cm.signatureVerified ? "Valid" : "Tidak Valid"
                           }</span>
                         </div>`
                       )
                       .join("")}
                   </div>`
                : ""
            }
          </div>`;
      }

      body.innerHTML = `
        <div class="rounded-xl bg-surface-container-low p-3 flex flex-col gap-1">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="font-label-md text-label-md text-primary font-bold">${esc(r.targetType)} • ${esc(
        r.category
      )}</span>
            <span class="font-label-sm text-label-sm text-outline">UUID: ${esc(r.reportUuid)}</span>
          </div>
          <p class="font-body-sm text-body-sm text-on-surface mt-1">${esc(r.description)}</p>
          <p class="font-label-sm text-[11px] text-outline mt-1">Pelapor: @${esc(
            r.reporter.username
          )} → Dilaporkan: @${esc(r.reportedUser.username)}</p>
        </div>
        ${evidenceHtml}
        <form id="admin-resolve-report-form" class="rounded-xl bg-surface-container-low p-3.5 flex flex-col gap-2.5" novalidate>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div class="flex flex-col">
              <label class="font-label-sm text-[11px] text-primary font-bold mb-1">Status Laporan</label>
              <select id="resolve-report-status" class="bg-surface-container-lowest text-primary font-label-sm text-label-sm font-bold px-2.5 py-2 rounded-lg outline-none">
                <option value="OPEN" ${r.status === "OPEN" ? "selected" : ""}>OPEN</option>
                <option value="IN_REVIEW" ${r.status === "IN_REVIEW" ? "selected" : ""}>IN_REVIEW</option>
                <option value="RESOLVED_ACTIONED" ${r.status === "RESOLVED_ACTIONED" ? "selected" : ""}>RESOLVED_ACTIONED</option>
                <option value="DISMISSED" ${r.status === "DISMISSED" ? "selected" : ""}>DISMISSED</option>
              </select>
            </div>
            <div class="flex flex-col">
              <label class="font-label-sm text-[11px] text-primary font-bold mb-1">Tingkat Keparahan (Severity)</label>
              <select id="resolve-report-severity" class="bg-surface-container-lowest text-primary font-label-sm text-label-sm font-bold px-2.5 py-2 rounded-lg outline-none">
                <option value="NORMAL" ${r.severity === "NORMAL" ? "selected" : ""}>NORMAL</option>
                <option value="HIGH" ${r.severity === "HIGH" ? "selected" : ""}>HIGH</option>
                <option value="CRITICAL" ${r.severity === "CRITICAL" ? "selected" : ""}>CRITICAL</option>
              </select>
            </div>
          </div>
          <div class="flex flex-col">
            <label class="font-label-sm text-[11px] text-primary font-bold mb-1">Catatan Keputusan Moderasi</label>
            <textarea id="resolve-report-note" rows="2" maxlength="500" placeholder="Catat tindakan atau alasan penyelesaian..." class="bg-surface-container-lowest px-2.5 py-2 rounded-lg font-body-sm text-body-sm text-on-surface outline-none resize-none">${esc(
              r.resolutionNote || ""
            )}</textarea>
          </div>
          ${
            r.targetType === "STORY"
              ? `<label class="flex items-center gap-2 cursor-pointer select-none font-body-sm text-[12px] text-primary font-semibold">
                   <input id="resolve-takedown-story" type="checkbox" checked class="w-4 h-4 accent-[#163d32] rounded" />
                   <span>Turunkan Story ini dari platform (REMOVED_MODERATION) bila status RESOLVED_ACTIONED</span>
                 </label>`
              : ""
          }
          <div class="flex justify-end gap-2">
            <button type="submit" class="px-4 py-2 rounded-xl bg-primary-container hover:bg-primary text-on-primary font-label-sm text-label-sm font-bold transition-colors">
              Simpan Keputusan
            </button>
          </div>
        </form>
      `;

      document.getElementById("admin-resolve-report-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const status = document.getElementById("resolve-report-status").value;
        const severity = document.getElementById("resolve-report-severity").value;
        const resolutionNote = document.getElementById("resolve-report-note").value.trim();
        const takedownEl = document.getElementById("resolve-takedown-story");
        const takedownStory = takedownEl ? Boolean(takedownEl.checked) : undefined;
        try {
          const upd = await adminApi(`/api/admin/reports/${encodeURIComponent(reportUuid)}`, {
            method: "PUT",
            body: JSON.stringify({ status, severity, resolutionNote, takedownStory })
          });
          DuitKu.showToast(upd.message || "Laporan berhasil diperbarui.", "success");
          modal.classList.add("hidden");
          modal.classList.remove("flex");
          await loadAllAdminData(false);
        } catch (err) {
          DuitKu.showToast(err.message || "Gagal memperbarui laporan.", "error");
        }
      });
    } catch (err) {
      body.innerHTML = `<p class="font-body-sm text-error py-4 text-center">${DuitKu.escapeHtml(
        err.message || "Akses ditolak."
      )}</p>`;
    }
  }

  function renderStaffRestrictions(restrictions) {
    const wrap = document.getElementById("moderation-restrictions-list");
    if (!wrap) return;
    const esc = DuitKu.escapeHtml;
    if (!restrictions || !restrictions.length) {
      wrap.innerHTML = `<p class="font-body-sm text-on-surface-variant py-3 text-center">Belum ada pembatasan kontak staf aktif.</p>`;
      return;
    }

    wrap.innerHTML = restrictions
      .map((r) => {
        const canAct = r.status === "ACTIVE" || r.status === "APPEALED";
        return `
          <div class="p-3 rounded-xl bg-surface-container-low flex flex-col gap-1.5">
            <div class="flex flex-wrap items-center justify-between gap-1.5">
              <span class="font-label-sm text-label-sm text-primary font-bold">
                @${esc(r.restrictedStaff.username)} (${esc(r.restrictedStaff.systemRole)}) → ${
                  r.targetUser ? `@${esc(r.targetUser.username)}` : "Global (Semua Kontak Resmi)"
                }
              </span>
              <span class="px-2 py-0.5 rounded-full ${
                r.status === "APPEALED"
                  ? "bg-[#fef3c7] text-[#92400e]"
                  : r.status === "ACTIVE"
                  ? "bg-error-container text-on-error-container"
                  : "bg-surface-container-highest text-outline"
              } font-label-sm text-[10px] font-bold">${esc(r.status)}</span>
            </div>
            <p class="font-body-sm text-[12px] text-on-surface">${esc(r.reason)}</p>
            ${
              r.appealNote
                ? `<p class="font-body-sm text-[11px] text-[#92400e] bg-[#fef3c7]/60 p-2 rounded-lg">Permohonan Banding Staf: "${esc(
                    r.appealNote
                  )}"</p>`
                : ""
            }
            <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span class="font-label-sm text-[10px] text-outline">Oleh @${esc(r.creatorAdmin)} • ${
                r.expiresAt ? `Berakhir ${esc(formatDateTimeID(r.expiresAt))}` : "Permanen"
              }</span>
              ${
                canAct
                  ? `<div class="flex items-center gap-1.5">
                       ${
                         r.status === "APPEALED"
                           ? `<button type="button" data-review-restr="${esc(
                               r.restrictionUuid
                             )}" data-review-action="REJECT_APPEAL" class="px-2.5 py-1 rounded-lg bg-surface-container-highest text-primary font-label-sm text-[10px] font-bold">Tolak Banding</button>`
                           : ""
                       }
                       <button type="button" data-review-restr="${esc(
                         r.restrictionUuid
                       )}" data-review-action="REVOKE" class="px-2.5 py-1 rounded-lg bg-secondary-container text-primary font-label-sm text-[10px] font-bold">Cabut Pembatasan</button>
                     </div>`
                  : ""
              }
            </div>
          </div>`;
      })
      .join("");

    wrap.querySelectorAll("[data-review-restr]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const uuid = btn.getAttribute("data-review-restr");
        const action = btn.getAttribute("data-review-action");
        try {
          const res = await adminApi(`/api/admin/restrictions/${encodeURIComponent(uuid)}/review`, {
            method: "POST",
            body: JSON.stringify({
              action,
              decisionNote: action === "REVOKE" ? "Dicabut melalui pusat moderasi" : "Banding ditolak"
            })
          });
          DuitKu.showToast(res.message, "success");
          await loadAllAdminData(false);
        } catch (err) {
          DuitKu.showToast(err.message || "Gagal meninjau pembatasan.", "error");
        }
      });
    });
  }

  function renderContactAuditLogs(logs) {
    const wrap = document.getElementById("moderation-contact-audit-list");
    if (!wrap) return;
    const esc = DuitKu.escapeHtml;
    if (!logs || !logs.length) {
      wrap.innerHTML = `<p class="font-body-sm text-on-surface-variant py-4 text-center">Belum ada aktivitas kontak resmi staf tercatat.</p>`;
      return;
    }

    wrap.innerHTML = logs
      .map((l) => {
        const outCls =
          l.outcome === "EMERGENCY_OVERRIDE"
            ? "bg-error text-on-error"
            : l.outcome === "AUTHORIZED"
            ? "bg-secondary-container text-primary"
            : "bg-error-container text-on-error-container";
        return `
          <div class="p-3 rounded-xl bg-surface-container-low flex flex-col gap-1">
            <div class="flex flex-wrap items-center justify-between gap-1.5">
              <span class="font-label-sm text-label-sm text-primary font-bold">@${esc(
                l.staff.username
              )} (${esc(l.staff.role)}) → @${esc(l.targetUser.username)}</span>
              <span class="px-2 py-0.5 rounded-full font-label-sm text-[10px] font-bold ${outCls}">${esc(
                l.outcome
              )}</span>
            </div>
            <p class="font-body-sm text-[12px] text-on-surface">[${esc(l.contactCategory)}] ${esc(
              l.contactReason
            )}</p>
            <span class="font-label-sm text-[10px] text-outline">
              ${esc(formatDateTimeID(l.createdAt))}${
                l.priorStaffBlockCount > 0
                  ? ` • Peringatan: User pernah memblokir ${l.priorStaffBlockCount} akun staf`
                  : ""
              }
            </span>
          </div>`;
      })
      .join("");
  }

  async function loadAllAdminData(showToastFeedback = false) {
    try {
      const statusFilter = document.getElementById("admin-report-status-filter")?.value || "";
      const repQuery = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : "";
      const [
        meRes,
        overviewRes,
        usersRes,
        adminsRes,
        notifsRes,
        releaseRes,
        reportsRes,
        restrictionsRes,
        auditLogsRes
      ] = await Promise.all([
        adminApi("/api/admin/auth/me"),
        adminApi("/api/admin/overview"),
        adminApi("/api/admin/users"),
        adminApi("/api/admin/admins"),
        adminApi("/api/admin/notifications"),
        adminApi("/api/admin/app-release").catch(() => null),
        adminApi(`/api/admin/reports${repQuery}`).catch(() => ({ reports: [] })),
        adminApi("/api/admin/restrictions").catch(() => ({ restrictions: [] })),
        adminApi("/api/admin/contact-audit-logs?limit=40").catch(() => ({ logs: [] }))
      ]);

      renderAdminIdentity(meRes.admin);
      renderOverview(overviewRes);

      cachedUsers = usersRes.users || [];
      populateUserSelect(cachedUsers);
      populateRestrictionSelects(cachedUsers);
      renderUsersDirectory(document.getElementById("admin-user-search")?.value || "");

      renderAdminsList(adminsRes.admins || []);
      renderSentNotifications(notifsRes.notifications || []);
      if (releaseRes) renderAppReleaseConfig(releaseRes);
      renderModerationReports(reportsRes.reports || []);
      renderStaffRestrictions(restrictionsRes.restrictions || []);
      renderContactAuditLogs(auditLogsRes.logs || []);

      if (showToastFeedback) {
        DuitKu.showToast("Data Panel Admin & status TiDB berhasil diperbarui!", "success");
      }
    } catch (err) {
      DuitKu.showToast(err.message || "Gagal memuat data Panel Admin.", "error");
    }
  }

  // Bind UI Interactions
  DuitKu.form.bindAutoClear(document);

  document.getElementById("admin-logout-btn")?.addEventListener("click", logoutAdmin);
  document.getElementById("mobile-admin-logout-btn")?.addEventListener("click", logoutAdmin);
  document.getElementById("btn-refresh-admin")?.addEventListener("click", () => loadAllAdminData(true));

  // Self-Test 1: 4 Toast Color Variants
  document.querySelectorAll("[data-self-toast]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const variant = btn.getAttribute("data-self-toast");
      const map = {
        success: "Tes Berhasil (Hijau): Komponen notifikasi sukses berfungsi normal di pojok kanan atas!",
        error: "Tes Gagal (Merah): Contoh tampilan peringatan gagal validasi atau gangguan koneksi.",
        warning: "Tes Peringatan (Kuning): Contoh pengingat hati-hati saat kuota anggaran hampir penuh.",
        info: "Tes Informasi (Biru): Contoh notifikasi informasi sistem yang hanya muncul di perangkat kamu."
      };
      DuitKu.showToast(map[variant] || map.info, variant, 4000);
    });
  });

  // Self-Test 2: Random Daily Reminders (12:00 & 21:00) to Self
  async function fireSelfReminderPreview(slot) {
    if (!window.DuitKuReminders) return;
    await window.DuitKuReminders.requestPermission();
    const msg = window.DuitKuReminders.pickRandomMessage(slot);
    DuitKu.showToast(`[Tes Diri Sendiri] ${msg.title} — ${msg.body}`, "info", 5200);
    if ("Notification" in window && Notification.permission === "granted") {
      try {
        new Notification(`[Tes Admin] ${msg.title}`, { body: msg.body });
      } catch (_) {}
    }
  }

  document.getElementById("btn-self-reminder-midday")?.addEventListener("click", () => fireSelfReminderPreview("midday"));
  document.getElementById("btn-self-reminder-evening")?.addEventListener("click", () => fireSelfReminderPreview("evening"));

  // Self-Test 3: Live TiDB Ping & Schema Check
  document.getElementById("btn-test-tidb")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const box = document.getElementById("tidb-test-result");
    DuitKu.form.setButtonLoading(btn, true, "Mengecek...");
    try {
      const res = await adminApi("/api/admin/test/db", { method: "POST" });
      if (box) {
        box.classList.remove("hidden");
        const pills = (res.tables || [])
          .map(
            (t) =>
              `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md ${
                t.ready ? "bg-secondary-container text-primary" : "bg-error-container text-on-error-container"
              } font-label-sm text-[11px] font-semibold">${t.ready ? "✓" : "✗"} ${DuitKu.escapeHtml(t.table)}</span>`
          )
          .join(" ");
        box.innerHTML = `
          <p class="font-semibold text-primary">Ping TiDB: <span class="text-secondary">${res.latencyMs} ms</span> • Engine: ${DuitKu.escapeHtml(res.engineVersion)}</p>
          <div class="flex flex-wrap gap-1.5 mt-2">${pills}</div>
        `;
      }
      document.getElementById("stat-tidb-latency").textContent = `${res.latencyMs} ms`;
      DuitKu.showToast(`Koneksi TiDB sehat (${res.latencyMs} ms) & seluruh tabel lengkap!`, "success");
    } catch (err) {
      DuitKu.showToast(err.message || "Gagal menguji koneksi TiDB.", "error");
    } finally {
      DuitKu.form.setButtonLoading(btn, false);
    }
  });

  // Self-Test 4: Live Resend Email Delivery
  document.getElementById("test-email-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const emailInput = document.getElementById("test-email-input");
    const submitBtn = document.getElementById("btn-test-email");
    DuitKu.form.clearFieldError(emailInput);

    const email = emailInput.value.trim();
    if (!DuitKu.form.isValidEmail(email)) {
      DuitKu.form.setFieldError(emailInput, "Masukkan alamat email tujuan yang valid.");
      DuitKu.showToast("Format alamat email uji coba belum benar.", "warning");
      return;
    }

    DuitKu.form.setButtonLoading(submitBtn, true, "Mengirim...");
    try {
      const res = await adminApi("/api/admin/test/email", {
        method: "POST",
        body: JSON.stringify({ email })
      });
      DuitKu.showToast(res.message || "Email uji coba berhasil dikirim!", "success");
    } catch (err) {
      DuitKu.showToast(err.message || "Gagal mengirim email uji coba.", "error");
    } finally {
      DuitKu.form.setButtonLoading(submitBtn, false);
    }
  });

  // Toggle User Dropdown for Send Notification Form
  document.getElementById("notif-target-type")?.addEventListener("change", (e) => {
    const wrap = document.getElementById("notif-user-wrap");
    if (!wrap) return;
    if (e.target.value === "user") {
      wrap.classList.remove("hidden");
      wrap.classList.add("flex");
    } else {
      wrap.classList.add("hidden");
      wrap.classList.remove("flex");
    }
  });

  // Fill Varied Sample Notification Text
  document.getElementById("btn-fill-sample-notif")?.addEventListener("click", () => {
    const pick = SAMPLE_USER_NOTIFS[sampleIdx % SAMPLE_USER_NOTIFS.length];
    sampleIdx += 1;
    const titleEl = document.getElementById("notif-title");
    const msgEl = document.getElementById("notif-message");
    if (titleEl) {
      titleEl.value = pick.title;
      DuitKu.form.clearFieldError(titleEl);
    }
    if (msgEl) {
      msgEl.value = pick.message;
      DuitKu.form.clearFieldError(msgEl);
    }
    DuitKu.showToast("Contoh teks notifikasi berhasil diisi!", "info", 2200);
  });

  // Submit Notification to User(s)
  document.getElementById("send-notif-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const formEl = e.currentTarget;
    DuitKu.form.clearAllErrors(formEl);

    const targetType = document.getElementById("notif-target-type").value;
    const targetUserEl = document.getElementById("notif-target-user");
    const variant = document.getElementById("notif-variant").value;
    const titleEl = document.getElementById("notif-title");
    const msgEl = document.getElementById("notif-message");

    let hasErr = false;
    if (targetType === "user" && !targetUserEl.value) {
      DuitKu.form.setFieldError(targetUserEl, "Pilih pengguna tujuan terlebih dahulu.");
      hasErr = true;
    }
    if (!titleEl.value.trim() || titleEl.value.trim().length < 2) {
      DuitKu.form.setFieldError(titleEl, "Judul notifikasi wajib diisi (min. 2 karakter).");
      hasErr = true;
    }
    if (!msgEl.value.trim() || msgEl.value.trim().length < 3) {
      DuitKu.form.setFieldError(msgEl, "Isi pesan notifikasi wajib diisi (min. 3 karakter).");
      hasErr = true;
    }
    if (hasErr) {
      DuitKu.showToast("Mohon lengkapi kolom pengiriman notifikasi.", "warning");
      return;
    }

    const btn = document.getElementById("btn-send-notif");
    DuitKu.form.setButtonLoading(btn, true, "Mengirim Notifikasi...");

    try {
      const res = await adminApi("/api/admin/notifications/send", {
        method: "POST",
        body: JSON.stringify({
          targetType,
          targetUserId: targetType === "user" ? Number(targetUserEl.value) : null,
          variant,
          title: titleEl.value.trim(),
          message: msgEl.value.trim()
        })
      });

      titleEl.value = "";
      msgEl.value = "";
      DuitKu.showToast(res.message || "Notifikasi berhasil dikirim ke pengguna!", "success");
      await loadAllAdminData(false);
    } catch (err) {
      DuitKu.form.applyApiErrors(
        {
          targetUserId: "notif-target-user",
          title: "notif-title",
          message: "notif-message"
        },
        err.fields
      );
      DuitKu.showToast(err.message || "Gagal mengirim notifikasi.", "error");
    } finally {
      DuitKu.form.setButtonLoading(btn, false);
    }
  });

  // Save APK Release Pop-up Config
  document.getElementById("apk-release-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const formEl = e.currentTarget;
    DuitKu.form.clearAllErrors(formEl);

    const enabled = Boolean(document.getElementById("apk-release-enabled")?.checked);
    const verEl = document.getElementById("apk-latest-version");
    const urlEl = document.getElementById("apk-download-url");
    const notesEl = document.getElementById("apk-release-notes");
    const btn = document.getElementById("btn-save-apk-release");

    DuitKu.form.setButtonLoading(btn, true, "Menyimpan...");
    try {
      const res = await adminApi("/api/admin/app-release", {
        method: "PUT",
        body: JSON.stringify({
          enabled,
          latestVersion: verEl.value.trim(),
          downloadUrl: urlEl.value.trim(),
          releaseNotes: notesEl.value.trim()
        })
      });
      renderAppReleaseConfig(res);
      DuitKu.showToast(res.message || "Konfigurasi update APK berhasil diperbarui!", "success");
    } catch (err) {
      DuitKu.form.applyApiErrors(
        {
          latestVersion: "apk-latest-version",
          downloadUrl: "apk-download-url"
        },
        err.fields
      );
      DuitKu.showToast(err.message || "Gagal menyimpan konfigurasi update APK.", "error");
    } finally {
      DuitKu.form.setButtonLoading(btn, false);
    }
  });

  // Search Users Filter
  document.getElementById("admin-user-search")?.addEventListener("input", (e) => {
    renderUsersDirectory(e.target.value);
  });

  // Create Fellow Admin Account
  document.getElementById("create-admin-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const formEl = e.currentTarget;
    DuitKu.form.clearAllErrors(formEl);

    const unameEl = document.getElementById("new-admin-username");
    const nameEl = document.getElementById("new-admin-name");
    const emailEl = document.getElementById("new-admin-email");
    const roleEl = document.getElementById("new-admin-role");
    const pwEl = document.getElementById("new-admin-password");

    let hasErr = false;
    if (!/^[a-z0-9_.-]{3,40}$/i.test(unameEl.value.trim())) {
      DuitKu.form.setFieldError(unameEl, "Username 3-40 karakter (huruf/angka/titik/garis bawah).");
      hasErr = true;
    }
    if (nameEl.value.trim().length < 2) {
      DuitKu.form.setFieldError(nameEl, "Nama lengkap minimal 2 karakter.");
      hasErr = true;
    }
    if (!DuitKu.form.isValidEmail(emailEl.value.trim())) {
      DuitKu.form.setFieldError(emailEl, "Masukkan alamat email Admin yang valid.");
      hasErr = true;
    }
    if (pwEl.value.length < 8) {
      DuitKu.form.setFieldError(pwEl, "Kata sandi Admin minimal 8 karakter.");
      hasErr = true;
    }
    if (hasErr) {
      DuitKu.showToast("Mohon periksa kembali data akun Admin baru.", "warning");
      return;
    }

    const btn = document.getElementById("btn-create-admin");
    DuitKu.form.setButtonLoading(btn, true, "Menyimpan Admin...");

    try {
      const res = await adminApi("/api/admin/admins", {
        method: "POST",
        body: JSON.stringify({
          username: unameEl.value.trim().toLowerCase(),
          name: nameEl.value.trim(),
          email: emailEl.value.trim().toLowerCase(),
          roleLabel: roleEl.value.trim() || "Administrator",
          authorityLevel: document.getElementById("new-admin-authority")?.value || "ADMIN",
          password: pwEl.value
        })
      });

      unameEl.value = "";
      nameEl.value = "";
      emailEl.value = "";
      pwEl.value = "";
      DuitKu.form.bindAutoClear(formEl);

      DuitKu.showToast(res.message || "Akun Admin baru berhasil ditambahkan!", "success");
      await loadAllAdminData(false);
    } catch (err) {
      DuitKu.form.applyApiErrors(
        {
          username: "new-admin-username",
          name: "new-admin-name",
          email: "new-admin-email",
          password: "new-admin-password"
        },
        err.fields
      );
      DuitKu.showToast(err.message || "Gagal membuat akun Admin baru.", "error");
    } finally {
      DuitKu.form.setButtonLoading(btn, false);
    }
  });

  document.getElementById("admin-report-status-filter")?.addEventListener("change", () => {
    loadAllAdminData(false);
  });

  document.querySelectorAll("[data-close-admin-report-modal]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const m = document.getElementById("modal-admin-report-detail");
      if (m) {
        m.classList.add("hidden");
        m.classList.remove("flex");
      }
    });
  });

  document.getElementById("create-restriction-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const staffId = document.getElementById("restr-staff-select")?.value;
    const targetId = document.getElementById("restr-target-select")?.value;
    const reason = document.getElementById("restr-reason-input")?.value.trim() || "";
    const hoursRaw = document.getElementById("restr-duration-hours")?.value.trim() || "";
    const btn = document.getElementById("btn-create-restriction");

    if (!staffId) {
      DuitKu.showToast("Pilih akun staf yang akan dibatasi.", "warning");
      return;
    }
    if (reason.length < 8) {
      DuitKu.showToast("Alasan pembatasan minimal 8 karakter.", "warning");
      return;
    }

    DuitKu.form.setButtonLoading(btn, true, "Menyimpan...");
    try {
      const res = await adminApi("/api/admin/restrictions", {
        method: "POST",
        body: JSON.stringify({
          restrictedUserId: Number(staffId),
          targetUserId: targetId ? Number(targetId) : null,
          reason,
          durationHours: hoursRaw ? Number(hoursRaw) : null
        })
      });
      document.getElementById("restr-reason-input").value = "";
      document.getElementById("restr-duration-hours").value = "";
      DuitKu.showToast(res.message || "Pembatasan kontak staf aktif!", "success");
      await loadAllAdminData(false);
    } catch (err) {
      DuitKu.showToast(err.message || "Gagal membuat pembatasan kontak.", "error");
    } finally {
      DuitKu.form.setButtonLoading(btn, false);
    }
  });

  // Initial Load
  try {
    const cachedProfile = JSON.parse(localStorage.getItem(ADMIN_PROFILE_KEY) || "null");
    if (cachedProfile) renderAdminIdentity(cachedProfile);
  } catch (_) {}

  loadAllAdminData(false);
})();
