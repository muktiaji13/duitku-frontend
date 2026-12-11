(function () {
  let currentType = "expense";
  let selectedCategory = "";
  let selectedIcon = "";

  function selectCategory(name, icon, element) {
    selectedCategory = name;
    selectedIcon = icon;
    const catInput = document.getElementById("categoryInput");
    catInput.value = name;
    DuitKu.form.clearFieldError(catInput);

    document.querySelectorAll(".category-btn").forEach((btn) => {
      btn.classList.remove("bg-primary", "hover:bg-primary", "text-on-primary");
      btn.classList.add("bg-surface-container-low", "hover:bg-surface-container", "text-on-surface");
    });
    if (element) {
      element.classList.remove("bg-surface-container-low", "hover:bg-surface-container", "text-on-surface");
      element.classList.add("bg-primary", "hover:bg-primary", "text-on-primary");
    }

    const label = document.getElementById("selectedCategoryName");
    label.textContent = name;
    label.className = "font-label-sm text-label-sm text-secondary font-bold";
  }

  function setTransactionType(type) {
    currentType = type;
    const btnExpense = document.getElementById("btnExpense");
    const btnIncome = document.getElementById("btnIncome");
    const expCat = document.getElementById("expenseCategories");
    const incCat = document.getElementById("incomeCategories");
    const badge = document.getElementById("typeBadgeIndicator");
    const catLabel = document.getElementById("selectedCategoryName");
    const catInput = document.getElementById("categoryInput");

    selectedCategory = "";
    selectedIcon = "";
    catInput.value = "";
    DuitKu.form.clearFieldError(catInput);
    catLabel.textContent = "Pilih salah satu";
    catLabel.className = "font-label-sm text-label-sm text-primary font-semibold";

    document.querySelectorAll(".category-btn").forEach((btn) => {
      btn.classList.remove("bg-primary", "hover:bg-primary", "text-on-primary");
      btn.classList.add("bg-surface-container-low", "hover:bg-surface-container", "text-on-surface");
    });

    if (type === "expense") {
      btnExpense.className =
        "flex-1 min-h-[48px] rounded-lg flex items-center justify-center gap-2 font-headline-sm text-headline-sm transition-all duration-200 bg-surface-container-lowest text-error shadow-sm";
      btnIncome.className =
        "flex-1 min-h-[48px] rounded-lg flex items-center justify-center gap-2 font-headline-sm text-headline-sm transition-all duration-200 text-on-surface-variant hover:text-primary";
      expCat.classList.remove("hidden");
      incCat.classList.add("hidden");
      badge.textContent = "Pengeluaran";
      badge.className =
        "font-label-sm text-label-sm px-2.5 py-0.5 rounded-full bg-error-container text-on-error-container font-semibold";
    } else {
      btnIncome.className =
        "flex-1 min-h-[48px] rounded-lg flex items-center justify-center gap-2 font-headline-sm text-headline-sm transition-all duration-200 bg-surface-container-lowest text-secondary font-bold shadow-sm";
      btnExpense.className =
        "flex-1 min-h-[48px] rounded-lg flex items-center justify-center gap-2 font-headline-sm text-headline-sm transition-all duration-200 text-on-surface-variant hover:text-primary";
      incCat.classList.remove("hidden");
      expCat.classList.add("hidden");
      badge.textContent = "Pemasukan";
      badge.className =
        "font-label-sm text-label-sm px-2.5 py-0.5 rounded-full bg-secondary-container text-on-secondary-container font-semibold";
    }
  }

  function injectCustomBudgetCategories() {
    const state = DuitKu.loadState();
    const expContainer = document.getElementById("expenseCategories");
    if (!expContainer || !Array.isArray(state.budgets)) return;

    const existingNames = new Set(
      Array.from(expContainer.querySelectorAll("[data-cat-name]")).map((el) =>
        (el.getAttribute("data-cat-name") || "").toLowerCase()
      )
    );

    expContainer.querySelectorAll("[data-custom-cat]").forEach((el) => {
      existingNames.delete((el.getAttribute("data-cat-name") || "").toLowerCase());
      el.remove();
    });

    state.budgets
      .filter((b) => !b.isSavingsGoal && b.category && !existingNames.has(b.category.toLowerCase()))
      .forEach((b) => {
        existingNames.add(b.category.toLowerCase());
        const btn = document.createElement("button");
        btn.type = "button";
        btn.setAttribute("data-custom-cat", "1");
        btn.setAttribute("data-cat-name", b.category);
        btn.setAttribute("data-cat-icon", DuitKu.safeIconName(b.icon, "pie_chart"));
        btn.className =
          "category-btn flex flex-col items-center justify-center p-2 rounded-xl bg-surface-container-low hover:bg-surface-container text-on-surface transition-all active:scale-95 min-h-[72px]";
        btn.innerHTML = `
          <span class="material-symbols-outlined text-[24px] mb-1">${DuitKu.safeIconName(b.icon, "pie_chart")}</span>
          <span class="font-label-sm text-label-sm text-center leading-tight truncate w-full">${DuitKu.escapeHtml(b.category)}</span>
        `;
        btn.addEventListener("click", () => selectCategory(b.category, DuitKu.safeIconName(b.icon, "pie_chart"), btn));
        expContainer.appendChild(btn);
      });
  }

  function applyUrlPrefill() {
    const params = new URLSearchParams(location.search);
    const tParam = params.get("type");
    const catParam = params.get("cat");
    if (tParam === "income" || tParam === "expense") {
      setTransactionType(tParam);
    }
    if (catParam) {
      const container =
        currentType === "income"
          ? document.getElementById("incomeCategories")
          : document.getElementById("expenseCategories");
      const matchBtn = Array.from(container.querySelectorAll(".category-btn")).find(
        (b) => (b.getAttribute("data-cat-name") || "").toLowerCase() === catParam.toLowerCase()
      );
      if (matchBtn) {
        selectCategory(
          matchBtn.getAttribute("data-cat-name"),
          matchBtn.getAttribute("data-cat-icon"),
          matchBtn
        );
      } else {
        selectCategory(catParam, DuitKu.getCategoryIcon(catParam, currentType), null);
      }
    }
  }

  window.addEventListener("duitku:state-updated", () => {
    injectCustomBudgetCategories();
    if (!selectedCategory) applyUrlPrefill();
  });

  document.addEventListener("DOMContentLoaded", () => {
    DuitKu.renderAppShell({ activePage: "tambah", pageTitle: "Tambah Transaksi" });

    const txForm = document.getElementById("transactionForm");
    const amountInput = document.getElementById("amountInput");
    const clearAmountBtn = document.getElementById("clearAmountBtn");
    const dateInput = document.getElementById("dateInput");
    const catInput = document.getElementById("categoryInput");
    const submitBtn = document.getElementById("submitBtn");

    DuitKu.form.bindAutoClear(txForm);
    if (dateInput) dateInput.value = DuitKu.localDateISO();

    document.getElementById("btnExpense")?.addEventListener("click", () => setTransactionType("expense"));
    document.getElementById("btnIncome")?.addEventListener("click", () => setTransactionType("income"));

    function updateClearBtn() {
      const val = parseInt(amountInput.value, 10);
      clearAmountBtn.classList.toggle("hidden", !(val > 0));
    }

    amountInput.addEventListener("input", updateClearBtn);
    clearAmountBtn.addEventListener("click", () => {
      amountInput.value = "";
      updateClearBtn();
      amountInput.focus();
    });

    document.querySelectorAll("[data-quick-amount]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const addVal = parseInt(btn.getAttribute("data-quick-amount"), 10) || 0;
        amountInput.value = (parseInt(amountInput.value || "0", 10) || 0) + addVal;
        DuitKu.form.clearFieldError(amountInput);
        updateClearBtn();
      });
    });

    document.querySelectorAll(".category-btn[data-cat-name]").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectCategory(btn.getAttribute("data-cat-name"), btn.getAttribute("data-cat-icon"), btn);
      });
    });

    injectCustomBudgetCategories();
    applyUrlPrefill();

    txForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      DuitKu.form.clearAllErrors(txForm);

      const amountVal = parseInt(amountInput.value, 10);
      const categoryVal = catInput.value.trim();
      const dateVal = dateInput.value;
      const walletVal = document.getElementById("walletInput").value;
      const descVal = document.getElementById("descInput").value.trim();

      let hasError = false;
      if (!amountVal || amountVal <= 0) {
        DuitKu.form.setFieldError(amountInput, "Masukkan nominal transaksi lebih dari Rp 0.");
        hasError = true;
      }
      if (!categoryVal) {
        DuitKu.form.setFieldError(catInput, "Pilih salah satu kategori transaksi terlebih dahulu.");
        hasError = true;
      }
      if (!dateVal) {
        DuitKu.form.setFieldError(dateInput, "Tanggal transaksi wajib diisi.");
        hasError = true;
      }

      if (hasError) {
        DuitKu.showToast("Mohon lengkapi nominal dan kategori yang ditandai merah.", "warning");
        return;
      }

      DuitKu.form.setButtonLoading(submitBtn, true, "Menyimpan Transaksi...");

      try {
        const now = new Date();
        const res = await DuitKu.api.addTransaction({
          title: descVal || (currentType === "expense" ? `Pengeluaran ${categoryVal}` : `Pemasukan ${categoryVal}`),
          merchant: walletVal,
          category: categoryVal,
          type: currentType,
          amount: amountVal,
          wallet: walletVal,
          date: dateVal || DuitKu.localDateISO(now),
          time: now.toTimeString().slice(0, 5),
          icon: selectedIcon || DuitKu.getCategoryIcon(categoryVal, currentType)
        });

        if (res.queuedOffline) {
          DuitKu.showToast("Disimpan di antrean lokal (offline). Otomatis diunggah saat online!", "info");
        } else {
          DuitKu.showToast("Transaksi berhasil dicatat ke database!", "success");
        }
        setTimeout(() => {
          location.href = "transaksi.html";
        }, 650);
      } catch (err) {
        DuitKu.form.applyApiErrors(
          {
            amount: "amountInput",
            category: "categoryInput",
            date: "dateInput",
            title: "descInput"
          },
          err.fields
        );
        DuitKu.showToast(err.message || "Gagal menyimpan transaksi.", "error");
        DuitKu.form.setButtonLoading(submitBtn, false);
      }
    });
  });
})();
