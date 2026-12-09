(function () {
  let includeBudgetsOnClear = false;

  function renderProfile() {
    const state = DuitKu.loadState();
    document.getElementById("display-user-name").textContent = state.user.name || "Pengguna";
    document.getElementById("display-user-email").textContent = state.user.email || "";
    document.getElementById("display-user-role").textContent = state.user.role || "Personal";
    const avatarBox = document.getElementById("profile-avatar-box");
    const removeAvatarBtn = document.getElementById("btn-remove-avatar");
    if (avatarBox) {
      if (state.user.avatarUrl) {
        avatarBox.innerHTML = `<img src="${DuitKu.escapeHtml(state.user.avatarUrl)}" alt="${DuitKu.escapeHtml(state.user.name || "Profil")}" referrerpolicy="no-referrer" class="w-full h-full object-cover" />`;
      } else {
        avatarBox.innerHTML = `<span class="material-symbols-outlined text-[32px]">person</span>`;
      }
    }
    if (removeAvatarBtn) {
      if (state.user.avatarUrl) {
        removeAvatarBtn.classList.remove("hidden");
        removeAvatarBtn.classList.add("inline-flex");
      } else {
        removeAvatarBtn.classList.add("hidden");
        removeAvatarBtn.classList.remove("inline-flex");
      }
    }
    document.getElementById("input-nama-lengkap").value = state.user.name || "";
    document.getElementById("input-role").value = state.user.role || "";
    document.getElementById("input-income-target").value =
      state.user.monthlyIncomeTarget > 0 ? state.user.monthlyIncomeTarget : "";

    const authBadge = document.getElementById("display-auth-badge");
    const curPwGroup = document.getElementById("current-pw-group");
    const newPwGroup = document.getElementById("new-pw-group");
    const pwTitle = document.getElementById("password-card-title");
    const pwDesc = document.getElementById("password-card-desc");

    const provider = state.user.authProvider || "local";
    if (authBadge) {
      authBadge.textContent =
        provider === "google"
          ? "Akun Google"
          : provider === "both"
          ? "Google & Email"
          : "Email Terverifikasi";
    }

    if (provider === "google") {
      curPwGroup?.classList.add("hidden");
      newPwGroup?.classList.add("sm:col-span-2");
      if (pwTitle) pwTitle.textContent = "Buat Kata Sandi Lokal (Opsional)";
      if (pwDesc) pwDesc.textContent = "Akunmu terhubung via Google. Kamu bisa menambahkan kata sandi lokal jika ingin bisa masuk lewat form email biasa.";
    } else {
      curPwGroup?.classList.remove("hidden");
      newPwGroup?.classList.remove("sm:col-span-2");
      if (pwTitle) pwTitle.textContent = "Ubah Kata Sandi";
      if (pwDesc) pwDesc.textContent = "Perbarui kata sandi akunmu secara berkala untuk menjaga keamanan.";
    }

    const supportEmail = state.user.supportEmail || "support_duitku@mukutist.my.id";
    const supportLabel = document.getElementById("support-email-label");
    const supportLink = document.getElementById("support-email-link");
    if (supportLabel) supportLabel.textContent = supportEmail;
    if (supportLink) supportLink.href = `mailto:${supportEmail}`;
  }

  function renderReminderPrefs() {
    if (!window.DuitKuReminders) return;
    const prefs = DuitKuReminders.getPrefs();
    const toggle = document.getElementById("reminder-enabled-toggle");
    const middayInput = document.getElementById("reminder-midday-input");
    const eveningInput = document.getElementById("reminder-evening-input");
    if (toggle) toggle.checked = Boolean(prefs.enabled);
    if (middayInput) middayInput.value = prefs.middayTime || "12:00";
    if (eveningInput) eveningInput.value = prefs.eveningTime || "21:00";
  }

  function cropAndCompressAvatarFile(file) {
    return new Promise((resolve, reject) => {
      if (!file || !file.type || !file.type.startsWith("image/")) {
        reject(new Error("Pilih file gambar (JPG, PNG, atau WebP)."));
        return;
      }
      if (file.size > 12 * 1024 * 1024) {
        reject(new Error("Ukuran file gambar maksimal 12 MB."));
        return;
      }

      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Gagal membaca file gambar."));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("File gambar rusak atau format tidak didukung."));
        img.onload = () => {
          const targetSize = 256;
          const canvas = document.createElement("canvas");
          canvas.width = targetSize;
          canvas.height = targetSize;
          const ctx = canvas.getContext("2d");

          // Fill crisp emerald background in case PNG has transparency
          ctx.fillStyle = "#163d32";
          ctx.fillRect(0, 0, targetSize, targetSize);

          const minSide = Math.min(img.width, img.height);
          const sx = Math.floor((img.width - minSide) / 2);
          const sy = Math.floor((img.height - minSide) / 2);
          ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, targetSize, targetSize);

          let quality = 0.84;
          let dataUrl = canvas.toDataURL("image/jpeg", quality);
          while (dataUrl.length > 105000 && quality > 0.45) {
            quality -= 0.12;
            dataUrl = canvas.toDataURL("image/jpeg", quality);
          }
          resolve(dataUrl);
        };
        img.src = String(reader.result || "");
      };
      reader.readAsDataURL(file);
    });
  }

  async function handleAvatarFileSelected(file) {
    if (!file) return;
    if (!DuitKu.isBrowserOnline()) {
      DuitKu.showToast("Sambungkan internet untuk menyimpan foto profil baru ke akunmu.", "warning");
      return;
    }

    const changeBtn = document.getElementById("btn-change-avatar-text");
    DuitKu.form.setButtonLoading(changeBtn, true, "Memproses...");
    try {
      const compressedDataUrl = await cropAndCompressAvatarFile(file);
      const res = await DuitKu.api.updateAvatar(compressedDataUrl);
      DuitKu.renderAppShell({ activePage: "pengaturan", pageTitle: "Pengaturan Profil" }, true);
      renderProfile();
      DuitKu.showToast(res.message || "Foto profil berhasil diperbarui!", "success");
    } catch (err) {
      DuitKu.showToast(err.message || "Gagal memperbarui foto profil.", "error");
    } finally {
      DuitKu.form.setButtonLoading(changeBtn, false);
    }
  }

  async function handleRemoveAvatar() {
    if (!DuitKu.isBrowserOnline()) {
      DuitKu.showToast("Sambungkan internet untuk menghapus foto profil.", "warning");
      return;
    }
    const rmBtn = document.getElementById("btn-remove-avatar");
    DuitKu.form.setButtonLoading(rmBtn, true, "Menghapus...");
    try {
      const res = await DuitKu.api.updateAvatar("");
      DuitKu.renderAppShell({ activePage: "pengaturan", pageTitle: "Pengaturan Profil" }, true);
      renderProfile();
      DuitKu.showToast(res.message || "Foto profil dihapus.", "info");
    } catch (err) {
      DuitKu.showToast(err.message || "Gagal menghapus foto profil.", "error");
    } finally {
      DuitKu.form.setButtonLoading(rmBtn, false);
    }
  }

  async function saveProfileForm() {
    const profileForm = document.getElementById("profile-form");
    const nameInput = document.getElementById("input-nama-lengkap");
    const roleInput = document.getElementById("input-role");
    const targetInput = document.getElementById("input-income-target");
    const saveBtn = document.getElementById("save-profile-btn");

    DuitKu.form.clearAllErrors(profileForm);

    const name = nameInput.value.trim();
    const role = roleInput.value.trim() || "Personal";
    const rawTarget = targetInput.value.trim();
    const monthlyIncomeTarget = rawTarget === "" ? 0 : parseInt(rawTarget, 10);

    let hasError = false;
    if (!name) {
      DuitKu.form.setFieldError(nameInput, "Nama tampilan wajib diisi.");
      hasError = true;
    } else if (name.length < 2) {
      DuitKu.form.setFieldError(nameInput, "Nama tampilan minimal 2 karakter.");
      hasError = true;
    }
    if (Number.isNaN(monthlyIncomeTarget) || monthlyIncomeTarget < 0) {
      DuitKu.form.setFieldError(targetInput, "Target pemasukan tidak boleh bernilai negatif.");
      hasError = true;
    }

    if (hasError) {
      DuitKu.showToast("Mohon periksa kolom profil yang ditandai merah.", "warning");
      return;
    }

    DuitKu.form.setButtonLoading(saveBtn, true, "Menyimpan...");
    try {
      await DuitKu.api.updateProfile({ name, role, monthlyIncomeTarget });
      DuitKu.renderAppShell({ activePage: "pengaturan", pageTitle: "Pengaturan Profil" }, true);
      renderProfile();
      DuitKu.showToast("Profil berhasil diperbarui!", "success");
    } catch (err) {
      DuitKu.form.applyApiErrors(
        {
          name: "input-nama-lengkap",
          role: "input-role",
          monthlyIncomeTarget: "input-income-target"
        },
        err.fields
      );
      DuitKu.showToast(err.message || "Gagal memperbarui profil.", "error");
    } finally {
      DuitKu.form.setButtonLoading(saveBtn, false);
    }
  }

  async function savePasswordForm() {
    const state = DuitKu.loadState();
    const isGoogleOnly = state.user.authProvider === "google";
    const pwForm = document.getElementById("password-form");
    const curInput = document.getElementById("input-current-password");
    const newInput = document.getElementById("input-new-password");
    const saveBtn = document.getElementById("save-password-btn");

    DuitKu.form.clearAllErrors(pwForm);
    const currentPassword = curInput.value;
    const newPassword = newInput.value;
    let hasError = false;

    if (!isGoogleOnly && !currentPassword) {
      DuitKu.form.setFieldError(curInput, "Kata sandi saat ini wajib diisi.");
      hasError = true;
    }
    if (!newPassword) {
      DuitKu.form.setFieldError(newInput, "Kata sandi baru wajib diisi.");
      hasError = true;
    } else if (newPassword.length < 6) {
      DuitKu.form.setFieldError(newInput, "Kata sandi baru minimal 6 karakter.");
      hasError = true;
    }

    if (hasError) {
      DuitKu.showToast("Lengkapi kolom kata sandi yang ditandai merah.", "warning");
      return;
    }

    DuitKu.form.setButtonLoading(saveBtn, true, "Memperbarui...");
    try {
      await DuitKu.api.changePassword({ currentPassword, newPassword });
      await DuitKu.api.syncState();
      curInput.value = "";
      newInput.value = "";
      renderProfile();
      DuitKu.showToast("Kata sandi berhasil diperbarui!", "success");
    } catch (err) {
      DuitKu.form.applyApiErrors(
        {
          currentPassword: "input-current-password",
          newPassword: "input-new-password"
        },
        err.fields
      );
      DuitKu.showToast(err.message || "Gagal mengubah kata sandi.", "error");
    } finally {
      DuitKu.form.setButtonLoading(saveBtn, false);
    }
  }

  async function exportJsonBackup() {
    const state = DuitKu.loadState();
    const fileName = `DuitKu_Backup_${DuitKu.localDateISO()}.json`;
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    try {
      const res = await DuitKu.saveBlobToDevice(blob, fileName, "application/json");
      DuitKu.showToast(
        res?.method === "cordova_downloads"
          ? `Cadangan JSON tersimpan di HP: ${res.displayPath}`
          : "Cadangan data JSON berhasil diunduh.",
        "success",
        4500
      );
    } catch (err) {
      DuitKu.showToast(err?.message || "Gagal menyimpan cadangan JSON.", "error");
    }
  }

  function openClearModal(withBudgets = false) {
    includeBudgetsOnClear = withBudgets;
    const m = document.getElementById("modal-clear-data");
    const title = document.getElementById("clear-modal-title");
    const desc = document.getElementById("clear-modal-desc");
    if (withBudgets) {
      title.textContent = "Kosongkan Transaksi & Anggaran?";
      desc.textContent = "Seluruh riwayat transaksi dan pos anggaran di akunmu akan dihapus permanen dari database.";
    } else {
      title.textContent = "Kosongkan Riwayat Transaksi?";
      desc.textContent = "Seluruh riwayat transaksi di akunmu akan dihapus sehingga saldo kembali ke Rp 0.";
    }
    m.classList.remove("hidden");
    m.classList.add("flex");
  }

  function closeClearModal() {
    const m = document.getElementById("modal-clear-data");
    m.classList.add("hidden");
    m.classList.remove("flex");
  }

  async function executeClearData() {
    const btn = document.getElementById("clear-confirm-btn");
    DuitKu.form.setButtonLoading(btn, true, "Menghapus...");
    try {
      const res = await DuitKu.api.clearData(includeBudgetsOnClear);
      closeClearModal();
      DuitKu.renderAppShell({ activePage: "pengaturan", pageTitle: "Pengaturan Profil" }, true);
      renderProfile();
      DuitKu.showToast(res.message || "Data berhasil dikosongkan.", "info");
    } catch (err) {
      DuitKu.showToast(err.message || "Gagal mengosongkan data.", "error");
    } finally {
      DuitKu.form.setButtonLoading(btn, false);
    }
  }

  window.addEventListener("duitku:state-updated", renderProfile);

  document.addEventListener("DOMContentLoaded", () => {
    DuitKu.renderAppShell({ activePage: "pengaturan", pageTitle: "Pengaturan Profil" });
    renderReminderPrefs();

    document.getElementById("btn-save-reminder")?.addEventListener("click", async () => {
      if (!window.DuitKuReminders) return;
      const enabled = document.getElementById("reminder-enabled-toggle").checked;
      const middayTime = document.getElementById("reminder-midday-input").value || "12:00";
      const eveningTime = document.getElementById("reminder-evening-input").value || "21:00";

      if (enabled) {
        await DuitKuReminders.requestPermission();
        if (typeof DuitKu.ensureDevicePushRegistered === "function") {
          await DuitKu.ensureDevicePushRegistered();
        }
      }
      DuitKuReminders.savePrefs({ enabled, middayTime, eveningTime });
      DuitKu.showToast(
        enabled
          ? `Jadwal pengingat disimpan (${middayTime} & ${eveningTime})!`
          : "Pengingat harian dinonaktifkan.",
        enabled ? "success" : "info"
      );
    });

    const profileForm = document.getElementById("profile-form");
    const pwForm = document.getElementById("password-form");
    DuitKu.form.bindAutoClear(profileForm);
    DuitKu.form.bindAutoClear(pwForm);

    profileForm.addEventListener("submit", (e) => {
      e.preventDefault();
      saveProfileForm();
    });

    pwForm.addEventListener("submit", (e) => {
      e.preventDefault();
      savePasswordForm();
    });

    document.querySelectorAll("[data-logout-btn]").forEach((btn) => {
      btn.addEventListener("click", () => DuitKu.logout());
    });

    const avatarInput = document.getElementById("avatar-file-input");
    const openFilePicker = () => avatarInput?.click();
    document.getElementById("btn-pick-avatar")?.addEventListener("click", openFilePicker);
    document.getElementById("btn-change-avatar-text")?.addEventListener("click", openFilePicker);
    avatarInput?.addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) {
        handleAvatarFileSelected(file);
      }
      e.target.value = "";
    });
    document.getElementById("btn-remove-avatar")?.addEventListener("click", handleRemoveAvatar);

    document.getElementById("btn-export-json")?.addEventListener("click", exportJsonBackup);
    document.getElementById("btn-clear-tx")?.addEventListener("click", () => openClearModal(false));
    document.getElementById("btn-clear-all")?.addEventListener("click", () => openClearModal(true));

    document.querySelectorAll("[data-clear-close]").forEach((b) => b.addEventListener("click", closeClearModal));
    const clearModal = document.getElementById("modal-clear-data");
    clearModal.addEventListener("click", (e) => {
      if (e.target === clearModal) closeClearModal();
    });
    document.getElementById("clear-confirm-btn").addEventListener("click", executeClearData);

    renderProfile();
  });
})();
