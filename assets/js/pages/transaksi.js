(function () {
  let filterType = "all";
  let filterCategory = "all";
  let filterWallet = "all";
  let searchQuery = "";
  let pendingEditId = null;
  let pendingDeleteId = null;

  function syncFilterDropdownOptions(state) {
    const catSelect = document.getElementById("category-select");
    const walletSelect = document.getElementById("wallet-select");
    const editCat = document.getElementById("edit-cat");

    const allCats = new Set([
      "Makanan & Minuman",
      "Transportasi",
      "Tagihan & Utilitas",
      "Belanja",
      "Hiburan",
      "Kesehatan",
      "Pendidikan",
      "Gaji",
      "Bisnis / Usaha",
      "Freelance",
      "Investasi",
      "Bonus / Hadiah",
      "Lainnya"
    ]);
    state.budgets.forEach((b) => {
      if (b.category) allCats.add(b.category);
    });
    state.transactions.forEach((t) => {
      if (t.category) allCats.add(t.category);
    });

    const prevCat = filterCategory;
    catSelect.innerHTML =
      `<option value="all">Semua Kategori</option>` +
      Array.from(allCats)
        .map((c) => `<option value="${DuitKu.escapeHtml(c)}">${DuitKu.escapeHtml(c)}</option>`)
        .join("");
    const matchingCat = Array.from(allCats).find((c) => c.toLowerCase() === prevCat.toLowerCase());
    catSelect.value = matchingCat || "all";

    const allWallets = new Set([
      "GoPay e-Wallet",
      "Bank BCA",
      "Bank Mandiri",
      "Bank BRI",
      "ShopeePay",
      "OVO",
      "Tunai / Dompet Utama"
    ]);
    state.transactions.forEach((t) => {
      if (t.wallet) allWallets.add(t.wallet);
    });

    const prevWallet = filterWallet;
    walletSelect.innerHTML =
      `<option value="all">Semua Dompet</option>` +
      Array.from(allWallets)
        .map((w) => `<option value="${DuitKu.escapeHtml(w)}">${DuitKu.escapeHtml(w)}</option>`)
        .join("");
    const matchingWallet = Array.from(allWallets).find((w) => w.toLowerCase() === prevWallet.toLowerCase());
    walletSelect.value = matchingWallet || "all";

    if (editCat) {
      editCat.innerHTML = Array.from(allCats)
        .map((c) => `<option value="${DuitKu.escapeHtml(c)}">${DuitKu.escapeHtml(c)}</option>`)
        .join("");
    }
  }

  function getFilteredTransactions(transactions) {
    return transactions.filter((t) => {
      if (filterType !== "all" && t.type !== filterType) return false;
      if (filterCategory !== "all" && (t.category || "").toLowerCase() !== filterCategory.toLowerCase()) return false;
      if (filterWallet !== "all" && (t.wallet || "").toLowerCase() !== filterWallet.toLowerCase()) return false;
      if (searchQuery.trim() !== "") {
        const q = searchQuery.toLowerCase();
        const hay = `${t.title} ${t.merchant || ""} ${t.category} ${t.wallet || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderTransactionsPage() {
    const state = DuitKu.loadState();
    syncFilterDropdownOptions(state);
    const summary = DuitKu.computeSummary(state);

    document.getElementById("stat-count").textContent = state.transactions.length;
    document.getElementById("stat-expense").textContent = `-${DuitKu.formatRupiah(summary.totalExpense)}`;
    document.getElementById("stat-expense-count").textContent = `${state.transactions.filter((t) => t.type === "expense").length} Pos pengeluaran`;
    document.getElementById("stat-income").textContent = `+${DuitKu.formatRupiah(summary.totalIncome)}`;
    document.getElementById("stat-income-count").textContent = `${state.transactions.filter((t) => t.type === "income").length} Pos pemasukan`;
    document.getElementById("stat-budget-pct").textContent = `${summary.budgetUsagePct}%`;
    document.getElementById("stat-budget-bar").style.width = `${Math.min(100, summary.budgetUsagePct)}%`;
    document.getElementById("stat-budget-rem").textContent =
      summary.totalBudgetLimit > 0 ? `Sisa ${DuitKu.formatRupiah(summary.budgetRemaining)}` : "Belum ada batas anggaran";

    const filtered = getFilteredTransactions(state.transactions);
    const emptyEl = document.getElementById("empty-state");
    const emptyTitle = document.getElementById("empty-state-title");
    const emptyDesc = document.getElementById("empty-state-desc");
    const emptyResetBtn = document.getElementById("empty-reset-btn");
    const emptyAddLink = document.getElementById("empty-add-link");
    const mobileFeed = document.getElementById("mobile-tx-feed");
    const desktopRows = document.getElementById("desktop-tx-rows");
    const desktopCard = document.getElementById("desktop-tx-card");

    if (filtered.length === 0) {
      mobileFeed.innerHTML = "";
      desktopRows.innerHTML = "";
      desktopCard.classList.remove("md:flex");
      emptyEl.classList.remove("hidden");
      emptyEl.classList.add("flex");

      if (state.transactions.length === 0) {
        emptyTitle.textContent = "Belum ada riwayat transaksi";
        emptyDesc.textContent = "Mulai catat pemasukan dan pengeluaranmu untuk melihat mutasi buku kas di sini.";
        emptyResetBtn.classList.add("hidden");
        emptyAddLink.classList.remove("hidden");
      } else {
        emptyTitle.textContent = "Tidak ada transaksi yang cocok";
        emptyDesc.textContent = "Coba ubah kata kunci pencarian atau atur ulang filter di atas.";
        emptyResetBtn.classList.remove("hidden");
        emptyAddLink.classList.add("hidden");
      }
      return;
    }

    emptyEl.classList.add("hidden");
    emptyEl.classList.remove("flex");
    desktopCard.classList.add("md:flex");

    const groups = {};
    filtered.forEach((tx) => {
      const g = DuitKu.getGroupLabel(tx.date);
      if (!groups[g]) groups[g] = [];
      groups[g].push(tx);
    });

    mobileFeed.innerHTML = Object.entries(groups)
      .map(
        ([label, items]) => `
        <div class="flex flex-col gap-2">
          <div class="flex items-center justify-between px-1">
            <span class="font-label-md text-label-md text-on-surface-variant font-medium flex items-center gap-1.5">
              <span class="material-symbols-outlined text-[16px] text-secondary">calendar_today</span>
              ${DuitKu.escapeHtml(label)}
            </span>
            <span class="font-label-sm text-label-sm text-outline">${items.length} aktivitas</span>
          </div>
          <div class="flex flex-col bg-surface-container-lowest rounded-xl shadow-sm divide-y divide-surface-container overflow-hidden">
            ${items
              .map((tx) => {
                const isIncome = tx.type === "income";
                const sign = isIncome ? "+Rp" : "-Rp";
                const amtCls = isIncome ? "text-secondary font-bold" : "text-on-surface font-semibold";
                const iconBg = isIncome ? "bg-secondary-container text-on-secondary-container" : "bg-surface-container-high text-primary";
                const iconName = DuitKu.safeIconName(tx.icon || DuitKu.getCategoryIcon(tx.category, tx.type));
                return `
                <div class="flex items-center justify-between gap-2 p-3.5 hover:bg-surface-container-low/40 transition-colors">
                  <div class="flex items-center gap-2.5 min-w-0 flex-1">
                    <div class="w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${iconBg}">
                      <span class="material-symbols-outlined text-[19px]">${iconName}</span>
                    </div>
                    <div class="min-w-0 flex-1">
                      <p class="font-label-md text-label-md font-bold text-on-surface truncate leading-snug">${DuitKu.escapeHtml(tx.title)}</p>
                      <div class="flex items-center gap-1.5 mt-0.5 text-label-sm">
                        <span class="px-2 py-0.5 rounded-full bg-surface-container text-on-surface-variant font-medium truncate max-w-[130px]">${DuitKu.escapeHtml(tx.category)}</span>
                        <span class="text-outline shrink-0">${DuitKu.escapeHtml(tx.time || "12:00")}</span>
                      </div>
                    </div>
                  </div>
                  <div class="flex flex-col items-end shrink-0 gap-1">
                    <span class="font-label-md text-label-md tabular-nums ${amtCls}">${sign}${DuitKu.formatRupiah(tx.amount, false)}</span>
                    <div class="flex items-center gap-0.5">
                      <button data-edit-tx="${DuitKu.escapeHtml(tx.id)}" class="w-7 h-7 rounded-md flex items-center justify-center text-outline hover:text-primary hover:bg-surface-container" aria-label="Ubah" type="button">
                        <span class="material-symbols-outlined text-[16px]">edit</span>
                      </button>
                      <button data-delete-tx="${DuitKu.escapeHtml(tx.id)}" class="w-7 h-7 rounded-md flex items-center justify-center text-outline hover:text-error hover:bg-error-container/40" aria-label="Hapus" type="button">
                        <span class="material-symbols-outlined text-[16px]">delete</span>
                      </button>
                    </div>
                  </div>
                </div>`;
              })
              .join("")}
          </div>
        </div>`
      )
      .join("");

    desktopRows.innerHTML = filtered
      .map((tx) => {
        const isIncome = tx.type === "income";
        const sign = isIncome ? "+Rp " : "-Rp ";
        const amtCls = isIncome ? "text-secondary font-bold" : "text-primary font-bold";
        const iconBg = isIncome ? "bg-secondary-container text-primary" : "bg-surface-container text-primary";
        const badgeCls = isIncome ? "bg-secondary-container text-primary" : "bg-surface-container-high text-primary";
        const iconName = DuitKu.safeIconName(tx.icon || DuitKu.getCategoryIcon(tx.category, tx.type));
        return `
        <tr class="hover:bg-surface-container-low/40 transition-colors group ${isIncome ? "bg-surface-container-low/20" : ""}">
          <td class="py-4 px-4 whitespace-nowrap">
            <div class="font-label-md text-label-md text-primary font-semibold">${DuitKu.formatDateID(tx.date)}</div>
            <div class="font-body-sm text-body-sm text-on-surface-variant">${DuitKu.escapeHtml(tx.time || "12:00")}</div>
          </td>
          <td class="py-4 px-4">
            <div class="flex items-center gap-3">
              <div class="w-10 h-10 rounded-full ${iconBg} flex items-center justify-center shrink-0">
                <span class="material-symbols-outlined text-[20px]">${iconName}</span>
              </div>
              <div class="min-w-0">
                <div class="font-label-md text-label-md text-primary font-semibold truncate">${DuitKu.escapeHtml(tx.title)}</div>
                <div class="font-body-sm text-body-sm text-on-surface-variant truncate">${DuitKu.escapeHtml(tx.merchant || tx.wallet || "-")}</div>
              </div>
            </div>
          </td>
          <td class="py-4 px-4 whitespace-nowrap">
            <span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full font-label-sm text-label-sm font-semibold ${badgeCls}">
              <span class="w-1.5 h-1.5 rounded-full bg-secondary"></span>
              ${DuitKu.escapeHtml(tx.category)}
            </span>
          </td>
          <td class="py-4 px-4 whitespace-nowrap font-body-md text-body-md text-on-surface">${DuitKu.escapeHtml(tx.wallet || "Dompet Utama")}</td>
          <td class="py-4 px-4 whitespace-nowrap text-right font-numeric-md text-numeric-md tabular-nums ${amtCls}">${sign}${DuitKu.formatRupiah(tx.amount, false)}</td>
          <td class="py-4 px-4 text-center whitespace-nowrap">
            <div class="flex items-center justify-center gap-1">
              <button data-edit-tx="${DuitKu.escapeHtml(tx.id)}" class="w-8 h-8 rounded-lg hover:bg-surface-container flex items-center justify-center text-on-surface-variant hover:text-primary transition-colors" title="Ubah" type="button">
                <span class="material-symbols-outlined text-[18px]">edit</span>
              </button>
              <button data-delete-tx="${DuitKu.escapeHtml(tx.id)}" class="w-8 h-8 rounded-lg hover:bg-error-container/30 flex items-center justify-center text-on-surface-variant hover:text-error transition-colors" title="Hapus" type="button">
                <span class="material-symbols-outlined text-[18px]">delete</span>
              </button>
            </div>
          </td>
        </tr>`;
      })
      .join("");

    document.getElementById("table-showing-label").innerHTML = `Menampilkan <strong class="text-primary font-semibold">${filtered.length}</strong> dari <strong class="text-primary font-semibold">${state.transactions.length}</strong> transaksi`;
  }

  function openEditModal(id) {
    const state = DuitKu.loadState();
    const tx = state.transactions.find((t) => t.id === id);
    if (!tx) return;
    pendingEditId = id;
    const editForm = document.getElementById("edit-tx-form");
    DuitKu.form.clearAllErrors(editForm);

    document.getElementById("edit-title").value = tx.title;
    document.getElementById("edit-type").value = tx.type || "expense";
    document.getElementById("edit-amount").value = tx.amount;
    document.getElementById("edit-cat").value = tx.category;
    document.getElementById("edit-date").value = String(tx.date || "").slice(0, 10) || DuitKu.localDateISO();

    const modal = document.getElementById("edit-modal");
    modal.classList.remove("hidden");
    modal.classList.add("flex");
  }

  function closeEditModal() {
    pendingEditId = null;
    const modal = document.getElementById("edit-modal");
    modal.classList.add("hidden");
    modal.classList.remove("flex");
  }

  async function saveEditModal() {
    if (!pendingEditId) return;
    const editForm = document.getElementById("edit-tx-form");
    const titleInput = document.getElementById("edit-title");
    const amountInput = document.getElementById("edit-amount");
    const dateInput = document.getElementById("edit-date");
    const type = document.getElementById("edit-type").value;
    const category = document.getElementById("edit-cat").value;
    const saveBtn = document.getElementById("edit-save-btn");

    DuitKu.form.clearAllErrors(editForm);
    const title = titleInput.value.trim();
    const amount = parseInt(amountInput.value, 10);
    const date = dateInput.value;
    let hasError = false;

    if (!title) {
      DuitKu.form.setFieldError(titleInput, "Keterangan transaksi wajib diisi.");
      hasError = true;
    }
    if (!amount || amount <= 0) {
      DuitKu.form.setFieldError(amountInput, "Nominal harus lebih dari Rp 0.");
      hasError = true;
    }
    if (!date) {
      DuitKu.form.setFieldError(dateInput, "Tanggal wajib diisi.");
      hasError = true;
    }

    if (hasError) {
      DuitKu.showToast("Periksa kembali kolom yang ditandai merah.", "warning");
      return;
    }

    DuitKu.form.setButtonLoading(saveBtn, true, "Menyimpan...");
    try {
      await DuitKu.api.updateTransaction(pendingEditId, {
        title,
        type,
        amount,
        category,
        date,
        icon: DuitKu.getCategoryIcon(category, type)
      });
      closeEditModal();
      renderTransactionsPage();
      DuitKu.showToast("Transaksi berhasil diperbarui!", "success");
    } catch (err) {
      DuitKu.form.applyApiErrors(
        { title: "edit-title", amount: "edit-amount", date: "edit-date" },
        err.fields
      );
      DuitKu.showToast(err.message || "Gagal memperbarui transaksi.", "error");
    } finally {
      DuitKu.form.setButtonLoading(saveBtn, false);
    }
  }

  function openDeleteModal(id) {
    pendingDeleteId = id;
    const modal = document.getElementById("delete-modal");
    modal.classList.remove("hidden");
    modal.classList.add("flex");
  }

  function closeDeleteModal() {
    pendingDeleteId = null;
    const modal = document.getElementById("delete-modal");
    modal.classList.add("hidden");
    modal.classList.remove("flex");
  }

  async function confirmDeleteModal() {
    if (!pendingDeleteId) return;
    const btn = document.getElementById("delete-confirm-btn");
    DuitKu.form.setButtonLoading(btn, true, "Menghapus...");
    try {
      await DuitKu.api.deleteTransaction(pendingDeleteId);
      closeDeleteModal();
      renderTransactionsPage();
      DuitKu.showToast("Transaksi berhasil dihapus.", "info");
    } catch (err) {
      DuitKu.showToast(err.message || "Gagal menghapus transaksi.", "error");
    } finally {
      DuitKu.form.setButtonLoading(btn, false);
    }
  }

  function syncQuickFilterHighlights() {
    document.querySelectorAll(".type-filter-btn").forEach((btn) => {
      const active = btn.getAttribute("data-type-filter") === filterType;
      btn.className = active
        ? "type-filter-btn px-2.5 sm:px-4 py-2 lg:py-1.5 rounded-lg font-label-md text-label-md text-center justify-center bg-surface-container-lowest text-primary font-bold shadow-sm transition-all"
        : "type-filter-btn px-2.5 sm:px-4 py-2 lg:py-1.5 rounded-lg font-label-md text-label-md text-center justify-center text-on-surface-variant hover:text-primary transition-all";
    });

    document.querySelectorAll(".quick-cat-chip").forEach((chip) => {
      const chipCat = (chip.getAttribute("data-quick-cat") || "").toLowerCase();
      const active = filterCategory !== "all" && filterCategory.toLowerCase() === chipCat;
      chip.className = active
        ? "quick-cat-chip inline-flex items-center justify-center gap-1 px-2.5 sm:px-3.5 py-1.5 rounded-xl bg-primary-container text-on-primary font-label-sm text-label-sm font-bold shadow-sm transition-all whitespace-nowrap"
        : "quick-cat-chip inline-flex items-center justify-center gap-1 px-2.5 sm:px-3.5 py-1.5 rounded-xl bg-surface-container-low text-on-surface-variant font-label-sm text-label-sm font-semibold hover:bg-secondary-container hover:text-primary transition-all whitespace-nowrap";
    });
  }

  function resetAllFilters() {
    filterType = "all";
    filterCategory = "all";
    filterWallet = "all";
    searchQuery = "";
    document.getElementById("tx-search-input").value = "";
    document.getElementById("category-select").value = "all";
    document.getElementById("wallet-select").value = "all";
    document.getElementById("clear-search-btn").classList.add("hidden");
    syncQuickFilterHighlights();
    renderTransactionsPage();
  }

  window.addEventListener("duitku:state-updated", renderTransactionsPage);

  document.addEventListener("DOMContentLoaded", () => {
    DuitKu.renderAppShell({ activePage: "transaksi", pageTitle: "Riwayat Transaksi" });

    const editForm = document.getElementById("edit-tx-form");
    DuitKu.form.bindAutoClear(editForm);

    const params = new URLSearchParams(location.search);
    const qParam = params.get("q");
    const catParam = params.get("cat");
    if (qParam) {
      searchQuery = qParam;
      document.getElementById("tx-search-input").value = qParam;
      document.getElementById("clear-search-btn").classList.remove("hidden");
    }
    if (catParam) {
      filterCategory = catParam;
    }

    // Event delegation for edit & delete row buttons
    document.addEventListener("click", (e) => {
      const editBtn = e.target.closest("[data-edit-tx]");
      if (editBtn) {
        openEditModal(editBtn.getAttribute("data-edit-tx"));
        return;
      }
      const delBtn = e.target.closest("[data-delete-tx]");
      if (delBtn) {
        openDeleteModal(delBtn.getAttribute("data-delete-tx"));
      }
    });

    document.querySelectorAll("[data-edit-close]").forEach((b) => b.addEventListener("click", closeEditModal));
    document.querySelectorAll("[data-delete-close]").forEach((b) => b.addEventListener("click", closeDeleteModal));

    const editModal = document.getElementById("edit-modal");
    editModal.addEventListener("click", (e) => {
      if (e.target === editModal) closeEditModal();
    });
    const deleteModal = document.getElementById("delete-modal");
    deleteModal.addEventListener("click", (e) => {
      if (e.target === deleteModal) closeDeleteModal();
    });

    editForm.addEventListener("submit", (e) => {
      e.preventDefault();
      saveEditModal();
    });
    document.getElementById("delete-confirm-btn").addEventListener("click", confirmDeleteModal);

    document.getElementById("tx-search-input").addEventListener("input", (e) => {
      searchQuery = e.target.value;
      document.getElementById("clear-search-btn").classList.toggle("hidden", !searchQuery);
      renderTransactionsPage();
    });

    document.getElementById("clear-search-btn").addEventListener("click", () => {
      searchQuery = "";
      document.getElementById("tx-search-input").value = "";
      document.getElementById("clear-search-btn").classList.add("hidden");
      renderTransactionsPage();
    });

    document.getElementById("category-select").addEventListener("change", (e) => {
      filterCategory = e.target.value;
      syncQuickFilterHighlights();
      renderTransactionsPage();
    });

    document.getElementById("wallet-select").addEventListener("change", (e) => {
      filterWallet = e.target.value;
      renderTransactionsPage();
    });

    document.querySelectorAll(".type-filter-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        filterType = btn.getAttribute("data-type-filter");
        syncQuickFilterHighlights();
        renderTransactionsPage();
      });
    });

    document.querySelectorAll("[data-quick-cat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const chosen = btn.getAttribute("data-quick-cat");
        filterCategory = filterCategory.toLowerCase() === chosen.toLowerCase() ? "all" : chosen;
        syncQuickFilterHighlights();
        renderTransactionsPage();
      });
    });

    document.querySelectorAll("[data-reset-filters]").forEach((btn) => {
      btn.addEventListener("click", resetAllFilters);
    });

    document.getElementById("btn-export-csv").addEventListener("click", async () => {
      const state = DuitKu.loadState();
      const data = getFilteredTransactions(state.transactions);
      if (!data.length) {
        DuitKu.showToast("Tidak ada transaksi pada filter saat ini untuk diekspor.", "info");
        return;
      }
      try {
        const res = await DuitKu.downloadTransactionsCsv(data, "DuitKu_Riwayat");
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

    renderTransactionsPage();
  });
})();
