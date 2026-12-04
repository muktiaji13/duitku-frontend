# DuitKu Web Frontend

Antarmuka web mandiri untuk **DuitKu — Personal Finance Tracker** (`duitku.mukutist.my.id`), mendukung *Offline-First Sync Queue*, grafik interaktif, serta notifikasi perangkat via Web Push Service Worker.

## Konfigurasi Endpoint API

Secara otomatis terhubung ke `https://api-duitku.mukutist.my.id` pada lingkungan produksi (diatur pada `assets/js/config.js`).

## Deploy ke Vercel

1. Import repositori ini ke Vercel (**Framework Preset**: *Other*, **Root Directory**: `.`).
2. Tidak memerlukan *Build Command* maupun *Environment Variables* rahasia.
3. Hubungkan domain kustom `duitku.mukutist.my.id`.
