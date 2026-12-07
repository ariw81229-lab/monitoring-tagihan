# Monitoring Tagihan Rekanan — Panduan Pemasangan di Cloudflare

Website ini berjalan di **Cloudflare Workers** (halaman + server) dengan database **Cloudflare D1**.
Kode disimpan di **GitHub**. Setiap perubahan di GitHub otomatis ikut terbit di website. Tidak perlu Supabase, Vercel, atau kartu kredit.

| File | Fungsi |
|---|---|
| `public/index.html` | **Seluruh tampilan website dalam satu file** (login, tema warna, semua menu, cetak, Excel) |
| `public/login-bg.jpg`, `public/login-bg-m.jpg` | Foto latar halaman login (laptop & HP) |
| `src/worker.js` | Server: login, hak akses, perhitungan, penyimpanan data, header keamanan |
| `wrangler.jsonc` | Pengaturan Cloudflare (nama website, database) |
| `package.json`, `.gitignore` | Pelengkap untuk proses unggah otomatis |

## Menu

- **Dashboard Tagihan**: total kontrak, tertagih, dibayar, outstanding, jatuh tempo, posisi dokumen, pareto rekanan, jaminan, sisa uang muka.
- **Tagihan**: Master Rekanan, Data Kontrak (termasuk amandemen, IDR/USD), Monitoring Jaminan, Data Tagihan, Pengajuan Pembayaran.
- **Laporan**: Kartu Hutang Rekanan, Rekap Jatuh Tempo.
- **Perencanaan**: Rencana Kebutuhan Dana (tagihan belum dibayar + item manual, Draft → Final).
- **Administrasi** (Super Admin): Kelola Pengguna, Pengaturan.

## Langkah 1: Unggah kode ke GitHub

1. Di GitHub klik **New repository**, beri nama `monitoring-tagihan`, pilih **Private**, lalu klik **Create repository**.
2. Klik **uploading an existing file**, lalu seret **semua isi folder ini** (termasuk folder `src` dan `public`).
3. Klik **Commit changes**.

## Langkah 2: Buat database D1

1. Di dasbor Cloudflare buka **Storage & databases → D1 SQL database → Create database**, beri nama `monitoring-tagihan-db`.
2. Salin **Database ID**.
3. Di GitHub buka `wrangler.jsonc`, klik ikon pensil, lalu ganti `GANTI-DENGAN-DATABASE-ID` dengan Database ID tersebut. Klik **Commit changes**.

Tabel database dibuat otomatis saat website pertama kali dibuka.

## Langkah 3: Hubungkan ke Cloudflare

1. Buka **Workers & Pages → Create application → Import a repository**, lalu pilih `monitoring-tagihan`.
2. **Project name** harus `monitoring-tagihan` (sama dengan `"name"` di `wrangler.jsonc`).
3. Kosongkan **Build command**. Isi **Deploy command** dengan `npx wrangler deploy`. Klik **Deploy**.
4. Alamat website: `https://monitoring-tagihan.<nama-akun>.workers.dev`.

## Langkah 4: Masuk pertama kali

1. Masuk dengan username **`admin`** dan kata sandi **`admin123`**, lalu **segera ganti kata sandi** (klik nama di pojok kanan atas).
2. Buka **Pengaturan** untuk mengisi nama KSO/proyek, nama penandatangan dokumen cetak, dan daftar posisi dokumen.
3. Buka **Kelola Pengguna → Buat Akun** untuk tiap pengguna.

| Role | Hak akses |
|---|---|
| Super Admin | Semua menu, pengguna, pengaturan, hapus tagihan, ubah tagihan lunas |
| Admin Keuangan | Input & ubah semua data tagihan, posisi dokumen, pengajuan, pelunasan, RKD |
| Admin Pengadaan | Input & ubah rekanan, kontrak, jaminan. Tagihan hanya lihat |
| Manajemen | Hanya lihat, cetak, export Excel |

## Isi data awal

Urutannya **Master Rekanan → Data Kontrak → Data Tagihan**. Masing-masing punya tombol **Template** dan **Upload Excel**.
Semua baris diperiksa dulu. Bila ada yang salah, tidak ada data yang tersimpan dan nomor baris yang salah ditampilkan.

## Perhitungan

- DPP = Nilai Bruto − Potongan Uang Muka
- PPN otomatis = DPP × 11/12 × 12% (bisa diisi manual atau tanpa PPN)
- PPh = DPP × tarif (atau isi manual)
- Nilai Pembayaran = DPP + PPN − PPh − Retensi − Potongan Lainnya
- Jatuh tempo = tanggal invoice + termin (hari), bisa diubah
- Tagihan ditolak bila nomor invoice sudah ada untuk rekanan yang sama, atau total tagihan melebihi nilai kontrak (atau nilai amandemen).

## Tema warna

Klik ikon palet di pojok kanan atas (juga di halaman masuk): 24 warna tunggal, 16 kombinasi dua warna, atau buat sendiri (warna utama + aksen), mode terang/gelap/ikuti perangkat. Tema disimpan per perangkat.

## Keamanan

- **Header keamanan lengkap** di setiap halaman: Content-Security-Policy dengan *nonce* acak per permintaan (skrip sisipan tidak bisa jalan), HSTS (preload), X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy, Cross-Origin-Opener/Resource-Policy. Cek di https://securityheaders.com.
- Library Excel dimuat dengan *Subresource Integrity*, jadi file yang diubah pihak lain ditolak browser.
- Database hanya bisa diakses lewat server yang memeriksa hak akses setiap permintaan. Permintaan dari situs lain ditolak.
- Kata sandi disimpan terenkripsi satu arah (PBKDF2). Aturan sandi: minimal 8 karakter, berisi huruf dan angka, tidak mengandung username, bukan sandi umum.
- **Wajib ganti kata sandi** saat pertama masuk, setelah direset admin, atau bila masih memakai sandi bawaan `admin123`.
- Sesi login memakai cookie `__Host-` `HttpOnly` `Secure` `SameSite=Strict`, berakhir saat browser/tab ditutup (paling lama 12 jam).
- Salah kata sandi 5 kali mengunci username selama 15 menit.

Aktifkan verifikasi 2 langkah di GitHub dan Cloudflare, isi kontak admin di **Pengaturan** (dipakai di "Lupa kata sandi?"), dan export Excel secara berkala sebagai cadangan.

## Bisa dipakai banyak perangkat

Data tersimpan di server, sehingga semua pengguna di laptop maupun HP melihat data yang sama. Halaman otomatis memuat data terbaru saat dibuka kembali dan setiap 2 menit.

## Mencoba di komputer sendiri (opsional)

Butuh Node.js. Jalankan `npm install` lalu `npm run dev`, kemudian buka http://localhost:8787.
