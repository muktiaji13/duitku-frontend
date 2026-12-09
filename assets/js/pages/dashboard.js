(function () {
  let currentQuickType = "expense";
  let currentChartMode = "month";
  let cashflowChart = null;
  let donutChart = null;

  function renderDashboard() {
    const state = DuitKu.loadState();
    const summary = DuitKu.computeSummary(state);

    const greetingEl = document.getElementById("greeting-heading");
    if (greetingEl) {
      greetingEl.textContent = `${DuitKu.getTimeGreeting()}, ${state.user.shortName || "Pengguna"}!`;
    }

    const subEl = document.getElementById("greeting-subtitle");
    if (subEl) {
      subEl.textContent = `Ringkasan arus kas dan kesehatan finansialmu periode ${DuitKu.getCurrentMonthYearID()}.`;
    }

    const statusBadgeText = document.getElementById("dashboard-health-badge");
    if (statusBadgeText) {
      statusBadgeText.textContent =
        summary.totalBudgetLimit > 0 && summary.budgetUsagePct >= 90
          ? "Perlu Perhatian"
          : "Aman & Terkendali";
    }

    document.getElementById("display-total-balance").textContent = DuitKu.formatRupiah(summary.totalBalance, false);
    document.getElementById("display-total-income").textContent = DuitKu.formatRupiah(summary.totalIncome, false);
    document.getElementById("display-total-expense").textContent = DuitKu.formatRupiah(summary.totalExpense, false);

    const balanceTrendEl = document.getElementById("display-balance-trend");
    if (balanceTrendEl) {
      balanceTrendEl.textContent = `${state.transactions.length} transaksi tercatat`;
    }

    const walletsEl = document.getElementById("display-wallets-count");
    if (walletsEl) {
      walletsEl.textContent =
        state.user.walletsConnected > 0
          ? `${state.user.walletsConnected} Dompet Digunakan`
          : "Belum ada dompet";
    }

    const incomeTarget = Number(state.user.monthlyIncomeTarget) || 0;
    const targetLabelEl = document.getElementById("income-target-label");
    if (incomeTarget > 0) {
      const incPct = Math.min(100, Math.round((summary.totalIncome / incomeTarget) * 100));
      if (targetLabelEl) targetLabelEl.textContent = `Target Bulanan (${DuitKu.formatRupiah(incomeTarget)})`;
      document.getElementById("income-progress-pct").textContent = `${incPct}%`;
      document.getElementById("income-progress-bar").style.width = `${incPct}%`;
    } else {
      if (targetLabelEl) targetLabelEl.textContent = "Target pemasukan belum diatur";
      document.getElementById("income-progress-pct").textContent = "-";
      document.getElementById("income-progress-bar").style.width = "0%";
    }

    if (summary.totalBudgetLimit > 0) {
      document.getElementById("expense-quota-label").textContent = `${summary.budgetUsagePct}% dari batas anggaran`;
      document.getElementById("expense-quota-remaining").textContent = `Sisa ${DuitKu.formatRupiah(summary.budgetRemaining)}`;
    } else {
      document.getElementById("expense-quota-label").textContent = "Batas anggaran belum diatur";
      document.getElementById("expense-quota-remaining").textContent = "Atur di Anggaran";
    }

    document.getElementById("widget-budget-pct").textContent = `${summary.budgetUsagePct}% Terpakai`;
    document.getElementById("widget-budget-bar").style.width = `${Math.min(100, summary.budgetUsagePct)}%`;
    document.getElementById("widget-budget-spent").textContent = `Terpakai: ${DuitKu.formatRupiah(summary.totalBudgetSpent)}`;
    document.getElementById("widget-budget-rem").textContent = `Sisa: ${DuitKu.formatRupiah(summary.budgetRemaining)}`;

    const donutPeriodEl = document.getElementById("donut-period-badge");
    if (donutPeriodEl) {
      donutPeriodEl.textContent = DuitKu.getCurrentMonthYearID();
    }

    const coachEl = document.getElementById("coach-message");
    const coachSubEl = document.getElementById("coach-submessage");
    if (coachEl && coachSubEl) {
      const warnCat = summary.budgetsWithStats
        .filter((b) => !b.isSavingsGoal && b.pct >= 80)
        .sort((a, b) => b.pct - a.pct)[0];

      if (state.transactions.length === 0) {
        coachEl.innerHTML = `Belum ada catatan keuangan. Gunakan tombol <strong>+ Pemasukan</strong> atau <strong>- Pengeluaran</strong> untuk mulai mencatat.`;
        coachSubEl.textContent = "Semua catatan pemasukan dan pengeluaranmu tersimpan otomatis dengan aman.";
      } else if (warnCat) {
        coachEl.innerHTML = `Pos <strong>${DuitKu.escapeHtml(warnCat.title)}</strong> sudah mencapai <span class="font-bold text-error">${warnCat.pct}%</span> dari batas anggaran.`;
        coachSubEl.textContent = `Sisa kuota kategori ini ${DuitKu.formatRupiah(Math.max(0, warnCat.remaining))}. Prioritaskan pengeluaran esensial.`;
      } else {
        coachEl.innerHTML = `Saldo bersih saat ini <span class="font-bold text-secondary">${DuitKu.formatRupiah(summary.totalBalance)}</span>.`;
        coachSubEl.textContent =
          summary.totalBudgetLimit > 0
            ? `Pemakaian anggaran ${summary.budgetUsagePct}% dengan sisa kuota aman ${DuitKu.formatRupiah(summary.budgetRemaining)}.`
            : "Tambahkan batas anggaran per kategori di halaman Anggaran agar arus kas makin terukur.";
      }
    }

    renderRecentTransactions(state.transactions);
    renderDonutBreakdown(state.transactions);
    initCashflowChart(currentChartMode);
  }

  function renderRecentTransactions(transactions) {
    const mobileEl = document.getElementById("recent-tx-mobile");
    const desktopEl = document.getElementById("recent-tx-desktop");
    const list = transactions.slice(0, 5);

    if (list.length === 0) {
      mobileEl.innerHTML = `
        <div class="py-8 text-center text-on-surface-variant font-body-sm text-body-sm">
          Belum ada transaksi tercatat. Klik <strong>+ Masuk</strong> atau <strong>- Keluar</strong> untuk menambahkan.
        </div>`;
      desktopEl.innerHTML = `
        <tr>
          <td colspan="5" class="py-8 text-center text-on-surface-variant font-body-sm text-body-sm">
            Belum ada transaksi tercatat. Klik <strong>+ Pemasukan</strong> atau <strong>- Pengeluaran</strong> di atas untuk mulai mencatat.
          </td>
        </tr>`;
      return;
    }

    mobileEl.innerHTML = list
      .map((tx) => {
        const isIncome = tx.type === "income";
        const sign = isIncome ? "+Rp" : "-Rp";
        const amountCls = isIncome ? "text-secondary font-bold" : "text-on-surface font-semibold";
        const iconBg = isIncome ? "bg-secondary-container text-on-secondary-container" : "bg-surface-container text-primary";
        const iconName = DuitKu.safeIconName(tx.icon || DuitKu.getCategoryIcon(tx.category, tx.type));
        return `
        <div class="flex items-center justify-between p-3 bg-surface-container-low/50 rounded-xl hover:bg-surface-container-low transition-colors">
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-10 h-10 rounded-full ${iconBg} flex items-center justify-center shrink-0">
              <span class="material-symbols-outlined text-[20px]">${iconName}</span>
            </div>
            <div class="min-w-0">
              <p class="font-headline-sm text-headline-sm text-on-surface truncate">${DuitKu.escapeHtml(tx.title)}</p>
              <p class="font-label-sm text-label-sm text-on-surface-variant truncate">${DuitKu.formatDateID(tx.date)} • ${DuitKu.escapeHtml(tx.category)}</p>
            </div>
          </div>
          <span class="font-numeric-md text-numeric-md tabular-nums shrink-0 ml-2 ${amountCls}">${sign}${DuitKu.formatRupiah(tx.amount, false)}</span>
        </div>`;
      })
      .join("");

    desktopEl.innerHTML = list
      .map((tx) => {
        const isIncome = tx.type === "income";
        const sign = isIncome ? "+Rp " : "-Rp ";
        const amountCls = isIncome ? "text-secondary font-bold" : "text-on-surface font-semibold";
        const iconBg = isIncome ? "bg-secondary-container text-primary" : "bg-surface-container-highest text-primary";
        const badgeCls = isIncome ? "bg-secondary-container text-on-secondary-container" : "bg-surface-container-high text-on-surface-variant";
        const iconName = DuitKu.safeIconName(tx.icon || DuitKu.getCategoryIcon(tx.category, tx.type));
        return `
        <tr class="hover:bg-surface-container-low/50 transition-colors">
          <td class="py-3.5 px-4">
            <div class="flex items-center gap-3">
              <div class="w-9 h-9 rounded-xl ${iconBg} flex items-center justify-center shrink-0">
                <span class="material-symbols-outlined text-[18px]">${iconName}</span>
              </div>
              <div class="min-w-0">
                <p class="font-headline-sm text-headline-sm text-primary truncate">${DuitKu.escapeHtml(tx.title)}</p>
                <p class="font-body-sm text-body-sm text-on-surface-variant truncate">${DuitKu.escapeHtml(tx.wallet || tx.merchant || "-")}</p>
              </div>
            </div>
          </td>
          <td class="py-3.5 px-4">
            <span class="inline-flex items-center px-2.5 py-0.5 rounded-full ${badgeCls} font-label-sm text-label-sm font-medium">${DuitKu.escapeHtml(tx.category)}</span>
          </td>
          <td class="py-3.5 px-4 font-body-sm text-body-sm text-on-surface-variant whitespace-nowrap">${DuitKu.formatDateID(tx.date)}, ${DuitKu.escapeHtml(tx.time || "12:00")}</td>
          <td class="py-3.5 px-4">
            <span class="inline-flex items-center gap-1 font-label-sm text-label-sm text-secondary font-medium">
              <span class="w-1.5 h-1.5 rounded-full bg-secondary"></span> Tersimpan
            </span>
          </td>
          <td class="py-3.5 px-4 text-right font-numeric-md text-numeric-md tabular-nums whitespace-nowrap ${amountCls}">${sign}${DuitKu.formatRupiah(tx.amount, false)}</td>
        </tr>`;
      })
      .join("");
  }

  function initCashflowChart(mode) {
    currentChartMode = mode;
    const ctx = document.getElementById("cashflowChart");
    if (!ctx || typeof Chart === "undefined") return;
    if (cashflowChart) cashflowChart.destroy();

    const state = DuitKu.loadState();
    const series = DuitKu.computeCashflowSeries(state.transactions, mode === "week" ? "week" : "month");

    cashflowChart = new Chart(ctx, {
      type: "bar",
      data: {
        labels: series.labels,
        datasets: [
          {
            label: "Pemasukan",
            data: series.income,
            backgroundColor: "#163d32",
            borderRadius: 6,
            maxBarThickness: 22
          },
          {
            label: "Pengeluaran",
            data: series.expense,
            backgroundColor: "#b3f0ca",
            borderRadius: 6,
            maxBarThickness: 22
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (c) => ` ${c.dataset.label}: ${DuitKu.formatRupiah(c.raw)}`
            }
          }
        },
        scales: {
          x: { grid: { display: false }, ticks: { color: "#414845", font: { family: "Plus Jakarta Sans", size: 12 } } },
          y: {
            beginAtZero: true,
            grid: { color: "rgba(22, 61, 50, 0.06)" },
            ticks: {
              color: "#717975",
              font: { family: "Plus Jakarta Sans", size: 11 },
              callback: (v) => (v >= 1000000 ? `${v / 1000000}jt` : v >= 1000 ? `${v / 1000}rb` : v)
            }
          }
        }
      }
    });
  }

  function renderDonutBreakdown(transactions) {
    const totals = {};
    transactions
      .filter((t) => t.type === "expense")
      .forEach((t) => {
        totals[t.category] = (totals[t.category] || 0) + Number(t.amount);
      });

    const entries = Object.entries(totals).sort((a, b) => b[1] - a[1]);
    const sum = entries.reduce((acc, [, v]) => acc + v, 0);
    const colors = ["#163d32", "#30694b", "#98d4af", "#b3f0ca", "#c1c8c4"];

    document.getElementById("donut-total-label").textContent = DuitKu.formatRupiah(sum);
    document.getElementById("donut-cat-count").textContent = `${entries.length} Kategori`;

    document.getElementById("donut-legend").innerHTML =
      entries.length === 0
        ? '<p class="text-center font-body-sm text-body-sm text-on-surface-variant py-2">Belum ada pengeluaran tercatat.</p>'
        : entries
            .slice(0, 5)
            .map(([cat, val], i) => {
              const pct = sum > 0 ? Math.round((val / sum) * 100) : 0;
              return `
              <div class="flex items-center justify-between font-label-md text-label-md">
                <div class="flex items-center gap-2 min-w-0">
                  <span class="w-3 h-3 rounded-full shrink-0" style="background:${colors[i % colors.length]}"></span>
                  <span class="text-on-surface truncate">${DuitKu.escapeHtml(cat)}</span>
                </div>
                <span class="font-bold text-primary tabular-nums shrink-0">${pct}% <span class="text-on-surface-variant font-normal">(${DuitKu.formatRupiah(val)})</span></span>
              </div>`;
            })
            .join("");

    const ctx = document.getElementById("expenseDonutChart");
    if (!ctx || typeof Chart === "undefined") return;
    if (donutChart) donutChart.destroy();
    donutChart = new Chart(ctx, {
      type: "doughnut",
      data: {
        labels: entries.length ? entries.map(([c]) => c) : ["Belum ada data"],
        datasets: [
          {
            data: entries.length ? entries.map(([, v]) => v) : [1],
            backgroundColor: entries.length ? entries.map((_, i) => colors[i % colors.length]) : ["#e1f9ef"],
            borderWidth: 0,
            hoverOffset: entries.length ? 4 : 0
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "72%",
        plugins: {
          legend: { display: false },
          tooltip: {
            enabled: entries.length > 0,
            callbacks: {
              label: (c) => ` ${c.label}: ${DuitKu.formatRupiah(c.raw)}`
            }
          }
        }
      }
    });
  }

  function switchChartMode(mode) {
    const desktopMonth = document.getElementById("period-btn-month");
    const desktopWeek = document.getElementById("period-btn-week");
    const mobMonth = document.getElementById("mobile-chart-month");
    const mobWeek = document.getElementById("mobile-chart-week");

    const active = "px-3 py-1 font-label-sm text-label-sm rounded-md bg-primary-container text-on-primary font-semibold transition-all";
    const inactive = "px-3 py-1 font-label-sm text-label-sm rounded-md text-on-surface-variant hover:text-on-surface transition-all";

    if (desktopMonth && desktopWeek) {
      desktopMonth.className = mode === "month" ? active : inactive;
      desktopWeek.className = mode === "week" ? active : inactive;
    }
    if (mobMonth && mobWeek) {
      mobMonth.className =
        mode === "month"
          ? "px-2.5 py-1 rounded-md font-label-sm text-label-sm font-semibold bg-primary-container text-on-primary shadow-sm"
          : "px-2.5 py-1 rounded-md font-label-sm text-label-sm font-semibold text-on-surface-variant";
      mobWeek.className =
        mode === "week"
          ? "px-2.5 py-1 rounded-md font-label-sm text-label-sm font-semibold bg-primary-container text-on-primary shadow-sm"
          : "px-2.5 py-1 rounded-md font-label-sm text-label-sm font-semibold text-on-surface-variant";
    }
    initCashflowChart(mode);
  }

  function openQuickModal(type) {
    currentQuickType = type;
    const modal = document.getElementById("quick-modal");
    const quickForm = document.getElementById("quick-form");
    const title = document.getElementById("quick-modal-title");
    const catSelect = document.getElementById("quick-category");
    const fullLink = document.getElementById("quick-full-form-link");

    DuitKu.form.clearAllErrors(quickForm);
    title.textContent = type === "income" ? "Catat Pemasukan Cepat" : "Catat Pengeluaran Cepat";
    if (fullLink) fullLink.href = `tambah-transaksi.html?type=${type}`;

    const state = DuitKu.loadState();
    const budgetCats = state.budgets.filter((b) => !b.isSavingsGoal).map((b) => b.category);
    const defaultExp = Array.from(
      new Set([...budgetCats, "Makanan & Minuman", "Transportasi", "Tagihan & Utilitas", "Belanja", "Hiburan", "Kesehatan", "Lainnya"])
    );
    const cats = type === "income" ? ["Gaji", "Bisnis / Usaha", "Freelance", "Investasi", "Bonus / Hadiah", "Lainnya"] : defaultExp;
    catSelect.innerHTML = cats.map((c) => `<option value="${DuitKu.escapeHtml(c)}">${DuitKu.escapeHtml(c)}</option>`).join("");

    modal.classList.remove("hidden");
    modal.classList.add("flex");
    document.getElementById("quick-title").focus();
  }

  function closeQuickModal() {
    const modal = document.getElementById("quick-modal");
    const quickForm = document.getElementById("quick-form");
    DuitKu.form.clearAllErrors(quickForm);
    modal.classList.add("hidden");
    modal.classList.remove("flex");
    document.getElementById("quick-title").value = "";
    document.getElementById("quick-amount").value = "";
  }

  async function saveQuickTransaction() {
    const quickForm = document.getElementById("quick-form");
    const titleInput = document.getElementById("quick-title");
    const amountInput = document.getElementById("quick-amount");
    const category = document.getElementById("quick-category").value;
    const wallet = document.getElementById("quick-wallet").value;
    const saveBtn = document.getElementById("quick-save-btn");

    DuitKu.form.clearAllErrors(quickForm);
    const title = titleInput.value.trim();
    const amount = parseInt(amountInput.value, 10);
    let hasError = false;

    if (!title) {
      DuitKu.form.setFieldError(titleInput, "Nama transaksi wajib diisi.");
      hasError = true;
    }
    if (!amount || amount <= 0) {
      DuitKu.form.setFieldError(amountInput, "Masukkan nominal lebih dari Rp 0.");
      hasError = true;
    }
    if (hasError) {
      DuitKu.showToast("Lengkapi nama dan nominal transaksi.", "warning");
      return;
    }

    DuitKu.form.setButtonLoading(saveBtn, true, "Menyimpan...");
    try {
      const now = new Date();
      const res = await DuitKu.api.addTransaction({
        title,
        merchant: wallet,
        category,
        type: currentQuickType,
        amount,
        wallet,
        date: DuitKu.localDateISO(now),
        time: now.toTimeString().slice(0, 5),
        icon: DuitKu.getCategoryIcon(category, currentQuickType)
      });
      closeQuickModal();
      renderDashboard();
      if (res.queuedOffline) {
        DuitKu.showToast(`"${title}" disimpan di antrean lokal & akan diunggah otomatis saat online.`, "info");
      } else {
        DuitKu.showToast(`Transaksi "${title}" berhasil disimpan!`, "success");
      }
    } catch (err) {
      DuitKu.form.applyApiErrors({ title: "quick-title", amount: "quick-amount" }, err.fields);
      DuitKu.showToast(err.message || "Gagal menyimpan transaksi.", "error");
    } finally {
      DuitKu.form.setButtonLoading(saveBtn, false);
    }
  }

  window.addEventListener("duitku:state-updated", renderDashboard);

  document.addEventListener("DOMContentLoaded", () => {
    DuitKu.renderAppShell({ activePage: "dashboard", pageTitle: "Beranda" });

    const quickForm = document.getElementById("quick-form");
    DuitKu.form.bindAutoClear(quickForm);

    document.querySelectorAll("[data-quick-open]").forEach((btn) => {
      btn.addEventListener("click", () => openQuickModal(btn.getAttribute("data-quick-open")));
    });
    document.querySelectorAll("[data-quick-close]").forEach((btn) => {
      btn.addEventListener("click", closeQuickModal);
    });

    const quickModal = document.getElementById("quick-modal");
    quickModal.addEventListener("click", (e) => {
      if (e.target === quickModal) closeQuickModal();
    });

    quickForm.addEventListener("submit", (e) => {
      e.preventDefault();
      saveQuickTransaction();
    });

    document.getElementById("period-btn-month")?.addEventListener("click", () => switchChartMode("month"));
    document.getElementById("period-btn-week")?.addEventListener("click", () => switchChartMode("week"));
    document.getElementById("mobile-chart-month")?.addEventListener("click", () => switchChartMode("month"));
    document.getElementById("mobile-chart-week")?.addEventListener("click", () => switchChartMode("week"));

    document.getElementById("btn-export-dashboard-csv")?.addEventListener("click", async () => {
      const state = DuitKu.loadState();
      if (!state.transactions.length) {
        DuitKu.showToast("Belum ada transaksi untuk diekspor.", "info");
        return;
      }
      try {
        const res = await DuitKu.downloadTransactionsCsv(state.transactions, "DuitKu_Laporan");
        DuitKu.showToast(
          res?.method === "cordova_downloads"
            ? `Laporan CSV tersimpan di HP: ${res.displayPath}`
            : "Laporan CSV berhasil diunduh.",
          "success",
          4500
        );
      } catch (err) {
        DuitKu.showToast(err?.message || "Gagal menyimpan laporan CSV.", "error");
      }
    });

    document.getElementById("coach-dismiss-btn")?.addEventListener("click", () => {
      DuitKu.showToast("Pengingat disimpan untuk evaluasi berikutnya.", "info");
    });
    document.getElementById("coach-action-btn")?.addEventListener("click", () => {
      location.href = "anggaran.html";
    });

    renderDashboard();
  });
})();
