document.addEventListener("DOMContentLoaded", () => {
  if (DuitKu.isAuthenticated()) {
    location.replace("index.html");
    return;
  }

  document.querySelectorAll('a[href="/api/auth/google"]').forEach((a) => {
    if (typeof DuitKu.bindGoogleLoginButton === "function") {
      DuitKu.bindGoogleLoginButton(a);
    } else if (typeof DuitKu.getGoogleOAuthUrl === "function") {
      a.href = DuitKu.getGoogleOAuthUrl();
    }
  });

  const stepFormEl = document.getElementById("register-step-form");
  const stepOtpEl = document.getElementById("register-step-otp");

  const regForm = document.getElementById("register-form");
  const nameInput = document.getElementById("reg-name");
  const roleInput = document.getElementById("reg-role");
  const emailInput = document.getElementById("reg-email");
  const pwInput = document.getElementById("reg-password");
  const confirmInput = document.getElementById("reg-confirm");
  const toggleBtn = document.getElementById("reg-toggle-pw-btn");
  const toggleIcon = document.getElementById("reg-pw-icon");
  const submitBtn = document.getElementById("reg-submit-btn");
  const strengthBar = document.getElementById("pw-strength-bar");
  const strengthLabel = document.getElementById("pw-strength-label");

  const otpForm = document.getElementById("otp-verify-form");
  const otpBoxes = Array.from(document.querySelectorAll(".otp-digit-box"));
  const otpHiddenInput = document.getElementById("otp-hidden-input");
  const otpTargetEmail = document.getElementById("otp-target-email");
  const otpExpiryTimerEl = document.getElementById("otp-expiry-timer");
  const otpVerifyBtn = document.getElementById("otp-verify-btn");
  const otpResendBtn = document.getElementById("otp-resend-btn");
  const otpBackBtn = document.getElementById("otp-back-btn");

  let pendingEmail = "";
  let expiryInterval = null;
  let resendInterval = null;

  DuitKu.form.bindAutoClear(regForm);

  if (toggleBtn && pwInput && toggleIcon) {
    toggleBtn.addEventListener("click", () => {
      const nextType = pwInput.type === "password" ? "text" : "password";
      pwInput.type = nextType;
      confirmInput.type = nextType;
      toggleIcon.textContent = nextType === "text" ? "visibility_off" : "visibility";
    });
  }

  function updatePasswordStrength() {
    if (!strengthBar || !strengthLabel) return;
    const val = pwInput.value;
    if (!val) {
      strengthBar.style.width = "0%";
      strengthBar.className = "h-full rounded-full transition-all duration-300 bg-outline-variant";
      strengthLabel.textContent = "Minimal 6 karakter";
      return;
    }

    let score = 0;
    if (val.length >= 6) score += 1;
    if (val.length >= 10) score += 1;
    if (/[A-Z]/.test(val) && /[a-z]/.test(val)) score += 1;
    if (/\d/.test(val) || /[^A-Za-z0-9]/.test(val)) score += 1;

    if (val.length < 6) {
      strengthBar.style.width = "25%";
      strengthBar.className = "h-full rounded-full transition-all duration-300 bg-error";
      strengthLabel.textContent = "Terlalu pendek (min. 6 karakter)";
    } else if (score <= 2) {
      strengthBar.style.width = "55%";
      strengthBar.className = "h-full rounded-full transition-all duration-300 bg-[#f59e0b]";
      strengthLabel.textContent = "Kekuatan sedang";
    } else {
      strengthBar.style.width = "100%";
      strengthBar.className = "h-full rounded-full transition-all duration-300 bg-secondary";
      strengthLabel.textContent = "Kata sandi kuat";
    }
  }

  pwInput.addEventListener("input", updatePasswordStrength);

  emailInput.addEventListener("blur", () => {
    const val = emailInput.value.trim();
    if (val && !DuitKu.form.isValidEmail(val)) {
      DuitKu.form.setFieldError(emailInput, "Format email tidak valid (contoh: nama@email.com).");
    }
  });

  confirmInput.addEventListener("blur", () => {
    if (confirmInput.value && pwInput.value && confirmInput.value !== pwInput.value) {
      DuitKu.form.setFieldError(confirmInput, "Konfirmasi kata sandi tidak cocok.");
    }
  });

  /* =========================================================
   * OTP TIMERS & 6-DIGIT BOX INTERACTIVITY
   * ========================================================= */
  function startExpiryCountdown(seconds = 300) {
    clearInterval(expiryInterval);
    let rem = seconds;
    const render = () => {
      const m = String(Math.floor(rem / 60)).padStart(2, "0");
      const s = String(rem % 60).padStart(2, "0");
      otpExpiryTimerEl.textContent = `${m}:${s}`;
      otpExpiryTimerEl.className =
        rem <= 60
          ? "font-numeric-md text-numeric-md text-error font-bold tabular-nums"
          : "font-numeric-md text-numeric-md text-primary font-bold tabular-nums";
    };
    render();
    expiryInterval = setInterval(() => {
      rem -= 1;
      if (rem <= 0) {
        rem = 0;
        render();
        clearInterval(expiryInterval);
        DuitKu.showToast("Waktu kode OTP habis (5 menit). Silakan klik Kirim Ulang OTP.", "warning");
      } else {
        render();
      }
    }, 1000);
  }

  function startResendCooldown(seconds = 45) {
    clearInterval(resendInterval);
    let rem = seconds;
    otpResendBtn.disabled = true;
    otpResendBtn.textContent = `Kirim Ulang OTP (${rem}d)`;

    resendInterval = setInterval(() => {
      rem -= 1;
      if (rem <= 0) {
        clearInterval(resendInterval);
        otpResendBtn.disabled = false;
        otpResendBtn.textContent = "Kirim Ulang OTP";
      } else {
        otpResendBtn.textContent = `Kirim Ulang OTP (${rem}d)`;
      }
    }, 1000);
  }

  function syncHiddenOtp() {
    const code = otpBoxes.map((b) => b.value.replace(/\D/g, "")).join("");
    otpHiddenInput.value = code;
    otpBoxes.forEach((b) => {
      b.classList.toggle("otp-filled", Boolean(b.value));
    });
    if (code.length > 0) {
      DuitKu.form.clearFieldError(otpHiddenInput);
    }
    return code;
  }

  otpBoxes.forEach((box, idx) => {
    box.addEventListener("input", (e) => {
      const clean = e.target.value.replace(/\D/g, "");
      e.target.value = clean.slice(-1);
      syncHiddenOtp();
      if (e.target.value && idx < otpBoxes.length - 1) {
        otpBoxes[idx + 1].focus();
      }
    });

    box.addEventListener("keydown", (e) => {
      if (e.key === "Backspace" && !box.value && idx > 0) {
        otpBoxes[idx - 1].value = "";
        otpBoxes[idx - 1].focus();
        syncHiddenOtp();
      } else if (e.key === "ArrowLeft" && idx > 0) {
        otpBoxes[idx - 1].focus();
      } else if (e.key === "ArrowRight" && idx < otpBoxes.length - 1) {
        otpBoxes[idx + 1].focus();
      }
    });

    box.addEventListener("paste", (e) => {
      e.preventDefault();
      const pasted = (e.clipboardData || window.clipboardData).getData("text").replace(/\D/g, "").slice(0, 6);
      if (!pasted) return;
      pasted.split("").forEach((ch, i) => {
        if (otpBoxes[i]) otpBoxes[i].value = ch;
      });
      syncHiddenOtp();
      const focusIdx = Math.min(pasted.length, otpBoxes.length - 1);
      otpBoxes[focusIdx].focus();
    });
  });

  function showOtpStep(email, expiresSec = 300, cooldownSec = 45) {
    pendingEmail = email;
    otpTargetEmail.textContent = email;
    otpBoxes.forEach((b) => {
      b.value = "";
      b.classList.remove("otp-filled");
    });
    otpHiddenInput.value = "";
    DuitKu.form.clearAllErrors(otpForm);

    stepFormEl.classList.add("hidden");
    stepOtpEl.classList.remove("hidden");
    stepOtpEl.classList.add("flex");

    startExpiryCountdown(expiresSec);
    startResendCooldown(cooldownSec);
    otpBoxes[0].focus();
  }

  otpBackBtn.addEventListener("click", () => {
    clearInterval(expiryInterval);
    clearInterval(resendInterval);
    stepOtpEl.classList.add("hidden");
    stepOtpEl.classList.remove("flex");
    stepFormEl.classList.remove("hidden");
    emailInput.focus();
  });

  // Step 1 Submit -> Request OTP via Resend
  regForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    DuitKu.form.clearAllErrors(regForm);

    const name = nameInput.value.trim();
    const role = roleInput.value.trim() || "Personal";
    const email = emailInput.value.trim();
    const password = pwInput.value;
    const confirm = confirmInput.value;
    let hasError = false;

    if (!name) {
      DuitKu.form.setFieldError(nameInput, "Nama lengkap wajib diisi.");
      hasError = true;
    } else if (name.length < 2) {
      DuitKu.form.setFieldError(nameInput, "Nama minimal 2 karakter.");
      hasError = true;
    }

    if (!email) {
      DuitKu.form.setFieldError(emailInput, "Alamat email wajib diisi.");
      hasError = true;
    } else if (!DuitKu.form.isValidEmail(email)) {
      DuitKu.form.setFieldError(emailInput, "Masukkan format email yang valid (contoh: nama@email.com).");
      hasError = true;
    }

    if (!password) {
      DuitKu.form.setFieldError(pwInput, "Kata sandi wajib diisi.");
      hasError = true;
    } else if (password.length < 6) {
      DuitKu.form.setFieldError(pwInput, "Kata sandi minimal harus 6 karakter.");
      hasError = true;
    }

    if (!confirm) {
      DuitKu.form.setFieldError(confirmInput, "Konfirmasi kata sandi wajib diisi.");
      hasError = true;
    } else if (password && confirm !== password) {
      DuitKu.form.setFieldError(confirmInput, "Konfirmasi kata sandi tidak sama.");
      hasError = true;
    }

    if (hasError) {
      DuitKu.showToast("Mohon periksa kembali kolom yang ditandai merah.", "warning");
      return;
    }

    DuitKu.form.setButtonLoading(submitBtn, true, "Mengirim Kode OTP...");

    try {
      const res = await DuitKu.api.requestRegisterOtp({ name, email, password, role });
      DuitKu.showToast(res.message || `Kode OTP dikirim ke ${email}!`, "info");
      showOtpStep(email, res.expiresInSeconds || 300, res.cooldownSeconds || 45);
    } catch (err) {
      DuitKu.form.applyApiErrors(
        {
          name: "reg-name",
          email: "reg-email",
          password: "reg-password",
          role: "reg-role"
        },
        err.fields
      );
      DuitKu.showToast(err.message || "Gagal mengirimkan kode OTP.", "error");
    } finally {
      DuitKu.form.setButtonLoading(submitBtn, false);
    }
  });

  // Resend OTP Button
  otpResendBtn.addEventListener("click", async () => {
    if (!pendingEmail || otpResendBtn.disabled) return;
    otpResendBtn.disabled = true;
    otpResendBtn.textContent = "Mengirim ulang...";
    try {
      const res = await DuitKu.api.resendRegisterOtp(pendingEmail);
      otpBoxes.forEach((b) => {
        b.value = "";
        b.classList.remove("otp-filled");
      });
      otpHiddenInput.value = "";
      DuitKu.form.clearAllErrors(otpForm);
      startExpiryCountdown(res.expiresInSeconds || 300);
      startResendCooldown(res.cooldownSeconds || 45);
      otpBoxes[0].focus();
      DuitKu.showToast(res.message || "Kode OTP baru telah dikirim ke email kamu.", "info");
    } catch (err) {
      otpResendBtn.disabled = false;
      otpResendBtn.textContent = "Kirim Ulang OTP";
      DuitKu.showToast(err.message || "Gagal mengirim ulang kode OTP.", "error");
    }
  });

  // Step 2 Submit -> Verify 6-Digit OTP & Activate Account
  otpForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    DuitKu.form.clearAllErrors(otpForm);

    const otp = syncHiddenOtp();
    if (otp.length !== 6) {
      DuitKu.form.setFieldError(otpHiddenInput, "Masukkan lengkap 6 digit angka kode OTP.");
      DuitKu.showToast("Kode OTP belum lengkap (6 digit).", "warning");
      const firstEmpty = otpBoxes.find((b) => !b.value) || otpBoxes[0];
      firstEmpty.focus();
      return;
    }

    DuitKu.form.setButtonLoading(otpVerifyBtn, true, "Memverifikasi OTP...");
    try {
      await DuitKu.api.verifyRegisterOtp({ email: pendingEmail, otp });
      clearInterval(expiryInterval);
      clearInterval(resendInterval);
      DuitKu.showToast("Email berhasil diverifikasi! Selamat datang di DuitKu.", "success");
      setTimeout(() => {
        location.replace("index.html");
      }, 500);
    } catch (err) {
      DuitKu.form.applyApiErrors({ otp: "otp-hidden-input" }, err.fields);
      DuitKu.showToast(err.message || "Kode OTP tidak sesuai.", "error");
      DuitKu.form.setButtonLoading(otpVerifyBtn, false);
    }
  });
});
