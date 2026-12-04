/**
 * DuitKu Daily Cashflow Reminder Engine
 * Schedules varied, randomized reminders at 12:00 (0 PM / Siang) and 21:00 (9 PM / Malam).
 * Works natively on Cordova Android (cordova-plugin-local-notification) and Web Browser (Notification API + Toast).
 */
(function (global) {
  const PREFS_KEY = "duitku_reminder_prefs_v1";
  const FIRED_LOG_KEY = "duitku_reminder_fired_log_v1";
  const LAST_MSG_IDX_KEY = "duitku_reminder_last_idx_v1";

  const DEFAULT_PREFS = {
    enabled: true,
    middayTime: "12:00", // 0 PM (12:00 Siang)
    eveningTime: "21:00" // 9 PM (21:00 Malam)
  };

  const MIDDAY_MESSAGES = [
    {
      title: "Waktunya Istirahat Siang!",
      body: "Sudah makan siang atau ada transaksi pagi tadi? Yuk catat sebentar biar saldo tetap presisi."
    },
    {
      title: "Cek Dompet Tengah Hari",
      body: "Ada jajan kopi, bensin, atau pemasukan masuk siang ini? Catat dulu selagi masih ingat nominalnya!"
    },
    {
      title: "Pengingat Siang DuitKu",
      body: "Jangan biarkan pengeluaran kecil lewat tanpa jejak. Luangkan 10 detik untuk update buku kasmu."
    },
    {
      title: "Halo! Ada Mutasi Baru?",
      body: "Setengah hari sudah berjalan—yuk catat pemasukan atau pengeluaranmu supaya kuota anggaran tetap aman."
    },
    {
      title: "Jaga Ritme Keuanganmu",
      body: "Baru bayar pakai QRIS atau tunai siang ini? Langsung tulis di DuitKu biar nggak lupa nanti malam!"
    }
  ];

  const EVENING_MESSAGES = [
    {
      title: "Saatnya Rekap Malam!",
      body: "Sebelum istirahat, yuk cek sebentar: ada pengeluaran atau pemasukan hari ini yang belum masuk ke DuitKu?"
    },
    {
      title: "Evaluasi Singkat Jam 9 Malam",
      body: "Hari hampir selesai—pastikan semua mutasi hari ini sudah tercatat rapi agar grafik bulananmu akurat."
    },
    {
      title: "Tutup Hari dengan Keuangan Rapi",
      body: "Ada belanja sore, makan malam, atau transfer masuk hari ini? Yuk lengkapi catatan kasmu sebelum tidur."
    },
    {
      title: "Dompet Aman Malam Ini?",
      body: "Cuma butuh beberapa detik buat rekap transaksi hari ini. Yuk cek apakah masih ada yang terlewat!"
    },
    {
      title: "Catatan Harian DuitKu",
      body: "Kebiasaan kecil mencatat setiap malam bikin anggaran bulanan jauh lebih terkendali. Yuk cek kas hari ini!"
    }
  ];

  let watcherTimer = null;

  function getPrefs() {
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          enabled: parsed.enabled !== false,
          middayTime: /^\d{2}:\d{2}$/.test(parsed.middayTime) ? parsed.middayTime : DEFAULT_PREFS.middayTime,
          eveningTime: /^\d{2}:\d{2}$/.test(parsed.eveningTime) ? parsed.eveningTime : DEFAULT_PREFS.eveningTime
        };
      }
    } catch (_) {}
    return { ...DEFAULT_PREFS };
  }

  function savePrefs(nextPrefs) {
    const merged = {
      ...getPrefs(),
      ...nextPrefs
    };
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(merged));
    } catch (_) {}
    syncNativeCordovaSchedule(merged);
    return merged;
  }

  function pickRandomMessage(slot = "midday") {
    const pool = slot === "evening" ? EVENING_MESSAGES : MIDDAY_MESSAGES;
    let lastMap = {};
    try {
      lastMap = JSON.parse(localStorage.getItem(LAST_MSG_IDX_KEY) || "{}");
    } catch (_) {}

    const prevIdx = typeof lastMap[slot] === "number" ? lastMap[slot] : -1;
    let idx = Math.floor(Math.random() * pool.length);
    if (pool.length > 1 && idx === prevIdx) {
      idx = (idx + 1) % pool.length;
    }

    lastMap[slot] = idx;
    try {
      localStorage.setItem(LAST_MSG_IDX_KEY, JSON.stringify(lastMap));
    } catch (_) {}

    return pool[idx];
  }

  function parseHourMinute(hhmm, fallbackHour) {
    const parts = String(hhmm || "").split(":");
    const hour = parseInt(parts[0], 10);
    const minute = parseInt(parts[1], 10);
    return {
      hour: Number.isFinite(hour) && hour >= 0 && hour <= 23 ? hour : fallbackHour,
      minute: Number.isFinite(minute) && minute >= 0 && minute <= 59 ? minute : 0
    };
  }

  function syncNativeCordovaSchedule(prefs = getPrefs()) {
    const t1 = parseHourMinute(prefs.middayTime, 12);
    const t2 = parseHourMinute(prefs.eveningTime, 21);

    // Primary: DuitKu Native Android Heads-Up + Sound AlarmManager Plugin
    if (global.DuitKuNativeNotify && typeof global.DuitKuNativeNotify.configureReminders === "function") {
      global.DuitKuNativeNotify.configureReminders({
        enabled: Boolean(prefs.enabled),
        middayHour: t1.hour,
        middayMinute: t1.minute,
        eveningHour: t2.hour,
        eveningMinute: t2.minute
      }).catch(() => {});
      return;
    }

    const localNotif = global.cordova?.plugins?.notification?.local;
    if (!localNotif) return;

    localNotif.cancel([1012, 1021], () => {
      if (!prefs.enabled) return;

      const msg1 = pickRandomMessage("midday");
      const msg2 = pickRandomMessage("evening");

      localNotif.schedule([
        {
          id: 1012,
          title: msg1.title,
          text: msg1.body,
          trigger: { every: { hour: t1.hour, minute: t1.minute } },
          sound: true,
          priority: 2,
          foreground: true,
          smallIcon: "res://icon",
          color: "#163D32"
        },
        {
          id: 1021,
          title: msg2.title,
          text: msg2.body,
          trigger: { every: { hour: t2.hour, minute: t2.minute } },
          sound: true,
          priority: 2,
          foreground: true,
          smallIcon: "res://icon",
          color: "#163D32"
        }
      ]);
    });
  }

  async function requestPermission() {
    if (global.DuitKuNativeNotify && typeof global.DuitKuNativeNotify.requestPermission === "function") {
      const granted = await global.DuitKuNativeNotify.requestPermission();
      if (granted) syncNativeCordovaSchedule();
      return Boolean(granted);
    }

    const localNotif = global.cordova?.plugins?.notification?.local;
    if (localNotif && typeof localNotif.requestPermission === "function") {
      return new Promise((resolve) => {
        localNotif.requestPermission((granted) => {
          if (granted) syncNativeCordovaSchedule();
          resolve(Boolean(granted));
        });
      });
    }

    if ("Notification" in global) {
      if (Notification.permission === "granted") return true;
      if (Notification.permission !== "denied") {
        const result = await Notification.requestPermission();
        return result === "granted";
      }
    }
    return false;
  }

  function fireWebOrInAppNotification(slot = "midday") {
    const msg = pickRandomMessage(slot);

    // 1. Always show interactive top-right toast if user has the app open
    if (global.DuitKu && typeof global.DuitKu.showToast === "function") {
      global.DuitKu.showToast(`${msg.title} — ${msg.body}`, "info", 5500);
    }

    // 2. Cordova Android Native Heads-Up Banner + System Sound
    if (global.DuitKuNativeNotify && typeof global.DuitKuNativeNotify.show === "function") {
      global.DuitKuNativeNotify.show({
        id: 1099,
        numericId: 1099,
        title: msg.title,
        text: msg.body,
        force: true
      }).catch(() => {});
      return msg;
    }

    const localNotif = global.cordova?.plugins?.notification?.local;
    if (localNotif) {
      localNotif.schedule({
        id: 1099,
        title: msg.title,
        text: msg.body,
        sound: true,
        priority: 2,
        foreground: true,
        color: "#163D32"
      });
      return msg;
    }

    // 3. Web Browser Chime + OS Notification
    if (global.DuitKu && typeof global.DuitKu.playNotificationSound === "function") {
      global.DuitKu.playNotificationSound();
    }

    if ("Notification" in global && Notification.permission === "granted") {
      try {
        const n = new Notification(msg.title, {
          body: msg.body,
          tag: `duitku-reminder-${slot}`,
          silent: false
        });
        n.onclick = () => {
          global.focus();
          location.href = "tambah-transaksi.html";
        };
      } catch (_) {}
    }

    return msg;
  }

  function checkScheduledWebReminders() {
    if (!global.DuitKu || !global.DuitKu.isAuthenticated()) return;
    const prefs = getPrefs();
    if (!prefs.enabled) return;

    const now = new Date();
    const hh = String(now.getHours()).padStart(2, "0");
    const mm = String(now.getMinutes()).padStart(2, "0");
    const currentHM = `${hh}:${mm}`;
    const todayKey = global.DuitKu.localDateISO(now);

    let firedLog = {};
    try {
      firedLog = JSON.parse(localStorage.getItem(FIRED_LOG_KEY) || "{}");
    } catch (_) {}

    if (currentHM === prefs.middayTime && firedLog.midday !== todayKey) {
      firedLog.midday = todayKey;
      localStorage.setItem(FIRED_LOG_KEY, JSON.stringify(firedLog));
      fireWebOrInAppNotification("midday");
    } else if (currentHM === prefs.eveningTime && firedLog.evening !== todayKey) {
      firedLog.evening = todayKey;
      localStorage.setItem(FIRED_LOG_KEY, JSON.stringify(firedLog));
      fireWebOrInAppNotification("evening");
    }
  }

  function init() {
    if (watcherTimer) clearInterval(watcherTimer);
    watcherTimer = setInterval(checkScheduledWebReminders, 25000);
    setTimeout(checkScheduledWebReminders, 2500);

    document.addEventListener(
      "deviceready",
      () => {
        syncNativeCordovaSchedule();
        const localNotif = global.cordova?.plugins?.notification?.local;
        if (localNotif && typeof localNotif.on === "function") {
          localNotif.on("click", () => {
            if (global.DuitKu?.isAuthenticated()) {
              location.href = "tambah-transaksi.html";
            }
          });
        }
      },
      false
    );
  }

  async function triggerTestNotification() {
    await requestPermission();
    const hr = new Date().getHours();
    const slot = hr >= 17 ? "evening" : "midday";
    return fireWebOrInAppNotification(slot);
  }

  init();

  global.DuitKuReminders = {
    getPrefs,
    savePrefs,
    pickRandomMessage,
    requestPermission,
    syncNativeCordovaSchedule,
    triggerTestNotification
  };
})(window);
