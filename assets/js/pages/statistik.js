(function () {
  let barChart = null;
  let donutChart = null;
  let activePeriod = "this_month";

  function getPeriodTransactions(transactions, period) {
    const now = new Date();
    if (period === "week") {
      const currentDay = now.getDay();
      const diffToMonday = currentDay === 0 ? -6 : 1 - currentDay;
      const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diffToMonday);
      const minISO = DuitKu.localDateISO(monday);
      return transactions.filter((t) => String(t.date || "").slice(0, 10) >= minISO);
    }
    if (period === "last_3_months") {
      const d = new Date(now.getFullYear(), now.getMonth() - 2, 1);
      const minISO = DuitKu.localDateISO(d);
      return transactions.filter((t) => String(t.date || "").slice(0, 10) >= minISO);
    }
    if (period === "year") {
      const yr = String(now.getFullYear());
      return transactions.filter((t) => String(t.date || "").startsWith(yr));
    }
    const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const monthTx = transactions.filter((t) => String(t.date || "").startsWith(ym));
    return monthTx.length > 0 ? monthTx : transactions;
  }

  function getLiveCategoryData(transactions) {
    const totals = {};
    transactions
      .filter((t) => t.type === "expense")
      .forEach((t) => {
        totals[t.category] = (totals[t.category] || 0) + Number(t.amount);
      });
    return Object.entries(totals).sort((a, b) => b[1] - a[1]);
  }

  function renderHabitAndInsights(state, summary) {
    const habitContainer = document.getElementById("habit-cards-list");
    const insightContainer = document.getElementById("smart-insights-list");
    const expBudgets = summary.budgetsWithStats.filter((b) => !b.isSavingsGoal).slice(0, 3);

    if (expBudgets.length === 0) {
      habitContainer.innerHTML = `
        <div class="bg-surface-container-low/50 rounded-xl p-space-md text-center">
          <p class="font-body-sm text-body-sm text-on-surface-variant">Belum ada pos anggaran dibuat.</p>
          <a href="anggaran.html" class="inline-flex items-center gap-1 mt-2 font-label-md text-label-md text-secondary font-bold hover:underline">
            Buat Pos Anggaran →
          </a>
        </div>`;
    } else {
      habitContainer.innerHTML = expBudgets
        .map((b) => {
          const isHigh = b.pct >= 85;
          const badgeCls = isHigh
            ? "text-on-error-container bg-error-container"
            : "text-secondary bg-secondary-container";
          const badgeText = isHigh ? `${b.pct}% Kuota` : "Terkendali";
          const barCls = isHigh ? "bg-error" : "bg-secondary";
          const iconName = DuitKu.safeIconName(b.icon, "pie_chart");
          return `
          <div class="bg-surface-container-low/50 rounded-xl p-space-md">
            <div class="flex items-center justify-between mb-2">
              <div class="flex items-center gap-2">
                <div class="w-7 h-7 rounded-md bg-secondary-container flex items-center justify-center text-primary">
                  <span class="material-symbols-outlined text-[16px]">${iconName}</span>
                </div>
                <span class="font-headline-sm text-headline-sm text-primary">${DuitKu.escapeHtml(b.title)}</span>
              </div>
              <span class="inline-flex items-center font-label-sm text-label-sm font-bold px-2.5 py-0.5 rounded-full ${badgeCls}">
                ${badgeText}
              </span>
            </div>
            <p class="font-body-sm text-body-sm text-on-surface-variant mb-2.5">${DuitKu.escapeHtml(b.subtitle || b.ruleGroup)} • ${b.txCount} transaksi tercatat.</p>
            <div class="w-full bg-surface-container rounded-full h-2 overflow-hidden">
              <div class="${barCls} h-full rounded-full transition-all duration-500" style="width: ${Math.min(100, b.pct)}%"></div>
            </div>
            <div class="flex justify-between font-label-sm text-label-sm text-on-surface-variant mt-1.5 tabular-nums">
              <span>Realisasi: ${DuitKu.formatRupiah(b.spent)}</span>
              <span>Batas Maks: ${DuitKu.formatRupiah(b.limit)}</span>
            </div>
          </div>`;
        })
        .join("");
    }

    const warnBudget = summary.budgetsWithStats
      .filter((b) => !b.isSavingsGoal && b.pct >= 80)
      .sort((a, b) => b.pct - a.pct)[0];
    const savingsBudget = summary.budgetsWithStats.find((b) => b.isSavingsGoal);
    const savingsRatioNum =
      summary.totalIncome > 0
        ? Math.max(0, Math.round(((summary.totalIncome - summary.totalExpense) / summary.totalIncome) * 100))
        : 0;

    const firstCard = warnBudget
      ? `<div class="bg-error-container/40 rounded-xl p-space-md flex gap-space-md items-start">
          <div class="w-10 h-10 rounded-xl bg-error/15 flex items-center justify-center text-error shrink-0">
            <span class="material-symbols-outlined text-[22px]">warning</span>
          </div>
          <div class="flex-1 min-w-0">
            <div class="flex items-center justify-between gap-2">
              <h3 class="font-headline-sm text-headline-sm text-primary">Peringatan ${DuitKu.escapeHtml(warnBudget.title)}</h3>
              <span class="font-label-sm text-label-sm bg-error/20 text-on-error-container font-bold px-2 py-0.5 rounded shrink-0">${warnBudget.pct}% Terpakai</span>
            </div>
            <p class="font-body-sm text-body-sm text-on-surface-variant mt-1">
              Sisa kuota tinggal <strong class="text-primary">${DuitKu.formatRupiah(Math.max(0, warnBudget.remaining))}</strong> dari batas ${DuitKu.formatRupiah(warnBudget.limit)}.
            </p>
            <div class="w-full bg-surface-container rounded-full h-1.5 mt-2.5 overflow-hidden">
              <div class="bg-error h-full rounded-full" style="width: ${Math.min(100, warnBudget.pct)}%"></div>
            </div>
          </div>
        </div>`
      : `<div class="bg-surface-container-low rounded-xl p-space-md flex gap-space-md items-start">
          <div class="w-10 h-10 rounded-xl bg-secondary-container flex items-center justify-center text-secondary shrink-0">
            <span class="material-symbols-outlined text-[22px]">verified</span>
          </div>
          <div class="flex-1 min-w-0">
            <div class="flex items-center justify-between gap-2">
              <h3 class="font-headline-sm text-headline-sm text-primary">Status Anggaran Sehat</h3>
              <span class="font-label-sm text-label-sm bg-secondary-container text-primary font-bold px-2 py-0.5 rounded shrink-0">Aman</span>
            </div>
            <p class="font-body-sm text-body-sm text-on-surface-variant mt-1">
              ${
                summary.totalBudgetLimit > 0
                  ? `Seluruh pos pengeluaran berada dalam batas aman dengan sisa kuota total <strong class="text-primary">${DuitKu.formatRupiah(summary.budgetRemaining)}</strong>.`
                  : "Belum ada pos anggaran yang melampaui kuota. Atur batas anggaran di halaman Anggaran."
              }
            </p>
          </div>
        </div>`;

    const secondCard = `<div class="bg-surface-container-low rounded-xl p-space-md flex gap-space-md items-start">
      <div class="w-10 h-10 rounded-xl bg-secondary-container flex items-center justify-center text-secondary shrink-0">
        <span class="material-symbols-outlined text-[22px]">rocket_launch</span>
      </div>
      <div class="flex-1 min-w-0">
        <div class="flex items-center justify-between gap-2">
          <h3 class="font-headline-sm text-headline-sm text-primary">Rasio Tabungan &amp; Surplus</h3>
          <span class="font-label-sm text-label-sm bg-secondary text-on-secondary font-bold px-2 py-0.5 rounded shrink-0">${savingsRatioNum}%</span>
        </div>
        <p class="font-body-sm text-body-sm text-on-surface-variant mt-1">
          Selisih bersih arus kas saat ini sebesar <strong class="text-secondary">${DuitKu.formatRupiah(summary.totalBalance)}</strong> dari total pemasukan ${DuitKu.formatRupiah(summary.totalIncome)}.
        </p>
      </div>
    </div>`;

    const thirdCard = savingsBudget
      ? `<a href="anggaran.html" class="bg-surface-container rounded-xl p-space-md flex items-center justify-between hover:bg-surface-container-high transition-colors">
          <div class="flex items-center gap-3">
            <div class="w-9 h-9 rounded-lg bg-surface-container-lowest flex items-center justify-center text-primary">
              <span class="material-symbols-outlined text-[20px]">savings</span>
            </div>
            <div>
              <p class="font-label-md text-label-md text-primary font-bold">${DuitKu.escapeHtml(savingsBudget.title)}</p>
              <p class="font-body-sm text-body-sm text-on-surface-variant">Terkumpul ${DuitKu.formatRupiah(savingsBudget.spent)} dari target ${DuitKu.formatRupiah(savingsBudget.limit)} (${savingsBudget.pct}%)</p>
            </div>
          </div>
          <span class="material-symbols-outlined text-on-surface-variant text-[20px]">chevron_right</span>
        </a>`
      : "";

    insightContainer.innerHTML = firstCard + secondCard + thirdCard;
  }

  function renderCharts(period) {
    activePeriod = period;
    const state = DuitKu.loadState();
    const summary = DuitKu.computeSummary(state);
    const periodTxs = getPeriodTransactions(state.transactions, period);
    const series = DuitKu.computeCashflowSeries(state.transactions, period);

    const periodInc = periodTxs.filter((t) => t.type === "income").reduce((s, t) => s + (Number(t.amount) || 0), 0);
    const periodExp = periodTxs.filter((t) => t.type === "expense").reduce((s, t) => s + (Number(t.amount) || 0), 0);
    const periodNet = periodInc - periodExp;

    const uniqueDays =
      new Set(periodTxs.filter((t) => t.type === "expense").map((t) => String(t.date || "").slice(0, 10))).size || 1;
    const avgDaily = DuitKu.formatRupiah(periodExp > 0 ? Math.round(periodExp / uniqueDays) : 0, false);
    const sr = periodInc > 0 ? Math.max(0, Math.round(((periodInc - periodExp) / periodInc) * 100)) : 0;
    const efficiency =
      summary.totalBudgetLimit > 0 ? Math.max(0, Math.min(100, 100 - Math.max(0, summary.budgetUsagePct - 80))) : 0;

    const descMap = {
      week: "Tren harian arus kas pekan berjalan",
      this_month: `Tren mingguan arus kas (${DuitKu.getCurrentMonthYearID()})`,
      last_3_months: "Perbandingan arus kas 3 bulan terakhir",
      year: `Tren bulanan arus kas tahun ${new Date().getFullYear()}`
    };

    document.getElementById("chart-period-desc").textContent = descMap[period] || descMap.this_month;
    document.getElementById("kpi-avg-daily").textContent = avgDaily;
    document.getElementById("kpi-savings-ratio").textContent = `${sr}%`;
    document.getElementById("kpi-efficiency").textContent = summary.totalBudgetLimit > 0 ? `${efficiency}%` : "-";
    document.getElementById("kpi-efficiency-bar").style.width = `${efficiency}%`;
    document.getElementById("chart-net-surplus").textContent = `${periodNet >= 0 ? "+" : ""}${DuitKu.formatRupiah(periodNet)}`;

    const surplusBadge = document.getElementById("surplus-status-badge");
    if (surplusBadge) {
      surplusBadge.textContent = periodNet >= 0 ? "Arus Kas Positif" : "Defisit Periode";
      surplusBadge.className =
        periodNet >= 0
          ? "font-label-sm text-label-sm bg-secondary-container text-primary font-semibold px-2.5 py-1 rounded-full"
          : "font-label-sm text-label-sm bg-error-container text-on-error-container font-semibold px-2.5 py-1 rounded-full";
    }

    const catEntries = getLiveCategoryData(periodTxs);
    const totalExp = catEntries.reduce((acc, [, v]) => acc + v, 0);
    if (catEntries.length > 0) {
      const [topName, topAmt] = catEntries[0];
      const topPct = totalExp > 0 ? Math.round((topAmt / totalExp) * 100) : 0;
      document.getElementById("kpi-top-cat").textContent = topName;
      document.getElementById("kpi-top-amount").textContent = DuitKu.formatRupiah(topAmt);
      document.getElementById("kpi-top-pct").textContent = `${topPct}% Total`;
    } else {
      document.getElementById("kpi-top-cat").textContent = "Belum ada data";
      document.getElementById("kpi-top-amount").textContent = "Rp 0";
      document.getElementById("kpi-top-pct").textContent = "0% Total";
    }

    if (typeof Chart !== "undefined") {
      const barCtx = document.getElementById("cashflowBarChart").getContext("2d");
      if (barChart) barChart.destroy();
      barChart = new Chart(barCtx, {
        type: "bar",
        data: {
          labels: series.labels,
          datasets: [
            {
              label: "Pemasukan",
              data: series.income,
              backgroundColor: "#163D32",
              borderRadius: 6,
              maxBarThickness: 28
            },
            {
              label: "Pengeluaran",
              data: series.expense,
              backgroundColor: "#E69A42",
              borderRadius: 6,
              maxBarThickness: 28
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
                label: (c) => ` ${c.dataset.label}: ${DuitKu.formatRupiah(c.parsed.y)}`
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

      const colors = ["#163D32", "#30694B", "#80A899", "#E69A42", "#C1C8C4"];
      document.getElementById("donut-center-total").textContent = DuitKu.formatRupiah(totalExp);
      document.getElementById("donut-center-sub").textContent = `${periodTxs.filter((t) => t.type === "expense").length} Transaksi`;

      document.getElementById("stats-donut-legend").innerHTML =
        catEntries.length === 0
          ? '<p class="text-center font-body-sm text-body-sm text-on-surface-variant py-2">Belum ada pengeluaran pada periode ini.</p>'
          : catEntries
              .slice(0, 5)
              .map(([cat, val], idx) => {
                const pct = totalExp > 0 ? Math.round((val / totalExp) * 100) : 0;
                return `
                <div class="flex items-center justify-between p-1.5 rounded-lg hover:bg-surface-container-low transition-colors">
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="w-3 h-3 rounded-full shrink-0" style="background:${colors[idx % colors.length]}"></span>
                    <span class="font-body-md text-body-md text-on-surface truncate">${DuitKu.escapeHtml(cat)}</span>
                  </div>
                  <div class="flex items-center gap-2 shrink-0 tabular-nums">
                    <span class="font-numeric-md text-label-md text-primary">${DuitKu.formatRupiah(val)}</span>
                    <span class="font-label-sm text-label-sm text-on-surface-variant w-8 text-right font-semibold">${pct}%</span>
                  </div>
                </div>`;
              })
              .join("");

      const donutCtx = document.getElementById("categoryDonutChart").getContext("2d");
      if (donutChart) donutChart.destroy();
      donutChart = new Chart(donutCtx, {
        type: "doughnut",
        data: {
          labels: catEntries.length ? catEntries.map(([c]) => c) : ["Belum ada data"],
          datasets: [
            {
              data: catEntries.length ? catEntries.map(([, v]) => v) : [1],
              backgroundColor: catEntries.length ? catEntries.map((_, i) => colors[i % colors.length]) : ["#e1f9ef"],
              borderWidth: 0,
              hoverOffset: catEntries.length ? 4 : 0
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
              enabled: catEntries.length > 0,
              callbacks: {
                label: (c) => ` ${c.label}: ${DuitKu.formatRupiah(c.parsed)}`
              }
            }
          }
        }
      });
    }

    renderHabitAndInsights(state, summary);
  }

  window.addEventListener("duitku:state-updated", () => renderCharts(activePeriod));

  document.addEventListener("DOMContentLoaded", () => {
    DuitKu.renderAppShell({ activePage: "statistik", pageTitle: "Statistik & Analisis" });

    const thisMonthBtn = document.querySelector('[data-period="this_month"]');
    if (thisMonthBtn) {
      thisMonthBtn.textContent = `Bulan Ini (${new Date().toLocaleDateString("id-ID", { month: "short" })})`;
    }
    const yearBtn = document.querySelector('[data-period="year"]');
    if (yearBtn) {
      yearBtn.textContent = `Tahun ${new Date().getFullYear()}`;
    }

    document.querySelectorAll(".period-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const period = btn.getAttribute("data-period");
        document.querySelectorAll(".period-btn").forEach((b) => {
          const active = b.getAttribute("data-period") === period;
          b.className = active
            ? "period-btn px-2 sm:px-3 py-1.5 rounded-lg font-label-sm sm:font-label-md text-label-sm sm:text-label-md text-center justify-center bg-surface-container-lowest text-primary shadow-sm font-bold transition-all whitespace-nowrap"
            : "period-btn px-2 sm:px-3 py-1.5 rounded-lg font-label-sm sm:font-label-md text-label-sm sm:text-label-md text-center justify-center text-on-surface-variant hover:text-primary transition-all whitespace-nowrap";
        });
        renderCharts(period);
      });
    });

    document.getElementById("btn-goto-savings")?.addEventListener("click", () => {
      location.href = "anggaran.html";
    });

    renderCharts("this_month");
  });
})();
