# Monitoring Sisipan & Sampel

Aplikasi web untuk tim desain kemasan (brand **EPI** dan **AZH**) yang menggantikan Google Sheet monitoring sisipan dan sampel.

- **Frontend:** React + Vite + TypeScript + Tailwind CSS
- **Database & login:** Supabase (Postgres + Supabase Auth)
- **Hosting:** Netlify (deploy otomatis dari GitHub)

## Fitur

| Halaman | Isi |
| --- | --- |
| **Project** | Kartu tiap project, dikelompokkan per brand (AZH / EPI): jumlah item per tahap, progres, status Full Cetak dan Project Selesai. |
| **Cari** | Pencarian global ke semua project AZH & EPI (aktif dan selesai), Sampel Belum Ada, dan arsip data terhapus. Cari nama produk, no batch, gramasi, PIC, kelompok koding, Tanggal CPB, status, atau catatan; hasil menyebut lokasi datanya. Filter brand, project, sampel pertinggal, selesai. |
| **Detail Project** | Tabel item project (satu brand). Tiap item punya **PIC**, **Tanggal CPB**, dan **Sampel Pertinggal**. Sel diedit langsung, filter per kolom, cari nama/batch, ubah/hapus massal dengan pratinjau, Rekap Monitoring, ekspor Excel. |
| **List Koding** | Kelompokkan otomatis dengan pratinjau (maks. 10 item, satu produk tidak dipecah), ubah kelompok manual, tandai sudah diserahkan, cetak, ekspor Excel. |
| **Sampel Belum Ada** | Tampilan otomatis dari item semua project yang sampel pertinggalnya **TIDAK ADA** atau **BELUM DICEK** (tidak ada daftar terpisah). Status dan catatan sampel bisa diubah langsung; yang berubah adalah item aslinya. |
| **Kualitas Data** | Indikator data bermasalah (batch duplikat, tanpa gramasi/Tanggal CPB/PIC, gramasi beda dari master, status bertentangan, belum dicek terlalu lama, terhapus/di-rollback 30 hari terakhir, tenggat) per brand, plus ringkasan AZH vs EPI dan beban kerja per PIC. |
| **Transaksi** | Setiap operasi massal (impor, ubah massal, hapus, pulihkan, kelompok koding, tulis lewat AI) tercatat beserta perubahannya. **Rollback** dengan pratinjau; nilai yang sudah diubah lagi setelahnya dilaporkan sebagai konflik dan tidak ditimpa. |
| **Arsip** | Semua data yang dihapus (web, MCP, API) beserta alasan, siapa, dan kapan. Bisa dipulihkan; project ikut memulihkan item yang terhapus bersamanya. |
| **Impor** | Impor file .xlsx lama, tampilkan pratinjau, lalu simpan. Tiap blok brand menjadi project sendiri (`EPI — SISIPAN x`, `AZH — SISIPAN x`). Batch yang sudah ada (brand + no batch, di project mana pun) dilewati. |
| **Pengaturan** | Kelola pilihan dropdown (master_options), anggota tim beserta **hak akses** (brand yang boleh dikelola; izin impor, hapus, pulihkan, rollback), akses AI, dan **master produk** per brand. |

Ikon lonceng di header menampilkan **notifikasi**: sampel tidak ada / belum dicek terlalu lama, batch duplikat, batch baru dan perubahan oleh anggota lain, status lama tidak berubah, kelompok koding siap diserahkan, produksi belum selesai, transaksi di-rollback, dan project mendekati/lewat tenggat. "Tandai semua dibaca" tersimpan per anggota.

### Aturan data

- **Satu project = satu brand.** Brand dipilih saat project dibuat dan selalu tampil di nama project (`AZH — SISIPAN 14`). Nama project unik per brand, jadi `AZH — SISIPAN 14` dan `EPI — SISIPAN 14` boleh ada bersamaan. Database menolak item yang brand-nya berbeda dari brand project, dan brand project terkunci setelah berisi item.
- **Cek duplikat lintas project.** Identitas batch = brand + no batch (huruf besar, spasi dirapikan). Saat menambah item, impor, atau lewat MCP, batch yang sudah ada di project lain ditampilkan lokasinya; tambah item manual baru tersimpan setelah dikonfirmasi, impor dan MCP melewatinya.
- **Sampel pertinggal** (`BELUM DICEK` / `ADA` / `TIDAK ADA` / `TIDAK BERLAKU`) terpisah dari Status Sampel produksi dan tidak memengaruhi Langkah Berikutnya. Item baru otomatis `BELUM DICEK`.
- **Satu sumber data.** Setiap produk/batch hanya satu record di tabel `items`. "Sampel Belum Ada" hanyalah filter `sampel_pertinggal` (tabel lama `sample_missing` tidak dipakai lagi).
- **Master produk.** Saat menambah item, nama produk disarankan dari master; alias otomatis diganti ke nama resmi, sediaan & gramasi kosong terisi dari standar, dan gramasi yang berbeda diberi peringatan.
- **Riwayat perubahan.** Trigger database mencatat setiap tambah/ubah/hapus item, project, dan master produk ke `audit_log` (kolom lama → baru, siapa, sumber: WEB / AI / API / IMPOR / PULIHKAN). Lihat lewat tombol riwayat di tiap item atau **Riwayat** di halaman project.
- **Soft delete.** Hapus selalu meminta alasan (fungsi `delete_rows`). Trigger menyalin baris yang dihapus, termasuk item yang ikut terhapus bersama project, ke `deleted_records`, dan `restore_deleted` memulihkannya.
- **Hak akses per brand.** Anggota hanya melihat dan mengelola brand yang diizinkan (RLS database; admin selalu semua). Izin impor, hapus, pulihkan, dan rollback diatur per anggota; bawaan semua kecuali rollback.
- **Transaksi.** Fungsi database `apply_item_changes`, `import_items`, `delete_rows`, dan `restore_deleted` membuat satu transaksi tercatat (tabel `transactions`) dan menandai setiap perubahan di riwayat dengan id transaksinya. `rollback_transaction` mengembalikan semuanya (pratinjau dulu).
- **Pratinjau wajib untuk perubahan massal.** Ubah massal, hapus massal, dan kelompokkan otomatis menampilkan daftar item beserta nilai lama → baru sebelum disimpan. Lewat MCP, tambah/ubah lebih dari satu baris hanya menghasilkan pratinjau sampai dipanggil ulang dengan `simpan=true`.

### Aturan otomatis

Nilai berikut dihitung di aplikasi dan tidak disimpan ke database (`src/lib/rules.ts`, `src/lib/koding.ts`):

1. **Tanggal batch** diambil dari 6 digit terakhir `no_batch` (DDMMYY). Contoh: `SKD 130426` → 13/04/2026.
2. **Status Desain** memakai `status_desain_manual` bila diisi. Jika tidak: **SUDAH ADA** bila ada file kemasan, Selesai = SUDAH, atau Kebutuhan = TIDAK PERLU. Selain itu **BELUM ADA**.
3. **Status** diperiksa berurutan: SELESAI → BELUM DITENTUKAN → AMAN → CEK KEMASAN DANAMON → PROSES CETAK → PROSES + kebutuhan.
4. **Langkah Berikutnya** diperiksa berurutan: SELESAI → TUNGGU SAMPEL DARI PRODUKSI → BUAT DESAIN DULU → SIAP DISERAHKAN KE PRODUKSI → TUNGGU KODING → SERAHKAN KE KODING.
5. **Urutan tabel** mengikuti tahap (SERAHKAN KE KODING, TUNGGU KODING, SIAP DISERAHKAN KE PRODUKSI, TUNGGU SAMPEL DARI PRODUKSI, BUAT DESAIN DULU, SELESAI), lalu nama produk, lalu no batch.

Di kolom **Status Desain**, pilih *SUDAH ADA* atau *BELUM ADA* untuk menimpa hasil otomatis (ditandai huruf **M**). Pilih *OTOMATIS* untuk kembali ke hasil otomatis.

**Kelompokkan otomatis** hanya memproses item dengan langkah *SERAHKAN KE KODING* yang belum punya kelompok. Nomor kelompok melanjutkan nomor terbesar yang sudah ada. Jika produk yang sama sudah punya kelompok yang belum diserahkan, batch barunya ikut masuk ke kelompok itu. Jika satu produk punya lebih dari 10 batch, produk itu mendapat satu kelompok sendiri dan aplikasi menampilkan peringatan.

---

## Cara deploy

### 1. Buat project Supabase

1. Masuk ke <https://supabase.com>, lalu klik **New project**. Pilih region terdekat, misalnya *Southeast Asia (Singapore)*.
2. Tunggu sampai project siap.
3. Buka **Project Settings → API**, lalu catat:
   - **Project URL**, contoh `https://abcd1234.supabase.co`
   - **anon public key**

> Jangan pernah memakai `service_role` key di aplikasi ini.

### 2. Jalankan migrasi database

1. Di Supabase, buka **SQL Editor → New query**.
2. Salin seluruh isi `supabase/migrations/20261125000000_init.sql`, tempel, lalu klik **Run**.
   Migrasi ini membuat tabel, Row Level Security, trigger audit (`updated_by`/`updated_at`), pilihan dropdown bawaan, dan Realtime untuk tabel `items`.
   Lalu jalankan file migrasi lain di folder `supabase/migrations/` dengan cara yang sama, urut sesuai nama file (mis. `…_items_pic.sql` menambah kolom PIC).
3. Buka `supabase/seed.sql` dan **ganti `admin@contoh.com` dengan email Anda**. Lalu jalankan file itu di SQL Editor dengan cara yang sama.
   Seed ini mendaftarkan Anda sebagai admin pertama dan mengisi contoh data SISIPAN 13. Kalau tidak mau data contoh, cukup jalankan bagian *1) Admin pertama*.

Jika memakai Supabase CLI: `supabase link --project-ref <ref>` lalu `supabase db push`.

#### Keamanan (RLS)

- Pengguna yang belum login tidak bisa membaca atau menulis apa pun.
- Pengguna yang sudah login hanya bisa mengakses data jika emailnya terdaftar dan aktif di tabel `team_members`, yang dikelola di menu **Pengaturan → Anggota Tim**. Jadi orang yang berhasil mendaftar sendiri tetap tidak bisa melihat data.
- Hanya **admin** yang boleh mengubah pilihan dropdown dan anggota tim.

### 3. Atur login (Supabase Auth)

1. Buka **Authentication → URL Configuration**:
   - **Site URL**: URL Netlify Anda, misalnya `https://monitoring-sisipan.netlify.app` (isi setelah langkah 5).
   - **Redirect URLs**: tambahkan URL yang sama, plus `http://localhost:5173` untuk pengembangan lokal.
2. Anggota tim bisa masuk dengan dua cara:
   - **Link email (magic link):** di halaman login pilih *Link email*. Tidak perlu kata sandi.
   - **Kata sandi:** admin membuat user di **Authentication → Users → Add user** (centang *Auto Confirm User*).
3. Setiap anggota baru juga harus ditambahkan emailnya di **Pengaturan → Anggota Tim** di aplikasi.

### 4. Push ke GitHub

```bash
git init -b main
git add .
git commit -m "Monitoring Sisipan & Sampel"
git remote add origin https://github.com/<akun>/<nama-repo>.git
git push -u origin main
```

`.env` dan `.env.local` sudah masuk `.gitignore`, jadi kunci tidak ikut ter-push.

### 5. Hubungkan repo ke Netlify

1. Masuk ke <https://app.netlify.com>, lalu pilih **Add new site → Import an existing project → GitHub**, dan pilih repo ini.
2. Pengaturan build terbaca otomatis dari `netlify.toml`:
   - Build command: `npm run build`
   - Publish directory: `dist`
   - Redirect SPA: `/*  /index.html  200`
3. Sebelum deploy, buka **Site configuration → Environment variables** dan tambahkan:

   | Key | Value |
   | --- | --- |
   | `VITE_SUPABASE_URL` | Project URL dari langkah 1 |
   | `VITE_SUPABASE_ANON_KEY` | anon public key dari langkah 1 |

4. Klik **Deploy**. Setelah selesai, salin URL situs ke **Site URL** dan **Redirect URLs** di Supabase (langkah 3).

> Variabel `VITE_*` dimasukkan ke aplikasi saat build. Setelah mengubahnya, jalankan **Deploys → Trigger deploy → Clear cache and deploy site**.

Setiap kali Anda push ke branch `main`, Netlify otomatis membangun dan men-deploy ulang aplikasi.

---

## Akses AI (MCP) & REST API

Satu **API key** per anggota (dibuat di **Pengaturan → Akses AI & API**) berlaku untuk dua jalur. Bawaannya baca saja; izin tulis dan izin hapus dicentang terpisah saat membuat kunci.
Database hanya menyimpan hash kunci (tabel `mcp_tokens`); kunci mati bila dicabut atau pemiliknya dinonaktifkan.
Kunci dikirim lewat header `Authorization: Bearer <key>`, header `X-API-Key: <key>`, atau `?key=<key>` di URL.

**MCP untuk asisten AI** (Claude, ChatGPT, Cursor, VS Code, dll.)
- Alamat: `https://<project-ref>.supabase.co/functions/v1/mcp` (Streamable HTTP, fungsi `supabase/functions/mcp`).
- Tools baca: `list_projects`, `get_project`, `search_items`, `global_search`, `get_koding_groups`, `list_missing_samples`,
  `list_products`, `get_record_history`.
- Parameter `project` menerima id, label (`AZH — SISIPAN 14`, `AZH SISIPAN 14`, `AZH 14`), atau nama/nomor saja bila hanya cocok dengan
  satu project; bila nama sama ada di dua brand, sertakan brand (atau parameter `brand`).
- `global_search`: `query` (min. 2 huruf) plus filter `brand`, `project`, `sampel_pertinggal`, `selesai`, `sertakan_terhapus`, `limit`.
  Mencari di item semua project, nama project, dan arsip `deleted_records`; tiap hasil menyebut lokasinya dan kolom yang cocok (`cocok_di`).
- `list_missing_samples`: item dengan sampel pertinggal `TIDAK ADA` (bawaan), `BELUM DICEK`, atau `semua`; filter `brand`, `project`, `query`.
- `list_products`: master produk (`brand`, `query` nama/alias/kode, `aktif` true/false/semua).
- `get_record_history`: riwayat perubahan satu item (`item_id`) atau satu project (`project`), terbaru dulu, berisi kolom lama → baru.
- Tahap 3: `get_brand_projects`, `get_sample_monitoring` (alias), `list_transactions`, `get_transaction`, `list_archive`,
  `find_duplicates`, `compare_records` (data web vs data kiriman), `validate_import` / `preview_import` (tanpa menyimpan),
  `get_data_quality_summary`, `get_missing_fields`.
- Tulis Tahap 3 (pratinjau dulu, simpan dengan `simpan=true`): `commit_import` (satu transaksi; pilih baris yang diperbarui lewat
  `perbarui`), `rollback_transaction` (butuh izin rollback), `restore_record` (butuh izin pulihkan). Setiap penyimpanan
  mengembalikan `transaction_id`.
- **Hak akses berlaku juga untuk API key**: kunci milik anggota yang dibatasi ke satu brand hanya melihat/mengubah brand itu, dan izin
  impor/hapus/pulihkan/rollback anggota berlaku di atas izin kunci (tulis/hapus).
- Tools tulis (hanya untuk API key yang dicentang **Izinkan AI menambah & mengubah data**):
  `create_project` (wajib `brand`), `update_project` (brand tidak bisa diubah), `add_items`, `update_items`, `auto_group_koding`,
  `upsert_products`. Lebih dari satu baris = pratinjau dulu (tidak ada yang tersimpan), simpan dengan `simpan=true` setelah pengguna
  setuju. `add_items` memakai brand project bila `brand` tidak diisi, menolak brand yang berbeda, melewati batch yang sudah ada di
  project mana pun (kecuali `izinkan_duplikat_lintas_proyek=true` untuk project lain), mengganti alias ke nama resmi master produk,
  mengisi sediaan/gramasi kosong dari master, dan memberi `peringatan` bila gramasi berbeda dari master. Kolom yang bisa diisi termasuk
  `tanggal_cpb` (YYYY-MM-DD) dan `sampel_pertinggal`. Nilai divalidasi seperti di aplikasi dan setiap perubahan tercatat di `updated_by`
  sebagai `<email> (via AI)` serta di riwayat perubahan. Logika tulis ada di `_shared/mutations.ts`.
- `add_missing_samples`, `update_missing_samples`, `delete_missing_samples`: **tidak dipakai lagi** (selalu mengembalikan petunjuk untuk
  memakai `add_items`/`update_items` dengan `sampel_pertinggal`).
- Tools hapus (hanya untuk API key yang dicentang **Izinkan menghapus data**): `delete_items` dan `delete_project` (khusus kunci milik
  admin; ikut menghapus semua item project). Selalu dua langkah: tanpa `konfirmasi=true` hanya pratinjau; hapus sungguhan butuh
  `konfirmasi=true` **dan** `alasan`. Maks 200 baris per panggilan.

**REST API** (Excel/Power BI, Google Sheets, skrip, aplikasi lain)
- Basis: `https://<project-ref>.supabase.co/functions/v1/api` (fungsi `supabase/functions/api`). Buka tanpa kunci untuk daftar endpoint;
  spesifikasi OpenAPI 3.1 di `/openapi.json`.
- Endpoint (GET): `/projects`, `/projects/{project}`, `/projects/{project}/items`, `/projects/{project}/koding-groups`,
  `/projects/{project}/history`, `/items`, `/items/{id}/history`, `/samples`, `/products`, `/search`.
  `{project}` boleh id, label (`AZH — SISIPAN 14`), atau nama/nomor bila hanya satu project yang cocok; tambahkan `?brand=AZH` bila nama
  sama ada di dua brand. `/items` mendukung filter `q`, `brand`, `langkah_berikutnya`, `kebutuhan`, `kelompok_koding`, `pic` (`-` = tanpa PIC),
  `sampel_pertinggal`, `selesai`, `tanpa_link_file`, serta paginasi `limit` (maks 1000) & `offset`. `/samples` = item dengan sampel
  pertinggal TIDAK ADA (`?status=BELUM DICEK` atau `semua`). `/search?q=…` = pencarian global (filter `brand`, `project`,
  `sampel_pertinggal`, `selesai`, `sertakan_terhapus`, `limit`). Tahap 3: `/transactions`, `/transactions/{id}`, `/archive`,
  `/duplicates`, `/quality`, `/missing-fields`.
- Endpoint (POST): baca saja `/compare`, `/import/validate`, `/import/preview`; menulis (butuh kunci berizin tulis, tanpa
  `?simpan=true` hanya pratinjau) `/import/commit`, `/transactions/{id}/rollback`, `/archive/{id}/restore`.
- Endpoint (DELETE, butuh kunci berizin hapus dan `?alasan=`; langsung menghapus tanpa pratinjau): `/items/{id}` atau `/items?ids=a,b`,
  `/projects/{project}` (khusus admin). Kunci tanpa izin mendapat HTTP 403.
- Contoh: `curl -H "Authorization: Bearer msm_..." https://<project-ref>.supabase.co/functions/v1/api/projects/13/items?selesai=false`

**Arsip & pemulihan.** Semua hapus (web, MCP, API) lewat fungsi database `delete_rows`; trigger menyalin baris yang dihapus ke
`deleted_records` (isi lengkap, alasan, siapa, lewat apa, kapan). Pulihkan dari menu **Arsip** di aplikasi (fungsi `restore_deleted`).

**Logika bersama.** Kedua fungsi memakai `supabase/functions/_shared/monitoring.ts`, plus salinan `src/lib/rules.ts` & `koding.ts`
di `_shared/`. Setelah mengubah kedua file itu jalankan `npm run mcp:sync` lalu deploy ulang `mcp` dan `api`; tes akan gagal bila salinannya tertinggal.

Deploy dengan Supabase CLI: `supabase functions deploy mcp --no-verify-jwt`, `supabase functions deploy api --no-verify-jwt`,
dan `supabase functions deploy admin-users`.

## Pengembangan lokal

Butuh Node.js 18 atau lebih baru.

```bash
npm install
cp .env.example .env.local   # isi URL & anon key Supabase
npm run dev                  # http://localhost:5173
npm test                     # unit test aturan otomatis
npm run build                # build produksi ke dist/
```

## Impor dari Google Sheet lama

1. Di Google Sheet, pilih **File → Download → Microsoft Excel (.xlsx)**.
2. Di aplikasi, buka menu **Impor** lalu pilih file tersebut.
3. Struktur yang dikenali:
   - **Sheet `PROJECT_SISIPAN_x`** menjadi satu project bernama `SISIPAN x`. Setiap blok diawali baris berisi `EPI` atau `AZH`, diikuti baris header yang memuat **NAMA PRODUK** dan **NO BATCH**, lalu baris data. Kalau header punya kolom **BRAND**, nilai kolom itu yang dipakai. Label `LINK FOLDER`, `FULL CETAK`, dan `PROJECT SELESAI` dibaca dari sel di sebelah kanannya.
   - **Sheet `SAMPLE_YANG_BELUM_ADA`** menjadi daftar sampel yang belum ada.
   - Kolom hasil rumus (STATUS, LANGKAH BERIKUTNYA, STATUS DESAIN, tanggal batch) diabaikan karena dihitung ulang oleh aplikasi.
   - Link di sel (hyperlink) pada kolom FILE KEMASAN ikut terbaca.
4. Periksa pratinjau. Baris berlabel *SUDAH ADA* atau *GANDA* tidak akan disimpan. Hilangkan centang pada sheet yang tidak ingin diimpor, lalu klik **Simpan ke database**.

Mengimpor file yang sama dua kali aman, karena baris duplikat selalu dilewati.

## Struktur repo

```
├── netlify.toml                 # build + redirect SPA
├── supabase/
│   ├── migrations/…_init.sql    # skema, RLS, trigger, opsi bawaan
│   └── seed.sql                 # admin pertama + contoh SISIPAN 13
└── src/
    ├── lib/
    │   ├── rules.ts             # aturan otomatis (+ rules.test.ts)
    │   ├── koding.ts            # pengelompokan koding (+ koding.test.ts)
    │   ├── excelImport.ts       # parser .xlsx lama (+ excelImport.test.ts)
    │   ├── excelExport.ts       # ekspor .xlsx & rekap
    │   ├── columns.ts           # urutan kolom tabel = urutan ekspor
    │   ├── data.ts              # akses Supabase
    │   └── useItems.ts          # state item + simpan optimistik + realtime
    ├── components/              # tabel, sel editable, auth, layout, UI
    └── pages/                   # Project, Detail, Koding, Sampel, Impor, Pengaturan
```
