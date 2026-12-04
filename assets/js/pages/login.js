document.addEventListener("DOMContentLoaded", async () => {
  // 1. Handle Google OAuth Callback Hash (#oauth_token=... or #oauth_error=...)
  if (location.hash && location.hash.length > 1) {
    const hashParams = new URLSearchParams(location.hash.slice(1));
    const oauthError = hashParams.get("oauth_error");
    const oauthToken = hashParams.get("oauth_token");
    const setupUsername = hashParams.get("setup_username") === "1";

    // Clean sensitive hash from address bar immediately
    history.replaceState(null, "", location.pathname + location.search);

    if (oauthError) {
      DuitKu.showToast(oauthError, "error", 4500);
    } else if (oauthToken) {
      try {
        DuitKu.setAuthSession(oauthToken, null);
        const state = await DuitKu.api.syncState();

        if (setupUsername) {
          const modal = document.getElementById("google-welcome-modal");
          const emailSpan = document.getElementById("google-setup-email");
          const nameInput = document.getElementById("google-setup-name");
          const roleInput = document.getElementById("google-setup-role");
          const setupForm = document.getElementById("google-setup-form");
          const setupSubmit = document.getElementById("google-setup-submit");

          DuitKu.form.bindAutoClear(setupForm);
          emailSpan.textContent = state.user.email || "";
          nameInput.value = state.user.name || "";
          roleInput.value = state.user.role === "Personal" ? "" : state.user.role || "";

          modal.classList.remove("hidden");
          modal.classList.add("flex");
          nameInput.focus();

          DuitKu.showToast("Akun Google terhubung! Konfirmasi nama tampilanmu.", "info");

          setupForm.addEventListener("submit", async (ev) => {
            ev.preventDefault();
            DuitKu.form.clearAllErrors(setupForm);
            const chosenName = nameInput.value.trim();
            const chosenRole = roleInput.value.trim() || "Personal";

            if (!chosenName || chosenName.length < 2) {
              DuitKu.form.setFieldError(nameInput, "Nama tampilan minimal 2 karakter.");
              return;
            }

            DuitKu.form.setButtonLoading(setupSubmit, true, "Menyimpan...");
            try {
              await DuitKu.api.updateProfile({
                name: chosenName,
                role: chosenRole,
                monthlyIncomeTarget: state.user.monthlyIncomeTarget || 0
              });
              DuitKu.showToast(`Selamat datang, ${chosenName}!`, "success");
              setTimeout(() => location.replace("index.html"), 400);
            } catch (updateErr) {
              DuitKu.showToast(updateErr.message || "Gagal menyimpan profil.", "error");
              DuitKu.form.setButtonLoading(setupSubmit, false);
            }
          });
          return;
        }

        DuitKu.showToast("Berhasil masuk dengan akun Google!", "success");
        setTimeout(() => location.replace("index.html"), 350);
        return;
      } catch (err) {
        DuitKu.clearAuthSession();
        DuitKu.showToast(err.message || "Gagal memproses login Google.", "error");
      }
    }
  }

  if (DuitKu.isAuthenticated()) {
    location.replace("index.html");
    return;
  }

  const googleBtn = document.getElementById("btn-google-login");
  if (googleBtn && typeof DuitKu.bindGoogleLoginButton === "function") {
    DuitKu.bindGoogleLoginButton(googleBtn);
  } else if (googleBtn && typeof DuitKu.getGoogleOAuthUrl === "function") {
    googleBtn.href = DuitKu.getGoogleOAuthUrl();
  }

  // 2. Standard Email + Password Login
  const loginForm = document.getElementById("login-form");
  const emailInput = document.getElementById("login-email");
  const pwInput = document.getElementById("login-password");
  const toggleBtn = document.getElementById("toggle-pw-btn");
  const toggleIcon = document.getElementById("toggle-pw-icon");
  const submitBtn = document.getElementById("login-submit-btn");

  DuitKu.form.bindAutoClear(loginForm);

  if (toggleBtn && pwInput && toggleIcon) {
    toggleBtn.addEventListener("click", () => {
      if (pwInput.type === "password") {
        pwInput.type = "text";
        toggleIcon.textContent = "visibility_off";
      } else {
        pwInput.type = "password";
        toggleIcon.textContent = "visibility";
      }
    });
  }

  emailInput.addEventListener("blur", () => {
    const val = emailInput.value.trim();
    if (val && !DuitKu.form.isValidEmail(val)) {
      DuitKu.form.setFieldError(emailInput, "Format email tidak valid (contoh: nama@email.com).");
    }
  });

  loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    DuitKu.form.clearAllErrors(loginForm);

    const email = emailInput.value.trim();
    const password = pwInput.value;
    let hasError = false;

    if (!email) {
      DuitKu.form.setFieldError(emailInput, "Alamat email wajib diisi.");
      hasError = true;
    } else if (!DuitKu.form.isValidEmail(email)) {
      DuitKu.form.setFieldError(emailInput, "Masukkan format email yang benar (contoh: nama@email.com).");
      hasError = true;
    }

    if (!password) {
      DuitKu.form.setFieldError(pwInput, "Kata sandi wajib diisi.");
      hasError = true;
    }

    if (hasError) {
      DuitKu.showToast("Mohon lengkapi kolom yang ditandai merah.", "warning");
      return;
    }

    DuitKu.form.setButtonLoading(submitBtn, true, "Memverifikasi...");

    try {
      await DuitKu.api.login({ email, password });
      DuitKu.showToast("Berhasil masuk! Mengalihkan ke Beranda...", "success");
      setTimeout(() => {
        location.replace("index.html");
      }, 450);
    } catch (err) {
      DuitKu.form.applyApiErrors(
        { email: "login-email", password: "login-password" },
        err.fields
      );
      DuitKu.showToast(err.message || "Gagal masuk ke akun.", "error");
      DuitKu.form.setButtonLoading(submitBtn, false);
    }
  });

  // 3. Forgot Password via Resend Email OTP Modal
  const forgotModal = document.getElementById("forgot-modal");
  const reqForm = document.getElementById("forgot-request-form");
  const confirmForm = document.getElementById("forgot-confirm-form");
  const forgotEmailInput = document.getElementById("forgot-email");
  const forgotOtpInput = document.getElementById("forgot-otp");
  const forgotNewPwInput = document.getElementById("forgot-new-password");
  const forgotTargetEmail = document.getElementById("forgot-target-email");
  const sendOtpBtn = document.getElementById("forgot-send-btn");
  const confirmResetBtn = document.getElementById("forgot-confirm-btn");

  DuitKu.form.bindAutoClear(reqForm);
  DuitKu.form.bindAutoClear(confirmForm);

  let activeForgotEmail = "";

  function openForgotModal() {
    DuitKu.form.clearAllErrors(reqForm);
    DuitKu.form.clearAllErrors(confirmForm);
    reqForm.classList.remove("hidden");
    reqForm.classList.add("flex");
    confirmForm.classList.add("hidden");
    confirmForm.classList.remove("flex");
    forgotEmailInput.value = emailInput.value.trim();
    forgotModal.classList.remove("hidden");
    forgotModal.classList.add("flex");
    forgotEmailInput.focus();
  }

  function closeForgotModal() {
    forgotModal.classList.add("hidden");
    forgotModal.classList.remove("flex");
  }

  document.getElementById("btn-open-forgot")?.addEventListener("click", openForgotModal);
  document.querySelectorAll("[data-forgot-close]").forEach((b) => b.addEventListener("click", closeForgotModal));
  forgotModal?.addEventListener("click", (e) => {
    if (e.target === forgotModal) closeForgotModal();
  });

  document.getElementById("forgot-back-btn")?.addEventListener("click", () => {
    confirmForm.classList.add("hidden");
    confirmForm.classList.remove("flex");
    reqForm.classList.remove("hidden");
    reqForm.classList.add("flex");
  });

  reqForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    DuitKu.form.clearAllErrors(reqForm);
    const email = forgotEmailInput.value.trim();

    if (!email || !DuitKu.form.isValidEmail(email)) {
      DuitKu.form.setFieldError(forgotEmailInput, "Masukkan alamat email yang valid.");
      DuitKu.showToast("Alamat email belum valid.", "warning");
      return;
    }

    DuitKu.form.setButtonLoading(sendOtpBtn, true, "Mengirim OTP...");
    try {
      const res = await DuitKu.api.requestForgotPasswordOtp(email);
      activeForgotEmail = email;
      forgotTargetEmail.textContent = email;
      reqForm.classList.add("hidden");
      reqForm.classList.remove("flex");
      confirmForm.classList.remove("hidden");
      confirmForm.classList.add("flex");
      forgotOtpInput.value = "";
      forgotNewPwInput.value = "";
      forgotOtpInput.focus();
      DuitKu.showToast(res.message || "Kode OTP dikirim ke email kamu.", "info");
    } catch (err) {
      DuitKu.form.applyApiErrors({ email: "forgot-email" }, err.fields);
      DuitKu.showToast(err.message || "Gagal mengirim OTP.", "error");
    } finally {
      DuitKu.form.setButtonLoading(sendOtpBtn, false);
    }
  });

  confirmForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    DuitKu.form.clearAllErrors(confirmForm);
    const otp = forgotOtpInput.value.trim();
    const newPassword = forgotNewPwInput.value;
    let hasErr = false;

    if (!/^\d{6}$/.test(otp)) {
      DuitKu.form.setFieldError(forgotOtpInput, "Masukkan 6 digit angka kode OTP.");
      hasErr = true;
    }
    if (!newPassword || newPassword.length < 6) {
      DuitKu.form.setFieldError(forgotNewPwInput, "Kata sandi baru minimal 6 karakter.");
      hasErr = true;
    }
    if (hasErr) {
      DuitKu.showToast("Periksa kode OTP dan kata sandi baru.", "warning");
      return;
    }

    DuitKu.form.setButtonLoading(confirmResetBtn, true, "Menyimpan...");
    try {
      const res = await DuitKu.api.confirmForgotPasswordOtp({
        email: activeForgotEmail,
        otp,
        newPassword
      });
      closeForgotModal();
      emailInput.value = activeForgotEmail;
      pwInput.value = "";
      pwInput.focus();
      DuitKu.showToast(res.message || "Kata sandi berhasil diatur ulang!", "success");
    } catch (err) {
      DuitKu.form.applyApiErrors(
        { otp: "forgot-otp", newPassword: "forgot-new-password" },
        err.fields
      );
      DuitKu.showToast(err.message || "Gagal mengatur ulang kata sandi.", "error");
    } finally {
      DuitKu.form.setButtonLoading(confirmResetBtn, false);
    }
  });
});
