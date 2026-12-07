/* =====================================================================
   Monitoring Tagihan Rekanan - server Cloudflare Worker + D1
   - Halaman web (public/index.html) dilayani otomatis oleh Cloudflare.
   - Semua data lewat /api/* dan selalu diperiksa hak aksesnya di sini.
   - Tabel database dibuat otomatis saat website pertama kali dibuka.
   ===================================================================== */

const SCHEMA_VERSION = 3;
const SESSION_DAYS = 7;
const MAX_TRY = 5;        // batas salah kata sandi per username
const MAX_TRY_IP = 30;    // batas per alamat IP
const LOCK_MIN = 15;      // menit terkunci

/* Peran pengguna */
const ROLES = {
  superadmin: 'Super Admin',
  admin_keuangan: 'Admin Keuangan',
  admin_pengadaan: 'Admin Pengadaan',
  manajemen: 'Manajemen (lihat saja)',
};
const KELOLA_MASTER = ['superadmin', 'admin_keuangan', 'admin_pengadaan'];
const KEUANGAN = ['superadmin', 'admin_keuangan'];

/* Kolom yang boleh diisi dari halaman. t=teks, l=teks panjang, n=angka, d=tanggal, b=ya/tidak, id=relasi */
const COLS = {
  rekanan: { kode_nasabah: 't', nama_vendor: 't', npwp: 't', bank_penerima: 't', no_rekening: 't', atas_nama: 't', alamat: 'l', email: 't', telepon: 't' },
  kontrak: { rekanan_id: 'id', nomor_kontrak: 't', no_po_sap: 't', tanggal_kontrak: 'd', kategori: 't', nilai_kontrak: 'n', ada_amandemen: 'b',
    nomor_amandemen: 't', nilai_amandemen: 'n', mata_uang: 't', kurs: 'n', termin_hari: 'n', mulai: 'd', selesai: 'd', keterangan: 'l' },
  jaminan: { kontrak_id: 'id', jenis: 't', nomor_jaminan: 't', bank_penerbit: 't', nomor_swift: 't', nilai: 'n', tanggal_terbit: 'd',
    tanggal_berakhir: 'd', status: 't', keterangan: 'l' },
  tagihan: { kontrak_id: 'id', rekanan_id: 'id', kategori: 't', jenis: 't', nomor_invoice: 't', tanggal_invoice: 'd', tanggal_terima: 'd',
    nomor_faktur: 't', no_po_sap: 't', gr_ses: 't', no_posting: 't', no_digital_invoice: 't', nilai_bruto: 'n', potongan_uang_muka: 'n',
    potongan_retensi: 'n', mode_ppn: 't', nilai_ppn: 'n', jenis_pph: 't', tarif_pph: 'n', nilai_pph: 'n', potongan_lainnya: 'n',
    mata_uang: 't', kurs: 'n', termin_hari: 'n', tanggal_jatuh_tempo: 'd', nomor_ordner: 't', sudah_discan: 'b', tanggal_scan: 'd', keterangan: 'l' },
  rkd: { judul: 't', periode_mulai: 'd', periode_selesai: 'd', saldo_kas_beredar: 'n', nomor_surat_permohonan: 't', nomor_surat_izin: 't',
    tanggal_surat: 'd', catatan: 'l' },
};
const WRITE = { rekanan: KELOLA_MASTER, kontrak: KELOLA_MASTER, jaminan: KELOLA_MASTER, tagihan: KEUANGAN, rkd: KEUANGAN };
const REMOVE = { rekanan: KELOLA_MASTER, kontrak: KELOLA_MASTER, jaminan: KELOLA_MASTER, tagihan: ['superadmin'], rkd: KEUANGAN };

const KATEGORI = ['BL', 'BTL'];
const JENIS_TAGIHAN = ['Uang Muka', 'Progress', 'Retensi'];
const JENIS_JAMINAN = ['Jaminan Uang Muka', 'Jaminan Pelaksanaan', 'Jaminan Pemeliharaan'];
const MODE_PPN = ['otomatis', 'manual', 'tanpa'];
const JENIS_PPH = ['Tanpa PPh', 'PPh 21', 'PPh 22', 'PPh 23', 'PPh 4 ayat 2', 'Input Manual'];
const MATA_UANG = ['IDR', 'USD'];

const POSISI_DEFAULT = ['Admin - Nadira', 'Admin - Ayu', 'Keu - Adit', 'Keu - Denur', 'Keu - Bayu', 'Keu - Ahsan', 'Keu - Gioyb',
  'Akt - Vio', 'Kom - Novri', 'Kom - Angga', 'Kom - Mandala', 'Pajak - Ari', 'DMP', 'MP', 'NINDYA', 'WIKA', 'Revisi', 'Arsip'];

const SETTINGS_DEFAULT = {
  nama_kso: 'KSO WIKA - NINDYA',
  nama_proyek: 'PROYEK DUSEM1',
  nama_proyek_lengkap: 'Proyek Pembangunan Pipa Transmisi Gas Segmen SKG Belawan sampai dengan Stasiun Labuhan Batu',
  kota: 'Jakarta',
  posisi_dokumen: POSISI_DEFAULT.join('\n'),
  termin_default: '30',
  hari_akan_berakhir: '30',
  ttd_dibuat_nama: '', ttd_dibuat_jabatan: 'Staf Keuangan',
  ttd_diperiksa_nama: '', ttd_diperiksa_jabatan: 'Kepala Keuangan',
  ttd_disetujui_nama: '', ttd_disetujui_jabatan: 'Project Manager',
  surat_kepada: 'Komite Manajemen KSO',
  logo1: '', logo2: '', logo3: '',
  logo1_kotak: '1', logo2_kotak: '1', logo3_kotak: '0',
  logo_bersihkan: '1',
};
const LOGO_KEYS = ['logo1', 'logo2', 'logo3'];
/* Pengaturan yang boleh dilihat sebelum login (halaman masuk). */
const PUBLIC_SETTINGS = ['nama_kso', 'nama_proyek', 'nama_proyek_lengkap', 'logo1', 'logo2', 'logo3', 'logo1_kotak', 'logo2_kotak', 'logo3_kotak'];

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)`,
  `CREATE TABLE IF NOT EXISTS pengaturan (k TEXT PRIMARY KEY, v TEXT)`,
  `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, nama TEXT DEFAULT '', role TEXT NOT NULL,
     pass TEXT NOT NULL, must_change INTEGER DEFAULT 1, created_at TEXT DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS login_attempts (k TEXT PRIMARY KEY, n INTEGER, since INTEGER)`,
  `CREATE TABLE IF NOT EXISTS rekanan (id TEXT PRIMARY KEY, kode_nasabah TEXT NOT NULL COLLATE NOCASE UNIQUE, nama_vendor TEXT NOT NULL,
     npwp TEXT DEFAULT '', bank_penerima TEXT DEFAULT '', no_rekening TEXT DEFAULT '', atas_nama TEXT DEFAULT '', alamat TEXT DEFAULT '',
     email TEXT DEFAULT '', telepon TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS kontrak (id TEXT PRIMARY KEY, rekanan_id TEXT NOT NULL, nomor_kontrak TEXT NOT NULL COLLATE NOCASE UNIQUE,
     no_po_sap TEXT DEFAULT '', tanggal_kontrak TEXT, kategori TEXT DEFAULT 'BL', nilai_kontrak REAL DEFAULT 0, ada_amandemen INTEGER DEFAULT 0,
     nomor_amandemen TEXT DEFAULT '', nilai_amandemen REAL DEFAULT 0, mata_uang TEXT DEFAULT 'IDR', kurs REAL DEFAULT 1, termin_hari REAL DEFAULT 30,
     mulai TEXT, selesai TEXT, keterangan TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS jaminan (id TEXT PRIMARY KEY, kontrak_id TEXT NOT NULL, jenis TEXT NOT NULL, nomor_jaminan TEXT DEFAULT '',
     bank_penerbit TEXT DEFAULT '', nomor_swift TEXT DEFAULT '', nilai REAL DEFAULT 0, tanggal_terbit TEXT, tanggal_berakhir TEXT,
     status TEXT DEFAULT 'Open', keterangan TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS tagihan (id TEXT PRIMARY KEY, nomor_tagihan TEXT NOT NULL UNIQUE, kontrak_id TEXT, rekanan_id TEXT NOT NULL,
     kategori TEXT DEFAULT 'BL', jenis TEXT DEFAULT 'Progress', nomor_invoice TEXT NOT NULL, tanggal_invoice TEXT, tanggal_terima TEXT,
     nomor_faktur TEXT DEFAULT '', no_po_sap TEXT DEFAULT '', gr_ses TEXT DEFAULT '', no_posting TEXT DEFAULT '', no_digital_invoice TEXT DEFAULT '',
     nilai_bruto REAL DEFAULT 0, potongan_uang_muka REAL DEFAULT 0, dpp REAL DEFAULT 0, potongan_retensi REAL DEFAULT 0,
     mode_ppn TEXT DEFAULT 'otomatis', nilai_ppn REAL DEFAULT 0, jenis_pph TEXT DEFAULT 'Tanpa PPh', tarif_pph REAL DEFAULT 0, nilai_pph REAL DEFAULT 0,
     potongan_lainnya REAL DEFAULT 0, nilai_pembayaran REAL DEFAULT 0, mata_uang TEXT DEFAULT 'IDR', kurs REAL DEFAULT 1, termin_hari REAL DEFAULT 30,
     tanggal_jatuh_tempo TEXT, status TEXT DEFAULT 'belum_bayar', tanggal_bayar TEXT, posisi_dokumen TEXT DEFAULT '', posisi_sejak TEXT,
     nomor_ordner TEXT DEFAULT '', sudah_discan INTEGER DEFAULT 0, tanggal_scan TEXT, catatan_revisi TEXT DEFAULT '', alasan_batal TEXT DEFAULT '',
     pengajuan_id TEXT, keterangan TEXT DEFAULT '', created_by TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS tagihan_kontrak ON tagihan(kontrak_id)`,
  `CREATE INDEX IF NOT EXISTS tagihan_rekanan ON tagihan(rekanan_id)`,
  `CREATE TABLE IF NOT EXISTS riwayat_posisi (id TEXT PRIMARY KEY, tagihan_id TEXT NOT NULL, dari TEXT DEFAULT '', ke TEXT DEFAULT '',
     catatan TEXT DEFAULT '', oleh TEXT DEFAULT '', waktu TEXT DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS riwayat_tagihan ON riwayat_posisi(tagihan_id)`,
  `CREATE TABLE IF NOT EXISTS pengajuan (id TEXT PRIMARY KEY, nomor TEXT NOT NULL UNIQUE, tanggal TEXT, nomor_surat_permohonan TEXT DEFAULT '',
     nomor_surat_izin TEXT DEFAULT '', catatan TEXT DEFAULT '', status TEXT DEFAULT 'aktif', tagihan_ids TEXT DEFAULT '[]',
     dibuat_oleh TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS rkd (id TEXT PRIMARY KEY, nomor TEXT NOT NULL UNIQUE, judul TEXT NOT NULL, periode_mulai TEXT, periode_selesai TEXT,
     saldo_kas_beredar REAL DEFAULT 0, nomor_surat_permohonan TEXT DEFAULT '', nomor_surat_izin TEXT DEFAULT '', tanggal_surat TEXT,
     catatan TEXT DEFAULT '', status TEXT DEFAULT 'Draft', created_by TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS rkd_item (id TEXT PRIMARY KEY, rkd_id TEXT NOT NULL, sumber TEXT NOT NULL, tagihan_id TEXT, uraian TEXT DEFAULT '',
     nilai REAL DEFAULT 0, tanggal_rencana TEXT, keterangan TEXT DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS rkd_item_rkd ON rkd_item(rkd_id)`,
];

const MIGRATE = [
  `ALTER TABLE users ADD COLUMN must_change INTEGER DEFAULT 0`,
  `ALTER TABLE tagihan ADD COLUMN dokumen TEXT DEFAULT '[]'`,
];
/* Kelengkapan dokumen tagihan (ceklis Verifikasi Dokumen) */
const DOKUMEN = ['invoice', 'bap', 'faktur', 'bupot', 'sj', 'grses', 'kontrak', 'lain'];

/* ---------------- utilitas ---------------- */
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };
const uid = () => crypto.randomUUID();
const enc = new TextEncoder();
const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10); // WIB
const num = v => { if (typeof v === 'string') v = v.trim(); const n = Number(v); return Number.isFinite(n) ? n : 0; };
const r2 = v => Math.round(num(v) * 100) / 100;
const isDate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + 'T00:00:00Z'));
const isId = v => typeof v === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(v);
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + Math.round(n) * 864e5).toISOString().slice(0, 10);

function b64(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function unb64(str) { const s = atob(str); const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; }
async function sha256(s) { return b64(await crypto.subtle.digest('SHA-256', enc.encode(s))); }
function safeEq(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
async function pbkdf2(pw, salt, iter) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256));
}
async function hashPassword(pw, env) {
  const iter = Math.min(100000, Math.max(5000, parseInt(env.PW_ITER || '10000', 10) || 10000));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${iter}$${b64(salt)}$${await pbkdf2(pw, salt, iter)}`;
}
async function verifyPassword(pw, stored) {
  const [alg, iter, salt, hash] = String(stored).split('$');
  if (alg !== 'pbkdf2') return false;
  return safeEq(await pbkdf2(pw, unb64(salt), parseInt(iter, 10)), hash);
}
function randomPassword(len = 10) {
  const abc = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(len)), x => abc[x % abc.length]).join('');
}

/* Header keamanan untuk semua jawaban (halaman, file, dan API). */
const SEC_HEADERS = {
  'strict-transport-security': 'max-age=63072000; includeSubDomains; preload',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'accelerometer=(), autoplay=(), camera=(), display-capture=(), encrypted-media=(), fullscreen=(self), geolocation=(), gyroscope=(), '
    + 'magnetometer=(), microphone=(), midi=(), payment=(), picture-in-picture=(), publickey-credentials-get=(), screen-wake-lock=(), sync-xhr=(), usb=(), xr-spatial-tracking=()',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'x-permitted-cross-domain-policies': 'none',
  'x-dns-prefetch-control': 'off',
  'origin-agent-cluster': '?1',
};
/* Kebijakan isi halaman: skrip hanya boleh jalan bila membawa nonce acak dari server. */
const csp = nonce => [
  `default-src 'none'`,
  `script-src 'self' 'nonce-${nonce}' https://cdn.jsdelivr.net`,
  `style-src 'self' 'nonce-${nonce}' https://fonts.googleapis.com`,
  `style-src-attr 'unsafe-inline'`,
  `font-src https://fonts.gstatic.com`,
  `img-src 'self' data:`,
  `connect-src 'self'`,
  `manifest-src 'self'`,
  `form-action 'self'`,
  `frame-ancestors 'none'`,
  `base-uri 'none'`,
  `object-src 'none'`,
  `upgrade-insecure-requests`,
].join('; ');
async function servePage(req, env) {
  const res = await env.ASSETS.fetch(req);
  const type = res.headers.get('content-type') || '';
  const r = new Response(type.includes('text/html') ? null : res.body, res);
  for (const [k, v] of Object.entries(SEC_HEADERS)) r.headers.set(k, v);
  if (!type.includes('text/html')) { r.headers.set('content-security-policy', "default-src 'none'; frame-ancestors 'none'"); return r; }
  const nonce = b64(crypto.getRandomValues(new Uint8Array(18))).replace(/[+/=]/g, '');
  const html = (await res.text()).replace(/<script>/g, `<script nonce="${nonce}">`).replace(/<style>/g, `<style nonce="${nonce}">`);
  r.headers.set('content-security-policy', csp(nonce));
  r.headers.set('cache-control', 'no-store');
  r.headers.delete('content-length'); r.headers.delete('etag');
  return new Response(html, { status: res.status, headers: r.headers });
}
function secure(res) {
  const r = new Response(res.body, res);
  for (const [k, v] of Object.entries(SEC_HEADERS)) r.headers.set(k, v);
  if ((r.headers.get('content-type') || '').includes('json')) r.headers.set('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
  return r;
}
function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
}
const SID = req => (new URL(req.url).protocol === 'https:' ? '__Host-tg_sid' : 'tg_sid');
function getCookie(req, name) { const m = (req.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)')); return m ? decodeURIComponent(m[1]) : ''; }
function cookie(req, value, maxAge) {
  const sec = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return `${SID(req)}=${value}; Path=/; HttpOnly; SameSite=Strict${maxAge == null ? '' : '; Max-Age=' + maxAge}${sec}`;
}

/* Bersihkan satu baris sesuai kolom yang diizinkan. */
function clean(table, row) {
  const out = {};
  for (const [c, t] of Object.entries(COLS[table])) {
    if (!(c in row)) continue;
    let v = row[c];
    if (t === 'n') v = r2(v);
    else if (t === 'b') v = v === true || v === 1 || v === '1' || /^(ya|y|true|sudah)/i.test(String(v)) ? 1 : 0;
    else if (t === 'd') { v = v ? String(v).slice(0, 10) : null; if (v && !isDate(v)) fail(400, `Tanggal tidak valid pada kolom ${c}.`); }
    else if (t === 'id') { v = v ? String(v) : null; if (v && !isId(v)) fail(400, `Data ${c} tidak valid.`); }
    else v = v == null ? '' : String(v).trim().slice(0, t === 'l' ? 2000 : 300);
    out[c] = v;
  }
  return out;
}
const insertSql = (table, row) => { const k = Object.keys(row); return [`INSERT INTO ${table} (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`, k.map(x => row[x])]; };
const updateSql = (table, id, row) => { const k = Object.keys(row); return [`UPDATE ${table} SET ${k.map(x => x + '=?').join(',')} WHERE id=?`, [...k.map(x => row[x]), id]]; };
const all = async (env, sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results;
const one = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).first();

/* Nomor urut otomatis: TG-00001, PP-0001, RKD-0001 */
async function nextSeq(env, key, n = 1) {
  const r = await env.DB.prepare(`INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = CAST(v AS INTEGER) + ? RETURNING v`)
    .bind('seq_' + key, String(n), n).first();
  return parseInt(r.v, 10) - n + 1;
}
const fmtNo = (pre, n, w) => pre + String(n).padStart(w, '0');

/* ---------------- skema & admin awal ---------------- */
let ready = null;
async function ensureSchema(env) {
  if (!env.DB) fail(500, 'Database D1 belum terhubung. Periksa pengaturan "d1_databases" di wrangler.jsonc.');
  if (!ready) ready = (async () => {
    let v = 0;
    try { const r = await env.DB.prepare(`SELECT v FROM meta WHERE k='schema'`).first(); v = r ? parseInt(r.v, 10) : 0; } catch { v = 0; }
    if (v < SCHEMA_VERSION) {
      await env.DB.batch(SCHEMA.map(s => env.DB.prepare(s)));
      for (const m of MIGRATE) { try { await env.DB.prepare(m).run(); } catch { /* kolom sudah ada */ } }
      await env.DB.prepare(`INSERT OR REPLACE INTO meta (k, v) VALUES ('schema', ?)`).bind(String(SCHEMA_VERSION)).run();
    }
    const u = await env.DB.prepare(`SELECT COUNT(*) AS n FROM users`).first();
    if (!u.n) await env.DB.prepare(`INSERT INTO users (id, username, nama, role, pass, must_change) VALUES (?, 'admin', 'Super Admin', 'superadmin', ?, 1)`)
      .bind(uid(), await hashPassword('admin123', env)).run();
  })().catch(e => { ready = null; throw e; });
  return ready;
}

async function getSettings(env) {
  const out = { ...SETTINGS_DEFAULT };
  for (const r of await all(env, `SELECT k, v FROM pengaturan`)) if (r.k in out) out[r.k] = r.v;
  return out;
}
const posisiList = s => s.posisi_dokumen.split('\n').map(x => x.trim()).filter(Boolean);

/* ---------------- sesi & hak akses ---------------- */
async function currentUser(req, env) {
  const tok = getCookie(req, SID(req));
  if (!tok) return null;
  return await env.DB.prepare(`SELECT u.id, u.username, u.nama, u.role, u.must_change FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.expires > ?`).bind(await sha256(tok), Date.now()).first() || null;
}
function need(user, roles) {
  if (!user) fail(401, 'Sesi berakhir. Silakan masuk kembali.');
  if (roles && !roles.includes(user.role)) fail(403, 'Akun Anda tidak berhak melakukan tindakan ini.');
}

/* ---------------- aturan per tabel ---------------- */
async function prepRekanan(env, r, selfId) {
  if (!r.kode_nasabah) fail(400, 'Kode Nasabah wajib diisi.');
  if (!r.nama_vendor) fail(400, 'Nama Vendor wajib diisi.');
  const d = await one(env, `SELECT id FROM rekanan WHERE kode_nasabah=? AND id<>?`, r.kode_nasabah, selfId || '');
  if (d) fail(409, `Kode Nasabah ${r.kode_nasabah} sudah dipakai rekanan lain.`);
  return r;
}
async function prepKontrak(env, r, selfId, old = {}) {
  r = { ...old, ...r };
  if (!r.nomor_kontrak) fail(400, 'Nomor Kontrak wajib diisi.');
  if (!r.rekanan_id || !await one(env, `SELECT id FROM rekanan WHERE id=?`, r.rekanan_id)) fail(400, 'Pilih rekanan untuk kontrak ini.');
  if (r.kategori && !KATEGORI.includes(r.kategori)) fail(400, 'Kategori harus BL atau BTL.');
  if (r.mata_uang && !MATA_UANG.includes(r.mata_uang)) fail(400, 'Mata uang harus IDR atau USD.');
  if (r.mata_uang === 'IDR') r.kurs = 1; else if (!(num(r.kurs) > 0)) fail(400, 'Isi kurs ke Rupiah untuk kontrak USD.');
  if (num(r.nilai_kontrak) <= 0) fail(400, 'Nilai kontrak harus lebih dari 0.');
  if (r.mulai && r.selesai && r.selesai < r.mulai) fail(400, 'Tanggal selesai kontrak tidak boleh sebelum tanggal mulai.');
  if (!r.ada_amandemen) { r.nilai_amandemen = 0; r.nomor_amandemen = ''; }
  const d = await one(env, `SELECT id FROM kontrak WHERE nomor_kontrak=? AND id<>?`, r.nomor_kontrak, selfId || '');
  if (d) fail(409, `Nomor Kontrak ${r.nomor_kontrak} sudah ada.`);
  if (selfId) {
    const t = await one(env, `SELECT COALESCE(SUM(nilai_bruto),0) AS s FROM tagihan WHERE kontrak_id=? AND status<>'batal'`, selfId);
    const nilai = r.ada_amandemen && num(r.nilai_amandemen) > 0 ? num(r.nilai_amandemen) : num(r.nilai_kontrak);
    if (t.s > nilai + 0.5) fail(400, 'Nilai kontrak lebih kecil dari total yang sudah ditagihkan.');
    if (old.rekanan_id && r.rekanan_id !== old.rekanan_id && await one(env, `SELECT id FROM tagihan WHERE kontrak_id=? LIMIT 1`, selfId))
      fail(400, 'Rekanan tidak bisa diganti karena kontrak ini sudah punya tagihan.');
  }
  delete r.id; delete r.created_at;
  return r;
}
async function prepJaminan(env, r, selfId, old = {}) {
  r = { ...old, ...r };
  if (!r.kontrak_id || !await one(env, `SELECT id FROM kontrak WHERE id=?`, r.kontrak_id)) fail(400, 'Pilih kontrak untuk jaminan ini.');
  if (!JENIS_JAMINAN.includes(r.jenis)) fail(400, 'Jenis jaminan tidak valid.');
  if (!['Open', 'Close'].includes(r.status || 'Open')) fail(400, 'Status jaminan harus Open atau Close.');
  if (r.tanggal_terbit && r.tanggal_berakhir && r.tanggal_berakhir < r.tanggal_terbit) fail(400, 'Tanggal berakhir tidak boleh sebelum tanggal terbit.');
  delete r.id; delete r.created_at;
  return r;
}

/* Hitung DPP, PPN, PPh, nilai pembayaran dan jatuh tempo. */
function hitungTagihan(r) {
  r.dpp = r2(num(r.nilai_bruto) - num(r.potongan_uang_muka));
  if (r.mode_ppn === 'otomatis') r.nilai_ppn = r2(r.dpp * 11 / 12 * 0.12);
  else if (r.mode_ppn === 'tanpa') r.nilai_ppn = 0;
  if (r.jenis_pph === 'Tanpa PPh') { r.tarif_pph = 0; r.nilai_pph = 0; }
  else if (r.jenis_pph !== 'Input Manual') r.nilai_pph = r2(r.dpp * num(r.tarif_pph) / 100);
  r.nilai_pembayaran = r2(r.dpp + num(r.nilai_ppn) - num(r.nilai_pph) - num(r.potongan_retensi) - num(r.potongan_lainnya));
  if (isDate(r.tanggal_invoice) && !r.tanggal_jatuh_tempo_manual) r.tanggal_jatuh_tempo = addDays(r.tanggal_invoice, num(r.termin_hari));
  delete r.tanggal_jatuh_tempo_manual;
  return r;
}
async function prepTagihan(env, input, selfId, old = {}, ctx = {}) {
  const r = { ...old, ...input };
  r.tanggal_jatuh_tempo_manual = 'tanggal_jatuh_tempo' in input && input.tanggal_jatuh_tempo && input.tanggal_jatuh_tempo !== old.tanggal_jatuh_tempo;
  if (!r.nomor_invoice || r.nomor_invoice.length < 4) fail(400, 'Nomor Invoice kosong/terlalu pendek (min. 4 karakter).');
  if (!isDate(r.tanggal_invoice)) fail(400, 'Tanggal Invoice wajib diisi.');
  if (!JENIS_TAGIHAN.includes(r.jenis)) fail(400, 'Jenis tagihan harus Uang Muka, Progress, atau Retensi.');
  if (!KATEGORI.includes(r.kategori)) fail(400, 'Kategori harus BL atau BTL.');
  if (!MODE_PPN.includes(r.mode_ppn)) r.mode_ppn = 'otomatis';
  if (!JENIS_PPH.includes(r.jenis_pph)) fail(400, 'Jenis PPh tidak valid.');
  if (num(r.nilai_bruto) <= 0) fail(400, 'Nilai bruto harus lebih dari 0.');
  for (const c of ['potongan_uang_muka', 'potongan_retensi', 'potongan_lainnya', 'nilai_ppn', 'nilai_pph', 'tarif_pph'])
    if (num(r[c]) < 0) fail(400, 'Nilai potongan, PPN, dan PPh tidak boleh negatif.');
  let k = null;
  if (r.kontrak_id) {
    k = ctx.kontrak?.[r.kontrak_id] || await one(env, `SELECT * FROM kontrak WHERE id=?`, r.kontrak_id);
    if (!k) fail(400, 'Kontrak tidak ditemukan.');
    r.rekanan_id = k.rekanan_id;
    r.mata_uang = k.mata_uang;
    if (!('kurs' in input) || !(num(r.kurs) > 0)) r.kurs = k.kurs;
    if (!r.no_po_sap) r.no_po_sap = k.no_po_sap;
    if (!('termin_hari' in input) && !selfId) r.termin_hari = k.termin_hari;
  }
  if (!r.rekanan_id || !(ctx.rekanan?.[r.rekanan_id] || await one(env, `SELECT id FROM rekanan WHERE id=?`, r.rekanan_id))) fail(400, 'Pilih rekanan.');
  if (!MATA_UANG.includes(r.mata_uang || 'IDR')) fail(400, 'Mata uang harus IDR atau USD.');
  if ((r.mata_uang || 'IDR') === 'IDR') r.kurs = 1; else if (!(num(r.kurs) > 0)) fail(400, 'Isi kurs ke Rupiah untuk tagihan USD.');
  hitungTagihan(r);
  if (r.nilai_pembayaran < 0) fail(400, 'Nilai pembayaran menjadi minus. Periksa potongan, PPN, dan PPh.');
  // nomor invoice ganda untuk rekanan yang sama
  const dup = await one(env, `SELECT nomor_tagihan FROM tagihan WHERE rekanan_id=? AND lower(nomor_invoice)=lower(?) AND id<>?`, r.rekanan_id, r.nomor_invoice, selfId || '');
  if (dup || ctx.seen?.has(r.rekanan_id + '|' + r.nomor_invoice.toLowerCase()))
    fail(409, `Nomor Invoice ${r.nomor_invoice} sudah pernah diinput${dup ? ' (' + dup.nomor_tagihan + ')' : ''}.`);
  ctx.seen?.add(r.rekanan_id + '|' + r.nomor_invoice.toLowerCase());
  // tidak boleh melebihi nilai kontrak
  if (k && r.status !== 'batal') {
    const t = await one(env, `SELECT COALESCE(SUM(nilai_bruto),0) AS s FROM tagihan WHERE kontrak_id=? AND status<>'batal' AND id<>?`, k.id, selfId || '');
    const pending = ctx.pending?.[k.id] || 0;
    const nilai = k.ada_amandemen && num(k.nilai_amandemen) > 0 ? num(k.nilai_amandemen) : num(k.nilai_kontrak);
    if (t.s + pending + num(r.nilai_bruto) > nilai + 0.5) fail(400, `Nilai yang ditagihkan melebihi kontrak ${k.nomor_kontrak}.`);
    if (ctx.pending) ctx.pending[k.id] = pending + num(r.nilai_bruto);
  }
  const out = {};
  for (const c of [...Object.keys(COLS.tagihan), 'dpp', 'nilai_pembayaran']) if (c in r) out[c] = r[c];
  return out;
}
async function prepRkd(env, r, selfId, old = {}) {
  r = { ...old, ...r };
  if (!r.judul) fail(400, 'Judul rencana wajib diisi.');
  if (!isDate(r.periode_mulai) || !isDate(r.periode_selesai)) fail(400, 'Isi periode mulai dan selesai.');
  if (r.periode_selesai < r.periode_mulai) fail(400, 'Periode selesai tidak boleh sebelum periode mulai.');
  if (selfId && old.status === 'Final') fail(400, 'Rencana sudah Final. Buka kembali ke Draft untuk mengubahnya.');
  const out = {};
  for (const c of Object.keys(COLS.rkd)) if (c in r) out[c] = r[c];
  return out;
}

/* ---------------- operasi data ---------------- */
async function loadData(env, user) {
  const [rekanan, kontrak, jaminan, tagihan, pengajuan, rkd, rkd_item, settings] = await Promise.all([
    all(env, `SELECT * FROM rekanan ORDER BY nama_vendor`),
    all(env, `SELECT * FROM kontrak ORDER BY tanggal_kontrak DESC, created_at DESC`),
    all(env, `SELECT * FROM jaminan ORDER BY tanggal_berakhir`),
    all(env, `SELECT * FROM tagihan ORDER BY nomor_tagihan DESC`),
    all(env, `SELECT * FROM pengajuan ORDER BY nomor DESC`),
    all(env, `SELECT * FROM rkd ORDER BY nomor DESC`),
    all(env, `SELECT * FROM rkd_item`),
    getSettings(env),
  ]);
  const users = user.role === 'superadmin' ? await all(env, `SELECT id, username, nama, role, created_at FROM users ORDER BY username`) : [];
  return { rekanan, kontrak, jaminan, tagihan, pengajuan, rkd, rkd_item, settings, users, roles: ROLES, today: today() };
}

async function insertRow(env, user, table, input) {
  need(user, WRITE[table]);
  const row = clean(table, input || {});
  const id = uid();
  let data;
  if (table === 'rekanan') data = await prepRekanan(env, row);
  else if (table === 'kontrak') data = await prepKontrak(env, row, null, { mata_uang: 'IDR', kurs: 1, kategori: 'BL', termin_hari: 30 });
  else if (table === 'jaminan') data = await prepJaminan(env, row, null, { status: 'Open' });
  else if (table === 'tagihan') {
    const s = await getSettings(env), pos = posisiList(s);
    data = await prepTagihan(env, row, null, { kategori: 'BL', jenis: 'Progress', mode_ppn: 'otomatis', jenis_pph: 'Tanpa PPh', mata_uang: 'IDR', kurs: 1, termin_hari: num(s.termin_default) });
    const p = pos.includes(input.posisi_dokumen) ? input.posisi_dokumen : pos[0] || '';
    Object.assign(data, { nomor_tagihan: fmtNo('TG-', await nextSeq(env, 'tagihan'), 5), posisi_dokumen: p, posisi_sejak: today(), created_by: user.username, status: 'belum_bayar' });
    const [sql, args] = insertSql('tagihan', { id, ...data });
    await env.DB.batch([env.DB.prepare(sql).bind(...args),
      env.DB.prepare(`INSERT INTO riwayat_posisi (id, tagihan_id, dari, ke, catatan, oleh) VALUES (?,?,?,?,?,?)`).bind(uid(), id, '', p, 'Tagihan diinput', user.username)]);
    return { ok: true, id, nomor: data.nomor_tagihan };
  } else if (table === 'rkd') {
    data = await prepRkd(env, row);
    Object.assign(data, { nomor: fmtNo('RKD-', await nextSeq(env, 'rkd'), 4), status: 'Draft', created_by: user.username });
  } else fail(404, 'Tabel tidak dikenal.');
  const [sql, args] = insertSql(table, { id, ...data });
  await env.DB.prepare(sql).bind(...args).run();
  return { ok: true, id };
}

async function updateRow(env, user, table, id, input) {
  need(user, WRITE[table]);
  if (!isId(id)) fail(400, 'Data tidak valid.');
  const old = await one(env, `SELECT * FROM ${table} WHERE id=?`, id);
  if (!old) fail(404, 'Data tidak ditemukan.');
  const row = clean(table, input || {});
  let data;
  if (table === 'rekanan') data = await prepRekanan(env, { ...old, ...row }, id), delete data.id, delete data.created_at;
  else if (table === 'kontrak') data = await prepKontrak(env, row, id, old);
  else if (table === 'jaminan') data = await prepJaminan(env, row, id, old);
  else if (table === 'tagihan') {
    if (old.status === 'batal') fail(400, 'Tagihan sudah dibatalkan. Pulihkan dulu sebelum mengubahnya.');
    if (old.status === 'sudah_bayar' && user.role !== 'superadmin') fail(403, 'Tagihan yang sudah lunas hanya bisa diubah Super Admin.');
    data = await prepTagihan(env, row, id, old);
    data.updated_at = new Date().toISOString();
  } else if (table === 'rkd') data = await prepRkd(env, row, id, old);
  else fail(404, 'Tabel tidak dikenal.');
  const [sql, args] = updateSql(table, id, data);
  await env.DB.prepare(sql).bind(...args).run();
  return { ok: true };
}

async function deleteRow(env, user, table, id) {
  need(user, REMOVE[table]);
  if (!isId(id)) fail(400, 'Data tidak valid.');
  if (table === 'rekanan') {
    if (await one(env, `SELECT id FROM kontrak WHERE rekanan_id=? LIMIT 1`, id) || await one(env, `SELECT id FROM tagihan WHERE rekanan_id=? LIMIT 1`, id))
      fail(400, 'Rekanan ini masih punya kontrak atau tagihan. Hapus data tersebut lebih dulu.');
  } else if (table === 'kontrak') {
    if (await one(env, `SELECT id FROM tagihan WHERE kontrak_id=? LIMIT 1`, id)) fail(400, 'Kontrak ini masih punya tagihan. Hapus tagihannya lebih dulu.');
    await env.DB.prepare(`DELETE FROM jaminan WHERE kontrak_id=?`).bind(id).run();
  } else if (table === 'tagihan') {
    const t = await one(env, `SELECT status, pengajuan_id FROM tagihan WHERE id=?`, id);
    if (t && t.pengajuan_id && t.status !== 'batal') fail(400, 'Tagihan ini ada di pengajuan pembayaran. Batalkan pengajuannya lebih dulu.');
    await env.DB.batch([env.DB.prepare(`DELETE FROM riwayat_posisi WHERE tagihan_id=?`).bind(id), env.DB.prepare(`DELETE FROM rkd_item WHERE tagihan_id=?`).bind(id)]);
  } else if (table === 'rkd') {
    const r = await one(env, `SELECT status FROM rkd WHERE id=?`, id);
    if (r && r.status === 'Final' && user.role !== 'superadmin') fail(400, 'Rencana Final hanya bisa dihapus Super Admin.');
    await env.DB.prepare(`DELETE FROM rkd_item WHERE rkd_id=?`).bind(id).run();
  } else if (table !== 'jaminan') fail(404, 'Tabel tidak dikenal.');
  await env.DB.prepare(`DELETE FROM ${table} WHERE id=?`).bind(id).run();
  return { ok: true };
}

/* Impor Excel: semua baris diperiksa dulu; bila ada yang salah tidak ada yang disimpan. */
async function importRows(env, user, table, rows) {
  need(user, WRITE[table]);
  if (!Array.isArray(rows) || !rows.length) fail(400, 'Tidak ada baris untuk diimpor.');
  if (rows.length > 2000) fail(400, 'Maksimal 2.000 baris sekali impor.');
  const errors = [], ready = [];
  const rek = await all(env, `SELECT id, kode_nasabah FROM rekanan`);
  const rekByKode = Object.fromEntries(rek.map(r => [r.kode_nasabah.toLowerCase(), r.id]));
  const kon = await all(env, `SELECT * FROM kontrak`);
  const ctx = { kontrak: Object.fromEntries(kon.map(k => [k.id, k])), rekanan: Object.fromEntries(rek.map(r => [r.id, 1])), pending: {}, seen: new Set() };
  const konByNo = Object.fromEntries(kon.map(k => [k.nomor_kontrak.toLowerCase(), k.id]));
  const s = await getSettings(env), pos = posisiList(s);
  const seenKode = new Set(), seenKontrak = new Set();
  for (let i = 0; i < rows.length; i++) {
    const src = rows[i] || {};
    try {
      if (table === 'rekanan') {
        const r = clean('rekanan', src);
        const key = (r.kode_nasabah || '').toLowerCase();
        if (seenKode.has(key)) fail(400, `Kode Nasabah ${r.kode_nasabah} muncul dua kali di file.`);
        seenKode.add(key);
        ready.push({ id: uid(), ...(await prepRekanan(env, r)) });
      } else if (table === 'kontrak') {
        const r = clean('kontrak', { ...src, rekanan_id: rekByKode[String(src.kode_nasabah || '').trim().toLowerCase()] || null });
        if (!r.rekanan_id) fail(400, `Kode Nasabah "${src.kode_nasabah || ''}" tidak ada di Master Rekanan.`);
        const key = (r.nomor_kontrak || '').toLowerCase();
        if (seenKontrak.has(key)) fail(400, `Nomor Kontrak ${r.nomor_kontrak} muncul dua kali di file.`);
        seenKontrak.add(key);
        ready.push({ id: uid(), ...(await prepKontrak(env, r, null, { mata_uang: 'IDR', kurs: 1, kategori: 'BL', termin_hari: 30 })) });
      } else if (table === 'tagihan') {
        const kid = src.nomor_kontrak ? konByNo[String(src.nomor_kontrak).trim().toLowerCase()] : null;
        if (src.nomor_kontrak && !kid) fail(400, `Nomor Kontrak "${src.nomor_kontrak}" tidak ada di Data Kontrak.`);
        const rid = kid ? null : rekByKode[String(src.kode_nasabah || '').trim().toLowerCase()];
        if (!kid && !rid) fail(400, `Isi Nomor Kontrak atau Kode Nasabah yang terdaftar.`);
        const r = clean('tagihan', { ...src, kontrak_id: kid, rekanan_id: rid });
        const d = await prepTagihan(env, r, null, { kategori: 'BL', jenis: 'Progress', mode_ppn: 'otomatis', jenis_pph: 'Tanpa PPh', mata_uang: 'IDR', kurs: 1, termin_hari: num(s.termin_default) }, ctx);
        ready.push({ id: uid(), ...d, posisi_dokumen: pos.includes(src.posisi_dokumen) ? src.posisi_dokumen : pos[0] || '', posisi_sejak: today(), created_by: user.username, status: 'belum_bayar' });
      } else fail(400, 'Impor tidak tersedia untuk data ini.');
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      errors.push(`Baris ${i + 2}: ${e.message}`);
      if (errors.length >= 50) break;
    }
  }
  if (errors.length) return { ok: false, errors };
  if (table === 'tagihan') {
    const start = await nextSeq(env, 'tagihan', ready.length);
    ready.forEach((r, i) => { r.nomor_tagihan = fmtNo('TG-', start + i, 5); });
  }
  const stm = [];
  for (const r of ready) {
    const [sql, args] = insertSql(table, r);
    stm.push(env.DB.prepare(sql).bind(...args));
    if (table === 'tagihan') stm.push(env.DB.prepare(`INSERT INTO riwayat_posisi (id, tagihan_id, dari, ke, catatan, oleh) VALUES (?,?,?,?,?,?)`).bind(uid(), r.id, '', r.posisi_dokumen, 'Diimpor dari Excel', user.username));
  }
  for (let i = 0; i < stm.length; i += 90) await env.DB.batch(stm.slice(i, i + 90));
  return { ok: true, jumlah: ready.length };
}

/* ---------------- aksi khusus tagihan ---------------- */
const cleanIds = ids => { if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every(isId)) fail(400, 'Pilih tagihan terlebih dahulu.'); return [...new Set(ids)]; };
const inList = ids => ids.map(() => '?').join(',');

async function pindahPosisi(env, user, b) {
  need(user, KEUANGAN);
  const ids = cleanIds(b.ids), ke = String(b.ke || '').trim(), catatan = String(b.catatan || '').trim().slice(0, 1000);
  const pos = posisiList(await getSettings(env));
  if (!pos.includes(ke)) fail(400, 'Posisi dokumen tidak dikenal.');
  if (/^revisi/i.test(ke) && !catatan) fail(400, 'Catatan Revisi wajib diisi saat memindahkan ke posisi Revisi.');
  const ordner = String(b.nomor_ordner || '').trim().slice(0, 100);
  const rows = await all(env, `SELECT id, posisi_dokumen, status FROM tagihan WHERE id IN (${inList(ids)})`, ...ids);
  const stm = [];
  for (const t of rows) {
    if (t.status === 'batal') continue;
    const set = { posisi_dokumen: ke, posisi_sejak: today(), updated_at: new Date().toISOString() };
    if (/^revisi/i.test(ke)) set.catatan_revisi = catatan;
    if (ordner) set.nomor_ordner = ordner;
    const [sql, args] = updateSql('tagihan', t.id, set);
    stm.push(env.DB.prepare(sql).bind(...args));
    stm.push(env.DB.prepare(`INSERT INTO riwayat_posisi (id, tagihan_id, dari, ke, catatan, oleh) VALUES (?,?,?,?,?,?)`).bind(uid(), t.id, t.posisi_dokumen, ke, catatan, user.username));
  }
  for (let i = 0; i < stm.length; i += 90) await env.DB.batch(stm.slice(i, i + 90));
  return { ok: true, jumlah: stm.length / 2 };
}
async function tandaiLunas(env, user, b) {
  need(user, KEUANGAN);
  const ids = cleanIds(b.ids);
  if (!isDate(b.tanggal_bayar)) fail(400, 'Tanggal pembayaran wajib diisi.');
  const r = await env.DB.prepare(`UPDATE tagihan SET status='sudah_bayar', tanggal_bayar=?, updated_at=? WHERE status='belum_bayar' AND id IN (${inList(ids)})`)
    .bind(b.tanggal_bayar, new Date().toISOString(), ...ids).run();
  return { ok: true, jumlah: r.meta?.changes ?? ids.length };
}
async function batalLunas(env, user, id) {
  need(user, ['superadmin']);
  await env.DB.prepare(`UPDATE tagihan SET status='belum_bayar', tanggal_bayar=NULL WHERE id=? AND status='sudah_bayar'`).bind(id).run();
  return { ok: true };
}
async function batalTagihan(env, user, id, b) {
  need(user, KEUANGAN);
  const alasan = String(b.alasan || '').trim().slice(0, 1000);
  if (!alasan) fail(400, 'Isi alasan pembatalan.');
  const t = await one(env, `SELECT status, pengajuan_id FROM tagihan WHERE id=?`, id);
  if (!t) fail(404, 'Tagihan tidak ditemukan.');
  if (t.status === 'sudah_bayar') fail(400, 'Tagihan yang sudah lunas tidak bisa dibatalkan.');
  await env.DB.batch([
    env.DB.prepare(`UPDATE tagihan SET status='batal', alasan_batal=?, pengajuan_id=NULL, updated_at=? WHERE id=?`).bind(alasan, new Date().toISOString(), id),
    env.DB.prepare(`INSERT INTO riwayat_posisi (id, tagihan_id, dari, ke, catatan, oleh) VALUES (?,?,?,?,?,?)`).bind(uid(), id, '', 'Dibatalkan', alasan, user.username)]);
  return { ok: true };
}
async function pulihkanTagihan(env, user, id) {
  need(user, KEUANGAN);
  const t = await one(env, `SELECT * FROM tagihan WHERE id=?`, id);
  if (!t || t.status !== 'batal') fail(400, 'Tagihan ini tidak dalam status batal.');
  await prepTagihan(env, {}, id, { ...t, status: 'belum_bayar' }); // cek ulang batas kontrak
  await env.DB.batch([
    env.DB.prepare(`UPDATE tagihan SET status='belum_bayar', alasan_batal='', updated_at=? WHERE id=?`).bind(new Date().toISOString(), id),
    env.DB.prepare(`INSERT INTO riwayat_posisi (id, tagihan_id, dari, ke, catatan, oleh) VALUES (?,?,?,?,?,?)`).bind(uid(), id, 'Dibatalkan', t.posisi_dokumen, 'Tagihan dipulihkan', user.username)]);
  return { ok: true };
}

/* Pengajuan (permohonan) pembayaran: mengelompokkan tagihan yang akan dibayar. */
async function buatPengajuan(env, user, b) {
  need(user, KEUANGAN);
  const ids = cleanIds(b.ids);
  const rows = await all(env, `SELECT id, nomor_tagihan, status, pengajuan_id FROM tagihan WHERE id IN (${inList(ids)})`, ...ids);
  if (rows.length !== ids.length) fail(400, 'Sebagian tagihan tidak ditemukan.');
  const bad = rows.find(t => t.status !== 'belum_bayar' || t.pengajuan_id);
  if (bad) fail(400, `${bad.nomor_tagihan} sudah diajukan, lunas, atau dibatalkan.`);
  const tanggal = isDate(b.tanggal) ? b.tanggal : today();
  const id = uid(), nomor = fmtNo('PP-', await nextSeq(env, 'pengajuan'), 4);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO pengajuan (id, nomor, tanggal, nomor_surat_permohonan, nomor_surat_izin, catatan, tagihan_ids, dibuat_oleh) VALUES (?,?,?,?,?,?,?,?)`)
      .bind(id, nomor, tanggal, String(b.nomor_surat_permohonan || '').slice(0, 200), String(b.nomor_surat_izin || '').slice(0, 200),
        String(b.catatan || '').slice(0, 2000), JSON.stringify(ids), user.username),
    env.DB.prepare(`UPDATE tagihan SET pengajuan_id=? WHERE id IN (${inList(ids)})`).bind(id, ...ids)]);
  return { ok: true, id, nomor };
}
async function ubahPengajuan(env, user, id, b) {
  need(user, KEUANGAN);
  const p = await one(env, `SELECT * FROM pengajuan WHERE id=?`, id);
  if (!p) fail(404, 'Pengajuan tidak ditemukan.');
  if (p.status !== 'aktif') fail(400, 'Pengajuan ini sudah dibatalkan.');
  await env.DB.prepare(`UPDATE pengajuan SET tanggal=?, nomor_surat_permohonan=?, nomor_surat_izin=?, catatan=? WHERE id=?`)
    .bind(isDate(b.tanggal) ? b.tanggal : p.tanggal, String(b.nomor_surat_permohonan ?? p.nomor_surat_permohonan).slice(0, 200),
      String(b.nomor_surat_izin ?? p.nomor_surat_izin).slice(0, 200), String(b.catatan ?? p.catatan).slice(0, 2000), id).run();
  return { ok: true };
}
async function batalPengajuan(env, user, id) {
  need(user, KEUANGAN);
  const p = await one(env, `SELECT * FROM pengajuan WHERE id=?`, id);
  if (!p || p.status !== 'aktif') fail(400, 'Pengajuan tidak ditemukan atau sudah dibatalkan.');
  const lunas = await one(env, `SELECT nomor_tagihan FROM tagihan WHERE pengajuan_id=? AND status='sudah_bayar' LIMIT 1`, id);
  if (lunas) fail(400, `${lunas.nomor_tagihan} di pengajuan ini sudah lunas. Pengajuan tidak bisa dibatalkan.`);
  await env.DB.batch([
    env.DB.prepare(`UPDATE pengajuan SET status='batal' WHERE id=?`).bind(id),
    env.DB.prepare(`UPDATE tagihan SET pengajuan_id=NULL WHERE pengajuan_id=?`).bind(id)]);
  return { ok: true };
}

/* Rencana Kebutuhan Dana: isi item (tagihan + item manual), finalisasi, buka kembali. */
async function simpanItemRkd(env, user, id, items) {
  need(user, KEUANGAN);
  const r = await one(env, `SELECT status FROM rkd WHERE id=?`, id);
  if (!r) fail(404, 'Rencana tidak ditemukan.');
  if (r.status === 'Final') fail(400, 'Rencana sudah Final. Buka kembali ke Draft untuk mengubahnya.');
  if (!Array.isArray(items) || items.length > 1000) fail(400, 'Daftar item tidak valid.');
  const stm = [env.DB.prepare(`DELETE FROM rkd_item WHERE rkd_id=?`).bind(id)];
  const seen = new Set();
  for (const it of items) {
    if (it.sumber === 'tagihan') {
      if (!isId(it.tagihan_id) || seen.has(it.tagihan_id)) continue;
      seen.add(it.tagihan_id);
      const t = await one(env, `SELECT nilai_pembayaran, kurs, nomor_invoice FROM tagihan WHERE id=?`, it.tagihan_id);
      if (!t) continue;
      stm.push(env.DB.prepare(`INSERT INTO rkd_item (id, rkd_id, sumber, tagihan_id, uraian, nilai, tanggal_rencana, keterangan) VALUES (?,?,?,?,?,?,?,?)`)
        .bind(uid(), id, 'tagihan', it.tagihan_id, t.nomor_invoice, r2(t.nilai_pembayaran * (t.kurs || 1)), isDate(it.tanggal_rencana) ? it.tanggal_rencana : null, String(it.keterangan || '').slice(0, 500)));
    } else {
      const uraian = String(it.uraian || '').trim().slice(0, 300);
      if (!uraian) fail(400, 'Uraian item manual wajib diisi.');
      if (num(it.nilai) <= 0) fail(400, `Nilai item "${uraian}" harus lebih dari 0.`);
      stm.push(env.DB.prepare(`INSERT INTO rkd_item (id, rkd_id, sumber, tagihan_id, uraian, nilai, tanggal_rencana, keterangan) VALUES (?,?,?,?,?,?,?,?)`)
        .bind(uid(), id, 'manual', null, uraian, r2(it.nilai), isDate(it.tanggal_rencana) ? it.tanggal_rencana : null, String(it.keterangan || '').slice(0, 500)));
    }
  }
  for (let i = 0; i < stm.length; i += 90) await env.DB.batch(stm.slice(i, i + 90));
  return { ok: true };
}
async function statusRkd(env, user, id, status) {
  need(user, KEUANGAN);
  if (!['Draft', 'Final'].includes(status)) fail(400, 'Status tidak valid.');
  const r = await one(env, `SELECT status FROM rkd WHERE id=?`, id);
  if (!r) fail(404, 'Rencana tidak ditemukan.');
  if (status === 'Final' && !(await one(env, `SELECT id FROM rkd_item WHERE rkd_id=? LIMIT 1`, id))) fail(400, 'Tambahkan minimal satu item sebelum finalisasi.');
  await env.DB.prepare(`UPDATE rkd SET status=? WHERE id=?`).bind(status, id).run();
  return { ok: true };
}

/* ---------------- pengguna ---------------- */
const cleanUsername = s => String(s || '').trim().toLowerCase();
const LEMAH = ['admin123', 'password', 'password1', '12345678', '123456789', 'qwerty123', 'rahasia123', 'bismillah'];
function cekSandi(pw, username) {
  pw = String(pw || '');
  if (pw.length < 8) fail(400, 'Kata sandi minimal 8 karakter.');
  if (pw.length > 128) fail(400, 'Kata sandi terlalu panjang.');
  if (!/[a-zA-Z]/.test(pw) || !/\d/.test(pw)) fail(400, 'Kata sandi harus berisi huruf dan angka.');
  if (username && pw.toLowerCase().includes(String(username).toLowerCase())) fail(400, 'Kata sandi tidak boleh mengandung username.');
  if (LEMAH.includes(pw.toLowerCase())) fail(400, 'Kata sandi terlalu mudah ditebak. Gunakan yang lain.');
}
async function createUser(env, me, b) {
  need(me, ['superadmin']);
  const username = cleanUsername(b.username), pw = String(b.password || '');
  if (!/^[a-z0-9._-]{3,32}$/.test(username)) fail(400, 'Username 3-32 karakter: huruf kecil, angka, titik, garis bawah, atau tanda minus.');
  if (!ROLES[b.role]) fail(400, 'Peran tidak valid.');
  cekSandi(pw, username);
  if (await one(env, `SELECT id FROM users WHERE username=?`, username)) fail(409, 'Username sudah dipakai.');
  await env.DB.prepare(`INSERT INTO users (id, username, nama, role, pass, must_change) VALUES (?,?,?,?,?,1)`)
    .bind(uid(), username, String(b.nama || '').slice(0, 120), b.role, await hashPassword(pw, env)).run();
  return { ok: true };
}
const superCount = async env => (await one(env, `SELECT COUNT(*) AS n FROM users WHERE role='superadmin'`)).n;
async function updateUser(env, me, id, b) {
  need(me, ['superadmin']);
  const u = await one(env, `SELECT * FROM users WHERE id=?`, id);
  if (!u) fail(404, 'Pengguna tidak ditemukan.');
  const role = b.role ?? u.role;
  if (!ROLES[role]) fail(400, 'Peran tidak valid.');
  if (u.id === me.id && role !== u.role) fail(400, 'Anda tidak dapat mengubah peran akun Anda sendiri.');
  await env.DB.batch([
    env.DB.prepare(`UPDATE users SET nama=?, role=? WHERE id=?`).bind(String(b.nama ?? u.nama).slice(0, 120), role, id),
    ...(role !== u.role ? [env.DB.prepare(`DELETE FROM sessions WHERE user_id=?`).bind(id)] : [])]);
  return { ok: true };
}
async function resetUser(env, me, id) {
  need(me, ['superadmin']);
  const u = await one(env, `SELECT id, username FROM users WHERE id=?`, id);
  if (!u) fail(404, 'Pengguna tidak ditemukan.');
  const pw = randomPassword(12);
  await env.DB.batch([env.DB.prepare(`UPDATE users SET pass=?, must_change=1 WHERE id=?`).bind(await hashPassword(pw, env), id),
    env.DB.prepare(`DELETE FROM sessions WHERE user_id=?`).bind(id)]);
  return { ok: true, username: u.username, password: pw };
}
async function deleteUser(env, me, id) {
  need(me, ['superadmin']);
  if (id === me.id) fail(400, 'Anda tidak dapat menghapus akun Anda sendiri.');
  const u = await one(env, `SELECT role FROM users WHERE id=?`, id);
  if (!u) fail(404, 'Pengguna tidak ditemukan.');
  if (u.role === 'superadmin' && await superCount(env) <= 1) fail(400, 'Harus ada minimal satu Super Admin.');
  await env.DB.batch([env.DB.prepare(`DELETE FROM sessions WHERE user_id=?`).bind(id), env.DB.prepare(`DELETE FROM users WHERE id=?`).bind(id)]);
  return { ok: true };
}

/* ---------------- login ---------------- */
async function tooMany(env, keys) {
  const now = Date.now();
  for (const k of keys) {
    const r = await one(env, `SELECT n, since FROM login_attempts WHERE k=?`, k);
    if (r && r.n >= (k.startsWith('ip:') ? MAX_TRY_IP : MAX_TRY) && now - r.since < LOCK_MIN * 60e3) return true;
  }
  return false;
}
async function noteFail(env, keys) {
  const now = Date.now(), win = now - LOCK_MIN * 60e3;
  await env.DB.batch(keys.map(k => env.DB.prepare(`INSERT INTO login_attempts (k, n, since) VALUES (?, 1, ?)
    ON CONFLICT(k) DO UPDATE SET n = CASE WHEN since < ? THEN 1 ELSE n + 1 END, since = CASE WHEN since < ? THEN ? ELSE since END`).bind(k, now, win, win, now)));
}
async function login(req, env) {
  const body = await req.json().catch(() => ({}));
  const username = cleanUsername(body.username), pw = String(body.password || '');
  if (!username || !pw) fail(400, 'Isi username dan kata sandi.');
  const keys = ['u:' + username, 'ip:' + (req.headers.get('cf-connecting-ip') || 'lokal')];
  if (await tooMany(env, keys)) fail(429, `Terlalu banyak percobaan masuk. Coba lagi dalam ${LOCK_MIN} menit.`);
  const u = await one(env, `SELECT * FROM users WHERE username=?`, username);
  if (!u || !(await verifyPassword(pw, u.pass))) { await noteFail(env, keys); fail(401, 'Username atau kata sandi salah.'); }
  const mustChange = u.must_change || LEMAH.includes(pw.toLowerCase()) ? 1 : 0;
  const tok = b64(crypto.getRandomValues(new Uint8Array(32))).replace(/[+/=]/g, c => ({ '+': '-', '/': '_', '=': '' }[c]));
  const remember = body.remember !== false;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO sessions (token, user_id, expires) VALUES (?,?,?)`).bind(await sha256(tok), u.id, Date.now() + (remember ? SESSION_DAYS * 864e5 : 12 * 3600e3)),
    env.DB.prepare(`DELETE FROM login_attempts WHERE k=?`).bind('u:' + username),
    env.DB.prepare(`UPDATE users SET must_change=? WHERE id=?`).bind(mustChange, u.id),
    env.DB.prepare(`DELETE FROM sessions WHERE expires < ?`).bind(Date.now())]);
  return json({ ok: true, user: { id: u.id, username: u.username, nama: u.nama, role: u.role, must_change: mustChange } }, 200, { 'set-cookie': cookie(req, tok, remember ? SESSION_DAYS * 86400 : null) });
}

/* ---------------- router ---------------- */
async function api(req, env, url) {
  const p = url.pathname.replace(/\/+$/, ''), m = req.method;
  if (m !== 'GET' && m !== 'HEAD') {
    if (req.headers.get('x-requested-with') !== 'tagihan-app') fail(403, 'Permintaan ditolak.');
    const origin = req.headers.get('origin');
    if (origin && origin !== url.origin) fail(403, 'Permintaan ditolak.');
  }
  if (p === '/api/health') return json({ ok: true, app: 'monitoring-tagihan' });
  await ensureSchema(env);
  if (p === '/api/login' && m === 'POST') return login(req, env);
  const user = await currentUser(req, env);
  const body = async () => (m === 'GET' ? {} : await req.json());
  if (p === '/api/logout' && m === 'POST') {
    const tok = getCookie(req, SID(req));
    if (tok) await env.DB.prepare(`DELETE FROM sessions WHERE token=?`).bind(await sha256(tok)).run();
    return json({ ok: true }, 200, { 'set-cookie': cookie(req, '', 0) });
  }
  if (p === '/api/me') { const s = await getSettings(env); return json({ user, settings: Object.fromEntries(PUBLIC_SETTINGS.map(k => [k, s[k]])) }); }
  need(user);
  if (p === '/api/password' && m === 'POST') {
    const b = await body(); const u = await one(env, `SELECT pass FROM users WHERE id=?`, user.id);
    if (!(await verifyPassword(String(b.old || ''), u.pass))) fail(400, 'Kata sandi lama salah.');
    cekSandi(b.new, user.username);
    if (String(b.new) === String(b.old)) fail(400, 'Kata sandi baru harus berbeda dari yang lama.');
    const tok = await sha256(getCookie(req, SID(req)));
    await env.DB.batch([env.DB.prepare(`UPDATE users SET pass=?, must_change=0 WHERE id=?`).bind(await hashPassword(String(b.new), env), user.id),
      env.DB.prepare(`DELETE FROM sessions WHERE user_id=? AND token<>?`).bind(user.id, tok)]);
    return json({ ok: true });
  }
  if (user.must_change) fail(403, 'Ganti kata sandi Anda terlebih dahulu.');
  if (p === '/api/data' && m === 'GET') return json(await loadData(env, user));
  if (p === '/api/settings' && m === 'PUT') {
    need(user, ['superadmin']);
    const b = await body(), stm = [];
    for (const k of Object.keys(SETTINGS_DEFAULT)) if (k in b) {
      if (LOGO_KEYS.includes(k)) {
        const v = String(b[k] ?? '');
        if (v && !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v)) fail(400, 'Logo harus berupa gambar PNG, JPG, atau WEBP.');
        if (v.length > 400000) fail(400, 'Ukuran logo terlalu besar (maks. sekitar 300 KB).');
        stm.push(env.DB.prepare(`INSERT INTO pengaturan (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`).bind(k, v));
        continue;
      }
      let v = String(b[k] ?? '').slice(0, k === 'posisi_dokumen' ? 3000 : 300);
      if (/_kotak$|^logo_bersihkan$/.test(k)) v = v === '1' ? '1' : '0';
      if (k === 'posisi_dokumen') { const l = v.split('\n').map(x => x.trim().slice(0, 60)).filter(Boolean); if (!l.length) fail(400, 'Isi minimal satu posisi dokumen.'); v = [...new Set(l)].join('\n'); }
      if (k === 'termin_default' || k === 'hari_akan_berakhir') v = String(Math.max(0, Math.min(365, Math.round(num(v)))));
      stm.push(env.DB.prepare(`INSERT INTO pengaturan (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`).bind(k, v));
    }
    if (stm.length) await env.DB.batch(stm);
    return json({ ok: true });
  }
  let r;
  if ((r = p.match(/^\/api\/rows\/([a-z_]+)$/)) && m === 'POST') return json(await insertRow(env, user, r[1], (await body()).row));
  if ((r = p.match(/^\/api\/import\/([a-z_]+)$/)) && m === 'POST') return json(await importRows(env, user, r[1], (await body()).rows));
  if ((r = p.match(/^\/api\/rows\/([a-z_]+)\/([A-Za-z0-9_-]+)$/))) {
    if (!COLS[r[1]]) fail(404, 'Tabel tidak dikenal.');
    if (m === 'PUT') return json(await updateRow(env, user, r[1], r[2], (await body()).row));
    if (m === 'DELETE') return json(await deleteRow(env, user, r[1], r[2]));
  }
  if (p === '/api/tagihan/pindah' && m === 'POST') return json(await pindahPosisi(env, user, await body()));
  if (p === '/api/tagihan/lunas' && m === 'POST') return json(await tandaiLunas(env, user, await body()));
  if ((r = p.match(/^\/api\/tagihan\/([A-Za-z0-9_-]+)\/(riwayat|batal|pulihkan|batal-lunas|dokumen)$/))) {
    if (r[2] === 'riwayat' && m === 'GET') return json(await all(env, `SELECT * FROM riwayat_posisi WHERE tagihan_id=? ORDER BY waktu`, r[1]));
    if (r[2] === 'batal' && m === 'POST') return json(await batalTagihan(env, user, r[1], await body()));
    if (r[2] === 'pulihkan' && m === 'POST') return json(await pulihkanTagihan(env, user, r[1]));
    if (r[2] === 'batal-lunas' && m === 'POST') return json(await batalLunas(env, user, r[1]));
    if (r[2] === 'dokumen' && m === 'POST') {
      need(user, KEUANGAN);
      const list = (await body()).dokumen;
      if (!Array.isArray(list) || list.some(x => !DOKUMEN.includes(x))) fail(400, 'Daftar dokumen tidak valid.');
      const t = await one(env, `SELECT id FROM tagihan WHERE id=?`, r[1]);
      if (!t) fail(404, 'Tagihan tidak ditemukan.');
      await env.DB.prepare(`UPDATE tagihan SET dokumen=?, updated_at=? WHERE id=?`).bind(JSON.stringify([...new Set(list)]), new Date().toISOString(), r[1]).run();
      return json({ ok: true });
    }
  }
  if (p === '/api/pengajuan' && m === 'POST') return json(await buatPengajuan(env, user, await body()));
  if ((r = p.match(/^\/api\/pengajuan\/([A-Za-z0-9_-]+)$/)) && m === 'PUT') return json(await ubahPengajuan(env, user, r[1], await body()));
  if ((r = p.match(/^\/api\/pengajuan\/([A-Za-z0-9_-]+)\/batal$/)) && m === 'POST') return json(await batalPengajuan(env, user, r[1]));
  if ((r = p.match(/^\/api\/rkd\/([A-Za-z0-9_-]+)\/items$/)) && m === 'PUT') return json(await simpanItemRkd(env, user, r[1], (await body()).items));
  if ((r = p.match(/^\/api\/rkd\/([A-Za-z0-9_-]+)\/status$/)) && m === 'POST') return json(await statusRkd(env, user, r[1], (await body()).status));
  if (p === '/api/users' && m === 'POST') return json(await createUser(env, user, await body()));
  if ((r = p.match(/^\/api\/users\/([A-Za-z0-9_-]+)$/))) {
    if (m === 'PATCH') return json(await updateUser(env, user, r[1], await body()));
    if (m === 'DELETE') return json(await deleteUser(env, user, r[1]));
  }
  if ((r = p.match(/^\/api\/users\/([A-Za-z0-9_-]+)\/reset$/)) && m === 'POST') return json(await resetUser(env, user, r[1]));
  fail(404, 'Alamat tidak ditemukan.');
}

async function handleApi(req, env, url) {
  try { return await api(req, env, url); }
  catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    const msg = String(e && e.message || e);
    if (/UNIQUE constraint failed/i.test(msg)) return json({ error: 'Data sudah ada (nomor atau kode yang sama).' }, 409);
    if (/SyntaxError|JSON/i.test(msg)) return json({ error: 'Format data tidak valid.' }, 400);
    console.error(e);
    return json({ error: 'Terjadi kesalahan di server. Coba lagi beberapa saat.' }, 500);
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) return secure(await handleApi(req, env, url));
    if (req.method !== 'GET' && req.method !== 'HEAD') return secure(new Response('Metode tidak diizinkan.', { status: 405 }));
    return servePage(req, env);
  },
};
