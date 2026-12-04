(function () {
  let editingBudgetId = null;
  let periodScale = 1;

  function toggleSavingsInput() {
    const ruleVal = document.getElementById("budget-rule-input").value;
    const wrap = document.getElementById("budget-saved-wrapper");
    if (ruleVal.includes("20%")) {
      wrap.classList.remove("hidden");
    } else {
      wrap.classList.add("hidden");
    }
  }

  function renderBudgetPage() {
    const state = DuitKu.loadState();
    const summary = DuitKu.computeSummary(state);
    const scale = periodScale || 1;

    const periodHeaderEl = document.getElementById("budget-period-header");
    if (periodHeaderEl) {
      periodHeaderEl.textContent = `Periode: ${DuitKu.getCurrentMonthYearID()}`;
    }

    const scaledLimit = Math.round(summary.totalBudgetLimit * scale);
    const scaledSpent = Math.round(summary.totalBudgetSpent * scale);
    const scaledRemaining = Math.max(0, scaledLimit - scaledSpent);

    const now = new Date();
    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const daysLeftMonth = Math.max(1, daysInMonth - now.getDate() + 1);
    const daysLeft = scale === 0.25 ? 7 : scale === 6 ? 180 : daysLeftMonth;

    const daysLeftBadge = document.getElementById("budget-days-left");
    if (daysLeftBadge) {
      daysLeftBadge.textContent = `Sisa ${daysLeftMonth} Hari Bulan Ini`;
    }

    document.getElementById("budget-tips-title").textContent = `Rekomendasi Keuangan`;
    document.getElementById("summary-limit").textContent = DuitKu.formatRupiah(scaledLimit, false);
    document.getElementById("summary-spent").textContent = DuitKu.formatRupiah(scaledSpent, false);
    document.getElementById("summary-remaining").textContent = DuitKu.formatRupiah(scaledRemaining, false);
    document.getElementById("summary-daily-allowance").textContent =
      scaledLimit > 0 ? `~${DuitKu.formatRupiah(Math.round(scaledRemaining / daysLeft))} / hari tersisa` : "Belum ada kuota aktif";
    document.getElementById("summary-status-badge").textContent = `${summary.budgetUsagePct}% ${summary.budgetUsagePct >= 85 ? "Waspada" : "Terkendali"}`;

    document.getElementById("gauge-pct-label").innerHTML = `${summary.budgetUsagePct}% <span class="font-body-sm text-body-sm text-on-surface-variant font-normal">/ 100%</span>`;
    const fill = document.getElementById("gauge-fill");
    fill.style.width = `${Math.min(100, summary.budgetUsagePct)}%`;
    fill.className = `absolute left-0 top-0 h-full rounded-full transition-all duration-500 ${summary.budgetUsagePct >= 85 ? "bg-error" : "bg-secondary"}`;
    document.getElementById("gauge-spent-legend").innerHTML = `<span class="w-2 h-2 rounded-full ${summary.budgetUsagePct >= 85 ? "bg-error" : "bg-secondary"}"></span> Posisi: ${DuitKu.formatRupiah(scaledSpent)}`;
    document.getElementById("gauge-limit-legend").innerHTML = `<span class="w-2 h-2 rounded-full bg-error"></span> Maks: ${DuitKu.formatRupiah(scaledLimit)}`;

    // 50-30-20 reference based on income target, actual income, or budget limit
    const baseReference = Math.round(
      (Number(state.user.monthlyIncomeTarget) || summary.totalIncome || summary.totalBudgetLimit || 0) * scale
    );
    document.getElementById("rule-needs-val").textContent = DuitKu.formatRupiah(Math.round(baseReference * 0.5));
    document.getElementById("rule-wants-val").textContent = DuitKu.formatRupiah(Math.round(baseReference * 0.3));
    document.getElementById("rule-savings-val").textContent = DuitKu.formatRupiah(Math.round(baseReference * 0.2));

    const tipsBody = document.getElementById("budget-tips-body");
    if (tipsBody) {
      const warn = summary.budgetsWithStats.filter((b) => !b.isSavingsGoal && b.pct >= 80).sort((a, b) => b.pct - a.pct)[0];
      if (warn) {
        tipsBody.innerHTML = `Pos <strong>${DuitKu.escapeHtml(warn.title)}</strong> sudah mencapai ${warn.pct}%. Tinjau kembali pengeluaran non-prioritas selama sisa periode ini.`;
      } else if (summary.budgetsWithStats.length === 0) {
        tipsBody.textContent = "Mulai buat pos anggaran per kategori (misal: Makanan, Transportasi, Tagihan, Tabungan) agar arus kas bulanan terkontrol.";
      } else {
        tipsBody.textContent = "Alokasi anggaran berjalan sehat. Sisihkan minimal 20% pemasukan di awal periode untuk dana darurat atau investasi.";
      }
    }

    const sortMode = document.getElementById("budget-sort-select").value;
    const sorted = [...summary.budgetsWithStats].sort((a, b) => {
      if (sortMode === "rem_asc") return a.remaining - b.remaining;
      if (sortMode === "limit_desc") return b.limit - a.limit;
      return b.pct - a.pct;
    });

    const grid = document.getElementById("budget-cards-grid");
    if (sorted.length === 0) {
      grid.innerHTML = `
        <div class="md:col-span-2 bg-surface-container-lowest rounded-2xl p-space-xl shadow-sm flex flex-col items-center justify-center text-center">
          <div class="w-14 h-14 rounded-full bg-surface-container flex items-center justify-center text-primary mb-3">
            <span class="material-symbols-outlined text-[28px]">pie_chart</span>
          </div>
          <h3 class="font-headline-sm text-headline-sm text-primary font-bold">Belum Ada Pos Anggaran</h3>
          <p class="font-body-sm text-body-sm text-on-surface-variant max-w-md mt-1">
            Buat batas pengeluaran bulanan per kategori atau target tabunganmu agar tercatat otomatis di database.
          </p>
          <button data-open-budget-new="1" class="mt-4 px-5 py-2.5 rounded-xl bg-primary-container text-on-primary font-label-md text-label-md font-semibold hover:bg-primary transition-all flex items-center gap-1.5" type="button">
            <span class="material-symbols-outlined text-[18px]">add_circle</span>
            <span>Buat Anggaran Pertama</span>
          </button>
        </div>`;
      return;
    }

    grid.innerHTML = sorted
      .map((b) => {
        const bLimit = Math.round(b.limit * scale);
        const bSpent = Math.round(b.spent * scale);
        const bRem = bLimit - bSpent;
        const isWarn = !b.isSavingsGoal && b.pct >= 85;
        const isGoalDone = b.isSavingsGoal && b.pct >= 100;
        const badge = isGoalDone
          ? '<span class="font-label-sm text-label-sm px-2.5 py-1 rounded-full bg-secondary text-on-secondary font-bold">Target Tercapai</span>'
          : isWarn
          ? '<span class="font-label-sm text-label-sm px-2.5 py-1 rounded-full bg-error-container text-error font-bold flex items-center gap-1"><span class="material-symbols-outlined text-[13px]">warning</span><span>Mendekati Limit</span></span>'
          : '<span class="font-label-sm text-label-sm px-2.5 py-1 rounded-full bg-surface-container-high text-primary font-semibold">Aman</span>';

        const barColor = isWarn ? "bg-error" : "bg-secondary";
        const figBg = isGoalDone ? "bg-secondary-container/30" : isWarn ? "bg-error-container/20" : "bg-surface-container-low/50";
        const iconBox = isGoalDone ? "bg-secondary-container text-primary" : isWarn ? "bg-error-container/60 text-error" : "bg-surface-container-low text-primary";
        const iconName = DuitKu.safeIconName(b.icon, "pie_chart");

        return `
        <div class="bg-surface-container-lowest rounded-2xl p-space-md shadow-sm hover:shadow-md transition-shadow flex flex-col justify-between relative overflow-hidden">
          <div>
            <div class="flex items-start justify-between gap-2 mb-3">
              <div class="flex items-center gap-space-sm min-w-0">
                <div class="w-11 h-11 rounded-xl ${iconBox} flex items-center justify-center shrink-0">
                  <span class="material-symbols-outlined text-[24px]">${iconName}</span>
                </div>
                <div class="min-w-0">
                  <h3 class="font-headline-sm text-headline-sm text-primary leading-tight truncate">${DuitKu.escapeHtml(b.title)}</h3>
                  <span class="font-body-sm text-body-sm text-on-surface-variant block truncate">${DuitKu.escapeHtml(b.subtitle)}</span>
                </div>
              </div>
              <div class="shrink-0">${badge}</div>
            </div>

            <div class="grid grid-cols-3 gap-2 ${figBg} rounded-xl p-2.5 my-3 tabular-nums">
              <div>
                <span class="font-label-sm text-label-sm text-on-surface-variant block">${b.isSavingsGoal ? "Target" : "Limit"}</span>
                <span class="font-label-md text-label-md text-primary font-bold">${DuitKu.formatRupiah(bLimit)}</span>
              </div>
              <div>
                <span class="font-label-sm text-label-sm text-on-surface-variant block">${b.isSavingsGoal ? "Terkumpul" : "Terpakai"}</span>
                <span class="font-label-md text-label-md ${isWarn ? "text-error" : "text-primary"} font-bold">${DuitKu.formatRupiah(bSpent)}</span>
              </div>
              <div>
                <span class="font-label-sm text-label-sm text-on-surface-variant block">${b.isSavingsGoal ? "Status" : "Sisa"}</span>
                <span class="font-label-md text-label-md ${isWarn ? "text-error" : "text-secondary"} font-bold">${b.isSavingsGoal ? `${b.pct}%` : DuitKu.formatRupiah(Math.max(0, bRem))}</span>
              </div>
            </div>

            <div class="space-y-1.5 my-3">
              <div class="flex justify-between font-label-sm text-label-sm tabular-nums">
                <span class="${isWarn ? "text-error font-bold" : "text-on-surface-variant font-medium"}">${b.isSavingsGoal ? "Tercapai" : "Terpakai"} ${b.pct}%</span>
                <span class="${isWarn ? "text-error font-bold" : "text-primary font-semibold"}">${b.isSavingsGoal ? "Tabungan Aktif" : `Sisa ${Math.max(0, 100 - b.pct)}%`}</span>
              </div>
              <div class="w-full h-2.5 bg-surface-container-highest rounded-full overflow-hidden">
                <div class="h-full ${barColor} rounded-full transition-all duration-500" style="width: ${Math.min(100, b.pct)}%;"></div>
              </div>
            </div>
          </div>

          <div class="pt-3 flex items-center justify-between border-t border-surface-container/60">
            <a href="transaksi.html?cat=${encodeURIComponent(b.category)}" class="${isWarn ? "text-error" : "text-secondary"} hover:text-primary font-label-md text-label-md flex items-center gap-1 font-semibold transition-colors">
              <span class="material-symbols-outlined text-[16px]">receipt_long</span>
              <span>${b.isSavingsGoal ? "Dana Tabungan" : `${b.txCount} Transaksi`}</span>
            </a>
            <div class="flex items-center gap-1">
              <button data-edit-budget="${DuitKu.escapeHtml(b.id)}" class="w-8 h-8 rounded-lg bg-surface-container-low hover:bg-surface-container flex items-center justify-center text-on-surface-variant hover:text-primary transition-all" title="Ubah Anggaran" type="button">
                <span class="material-symbols-outlined text-[16px]">edit</span>
              </button>
              <a href="tambah-transaksi.html?cat=${encodeURIComponent(b.category)}" class="w-8 h-8 rounded-lg bg-secondary-container hover:bg-secondary-fixed flex items-center justify-center text-primary transition-all" title="Catat Transaksi">
                <span class="material-symbols-outlined text-[16px]">add</span>
              </a>
            </div>
          </div>
        </div>`;
      })
      .join("");
  }

  function openBudgetModal(budgetId = null) {
    editingBudgetId = budgetId;
    const modal = document.getElementById("modal-budget");
    const budgetForm = document.getElementById("budget-form");
    const titleEl = document.getElementById("modal-budget-title");
    const nameInput = document.getElementById("budget-name-input");
    const limitInput = document.getElementById("budget-limit-input");
    const baseSpentInput = document.getElementById("budget-base-spent-input");
    const iconInput = document.getElementById("budget-icon-input");
    const ruleInput = document.getElementById("budget-rule-input");
    const delBtn = document.getElementById("budget-delete-btn");

    DuitKu.form.clearAllErrors(budgetForm);

    if (budgetId) {
      const state = DuitKu.loadState();
      const b = state.budgets.find((item) => item.id === budgetId);
      if (b) {
        titleEl.textContent = "Ubah Batas Anggaran";
        nameInput.value = b.title;
        limitInput.value = b.limit;
        baseSpentInput.value = b.baseSpent || 0;
        iconInput.value = b.icon || "restaurant";
        ruleInput.value = b.ruleGroup || (b.isSavingsGoal ? "20% Tabungan & Investasi" : "50% Kebutuhan Pokok");
        delBtn.classList.remove("hidden");
      }
    } else {
      titleEl.textContent = "Buat Anggaran Baru";
      nameInput.value = "";
      limitInput.value = "";
      baseSpentInput.value = "0";
      iconInput.value = "restaurant";
      ruleInput.value = "50% Kebutuhan Pokok";
      delBtn.classList.add("hidden");
    }

    toggleSavingsInput();
    modal.classList.remove("hidden");
    modal.classList.add("flex");
    nameInput.focus();
  }

  function closeBudgetModal() {
    editingBudgetId = null;
    const modal = document.getElementById("modal-budget");
    modal.classList.add("hidden");
    modal.classList.remove("flex");
  }

  async function saveBudgetModal() {
    const budgetForm = document.getElementById("budget-form");
    const nameInput = document.getElementById("budget-name-input");
    const limitInput = document.getElementById("budget-limit-input");
    const baseSpentInput = document.getElementById("budget-base-spent-input");
    const icon = document.getElementById("budget-icon-input").value;
    const ruleGroup = document.getElementById("budget-rule-input").value;
    const saveBtn = document.getElementById("budget-save-btn");

    DuitKu.form.clearAllErrors(budgetForm);

    const name = nameInput.value.trim();
    const limit = parseInt(limitInput.value, 10);
    const baseSpent = parseInt(baseSpentInput.value || "0", 10) || 0;
    const isSavingsGoal = ruleGroup.includes("20%");

    let hasError = false;
    if (!name) {
      DuitKu.form.setFieldError(nameInput, "Nama kategori anggaran wajib diisi.");
      hasError = true;
    }
    if (!limit || limit <= 0) {
      DuitKu.form.setFieldError(limitInput, "Masukkan batas anggaran lebih dari Rp 0.");
      hasError = true;
    }
    if (baseSpent < 0) {
      DuitKu.form.setFieldError(baseSpentInput, "Dana awal tidak boleh negatif.");
      hasError = true;
    }

    if (hasError) {
      DuitKu.showToast("Mohon lengkapi kolom anggaran yang ditandai merah.", "warning");
      return;
    }

    DuitKu.form.setButtonLoading(saveBtn, true, "Menyimpan...");
    try {
      if (editingBudgetId) {
        const state = DuitKu.loadState();
        const cur = state.budgets.find((b) => b.id === editingBudgetId);
        await DuitKu.api.updateBudget(editingBudgetId, {
          title: name,
          category: cur ? cur.category : name,
          limit,
          baseSpent: isSavingsGoal ? baseSpent : cur ? cur.baseSpent : 0,
          icon,
          ruleGroup,
          subtitle: ruleGroup,
          isSavingsGoal
        });
        DuitKu.showToast(`Anggaran "${name}" berhasil diperbarui!`, "success");
      } else {
        await DuitKu.api.addBudget({
          category: name,
          title: name,
          subtitle: ruleGroup,
          limit,
          baseSpent: isSavingsGoal ? baseSpent : 0,
          icon,
          ruleGroup,
          isSavingsGoal
        });
        DuitKu.showToast(`Anggaran "${name}" berhasil ditambahkan!`, "success");
      }
      closeBudgetModal();
      renderBudgetPage();
    } catch (err) {
      DuitKu.form.applyApiErrors(
        { title: "budget-name-input", limit: "budget-limit-input", baseSpent: "budget-base-spent-input" },
        err.fields
      );
      DuitKu.showToast(err.message || "Gagal menyimpan anggaran.", "error");
    } finally {
      DuitKu.form.setButtonLoading(saveBtn, false);
    }
  }

  async function deleteCurrentBudget() {
    if (!editingBudgetId) return;
    const delBtn = document.getElementById("budget-delete-btn");
    DuitKu.form.setButtonLoading(delBtn, true, "Hapus...");
    try {
      await DuitKu.api.deleteBudget(editingBudgetId);
      closeBudgetModal();
      renderBudgetPage();
      DuitKu.showToast("Pos anggaran berhasil dihapus.", "info");
    } catch (err) {
      DuitKu.showToast(err.message || "Gagal menghapus anggaran.", "error");
    } finally {
      DuitKu.form.setButtonLoading(delBtn, false);
    }
  }

  window.addEventListener("duitku:state-updated", renderBudgetPage);

  document.addEventListener("DOMContentLoaded", () => {
    DuitKu.renderAppShell({ activePage: "anggaran", pageTitle: "Anggaran & Batas" });

    const budgetForm = document.getElementById("budget-form");
    DuitKu.form.bindAutoClear(budgetForm);

    document.getElementById("btn-open-budget-modal")?.addEventListener("click", () => openBudgetModal(null));
    document.querySelectorAll("[data-budget-close]").forEach((b) => b.addEventListener("click", closeBudgetModal));

    const modal = document.getElementById("modal-budget");
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeBudgetModal();
    });

    document.addEventListener("click", (e) => {
      const editBtn = e.target.closest("[data-edit-budget]");
      if (editBtn) {
        openBudgetModal(editBtn.getAttribute("data-edit-budget"));
        return;
      }
      const newBtn = e.target.closest("[data-open-budget-new]");
      if (newBtn) {
        openBudgetModal(null);
      }
    });

    document.getElementById("budget-rule-input").addEventListener("change", toggleSavingsInput);
    budgetForm.addEventListener("submit", (e) => {
      e.preventDefault();
      saveBudgetModal();
    });
    document.getElementById("budget-delete-btn").addEventListener("click", deleteCurrentBudget);

    document.querySelectorAll(".budget-period-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".budget-period-btn").forEach((b) => {
          b.className = "budget-period-btn px-3 py-1.5 rounded-full font-label-md text-label-md text-center justify-center text-on-surface-variant hover:text-on-surface transition-all";
        });
        btn.className = "budget-period-btn px-3 py-1.5 rounded-full font-label-md text-label-md text-center justify-center bg-surface-container-lowest text-primary shadow-sm font-bold transition-all";
        periodScale = parseFloat(btn.getAttribute("data-scale") || "1") || 1;
        renderBudgetPage();
        DuitKu.showToast(`Menampilkan proyeksi anggaran ${btn.textContent}.`, "info");
      });
    });

    document.getElementById("budget-sort-select").addEventListener("change", renderBudgetPage);
    document.getElementById("btn-apply-saving-tip")?.addEventListener("click", () => openBudgetModal(null));

    renderBudgetPage();
  });
})();
