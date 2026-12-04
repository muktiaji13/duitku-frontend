/**
 * Admin Login Page Controller
 * Authenticates strictly against `/api/admin/auth/login` (`admins` table)
 * and stores Admin JWT in `duitku_admin_token_v1` (isolated from user session).
 */
(function () {
  const ADMIN_TOKEN_KEY = "duitku_admin_token_v1";
  const ADMIN_PROFILE_KEY = "duitku_admin_profile_v1";

  try {
    if (localStorage.getItem(ADMIN_TOKEN_KEY)) {
      location.replace("admin.html");
      return;
    }
  } catch (_) {}

  DuitKu.form.bindAutoClear(document);

  const pwInput = document.getElementById("admin-password");
  const toggleBtn = document.getElementById("admin-toggle-pw-btn");
  const toggleIcon = document.getElementById("admin-toggle-pw-icon");

  toggleBtn?.addEventListener("click", () => {
    const isPw = pwInput.type === "password";
    pwInput.type = isPw ? "text" : "password";
    toggleIcon.textContent = isPw ? "visibility_off" : "visibility";
  });

  document.getElementById("admin-login-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const formEl = e.currentTarget;
    DuitKu.form.clearAllErrors(formEl);

    const identifierEl = document.getElementById("admin-identifier");
    const identifier = identifierEl.value.trim();
    const password = pwInput.value;

    let hasErr = false;
    if (!identifier) {
      DuitKu.form.setFieldError(identifierEl, "Username atau email admin wajib diisi.");
      hasErr = true;
    }
    if (!password) {
      DuitKu.form.setFieldError(pwInput, "Kata sandi admin wajib diisi.");
      hasErr = true;
    }
    if (hasErr) {
      DuitKu.showToast("Mohon lengkapi username/email dan kata sandi Admin.", "warning");
      return;
    }

    const submitBtn = document.getElementById("admin-login-submit");
    DuitKu.form.setButtonLoading(submitBtn, true, "Memverifikasi Admin...");

    try {
      const base = DuitKu.getApiBase();
      const res = await fetch(`${base}/api/admin/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier, password })
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        DuitKu.form.applyApiErrors(
          {
            identifier: "admin-identifier",
            password: "admin-password"
          },
          data.fields
        );
        throw new Error(data.error || "Gagal masuk ke Panel Admin.");
      }

      localStorage.setItem(ADMIN_TOKEN_KEY, data.token);
      if (data.admin) {
        localStorage.setItem(ADMIN_PROFILE_KEY, JSON.stringify(data.admin));
      }

      DuitKu.showToast(data.message || "Berhasil masuk sebagai Admin!", "success");
      setTimeout(() => {
        location.replace("admin.html");
      }, 450);
    } catch (err) {
      DuitKu.showToast(err.message || "Gagal menghubungi server API.", "error");
    } finally {
      DuitKu.form.setButtonLoading(submitBtn, false);
    }
  });
})();
