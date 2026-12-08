# Rencana Pengembangan Web Monitoring Sisipan dan Sampel

Revisi 08/12/2026: **No. SJ (surat jalan) dikeluarkan dari rencana.** Tidak ada kolom No. SJ, tabel pengiriman,
pencarian/validasi/normalisasi No. SJ, maupun lampiran surat jalan. Nomor SJ yang dulu tersimpan di kolom
Catatan juga sudah dihapus dari data.

Tujuan pengembangan: data mudah dicari, tidak tercampur antarbrand, tidak tersimpan ganda, aman diperbarui,
dan mudah digunakan oleh manusia maupun AI.

## 1. Setiap brand memiliki proyek sendiri

AZH dan EPI tidak boleh berada dalam proyek yang sama.

```text
AZH — SISIPAN 14
EPI — SISIPAN 14
```

Atau bila penomorannya independen:

```text
AZH — PROYEK 14
EPI — PROYEK 9
```

Aturan wajib:

- Setiap proyek memiliki satu brand, ditentukan saat proyek dibuat.
- Brand proyek tidak dapat diganti setelah proyek berisi item.
- Item dengan brand berbeda ditolak otomatis.
- Kelompok koding hanya berisi item dari proyek dan brand yang sama.
- Import meminta pengguna memilih proyek dan brand tujuan.
- Nomor proyek boleh memakai urutan terpisah untuk AZH dan EPI.
- Nama brand selalu tampil pada judul proyek.
- Laporan boleh menggabungkan beberapa brand, tetapi penyimpanan operasionalnya tetap terpisah.

## 2. Satu sumber data utama

Setiap produk dan batch hanya memiliki satu record utama. Jangan menyimpan produk yang sama secara terpisah
pada data proyek, sampel belum ada, monitoring produksi, monitoring koding, atau daftar sampel selesai.
Semua halaman tersebut menjadi tampilan/filter dari record utama.

```text
Record produk/batch
├── informasi proyek
├── status kemasan
├── status koding
├── status produksi
└── status sampel pertinggal
```

Halaman "Sampel Belum Ada" cukup menampilkan record dengan `status_sampel_pertinggal` = TIDAK ADA atau
BELUM DICEK. Memindahkan status tidak membuat record baru.

## 3. Struktur data

### Tabel brand

- ID brand, kode brand, nama brand, status aktif

### Tabel proyek

- ID proyek, brand, nomor proyek, nama proyek
- Tanggal mulai, tanggal selesai, status proyek
- Link folder desain, PIC proyek

### Tabel item proyek

- ID item, proyek, produk, kode batch, gramasi, sediaan, kebutuhan, PIC
- Tanggal CPB
- Status desain, status kemasan, status koding, status produksi, status sampel, status selesai

### Tabel pemeriksaan sampel

- ID pemeriksaan, ID item/batch
- Status pemeriksaan, tanggal pemeriksaan, diperiksa oleh
- Lokasi sampel, jumlah sampel, kondisi sampel
- Catatan, foto/lampiran

## 4. Status khusus sampel pertinggal

Dipisahkan dari status produksi sampel. Pilihan:

- Belum dicek
- Ada
- Tidak ada
- Tidak berlaku

Informasi pendukung: tanggal dicek, dicek oleh, lokasi penyimpanan, jumlah sampel, kondisi sampel,
alasan tidak berlaku, catatan pemeriksaan, foto sampel.

"Belum dicek" tidak sama dengan belum dibuat, belum diproduksi, belum diserahkan, atau belum cek kemasan.

## 5. Pencarian global

Satu kolom pencarian ke seluruh modul: semua proyek AZH dan EPI (aktif dan selesai), produk dan batch,
sampel pertinggal, kelompok koding, catatan, dan data terhapus/diarsipkan.

Kata kunci yang diterima: nama produk, kode batch, Tanggal CPB, gramasi, nama brand, nomor proyek, PIC,
kelompok koding, status sampel, potongan kata catatan.

Hasil menunjukkan lokasi data:

```text
BIOSFERA KIDS PROMANDEL
Batch: BKL 021026
Brand: AZH
Proyek: AZH — SISIPAN 14
```

Filter: brand, proyek, rentang tanggal, status proyek, status sampel, status koding, status produksi,
status selesai, data belum lengkap, data duplikat.

## 6. Pencegahan duplikat

Periksa seluruh database sebelum menambah data. Identitas utama: `brand + kode batch`, atau
`brand + produk + kode batch` bila kode batch bisa dipakai beberapa produk.

Sebelum menyimpan, tampilkan: sudah ada dan sama persis, sudah ada tetapi berbeda, belum ada, ada di proyek
lain, ada di arsip, atau kemungkinan duplikat karena ejaan.

Pilihan untuk data yang sudah ada: lewati, perbarui data lama, gabungkan catatan, tinjau manual.

## 7. Import Excel, CSV, dan data tempel

Unggah Excel/CSV atau tempel langsung dari spreadsheet, pilih brand dan proyek tujuan, petakan kolom, lalu
periksa sebelum menyimpan.

Alur:

1. Pilih brand.
2. Pilih proyek.
3. Unggah atau tempel data.
4. Sistem membaca dan menormalkan data.
5. Sistem mencari kecocokan di seluruh database.
6. Sistem menampilkan pratinjau.
7. Pengguna menyetujui tindakan.
8. Sistem menyimpan dalam satu transaksi.
9. Sistem menampilkan laporan hasil.

Pratinjau mengelompokkan: sudah cocok, data baru, perlu diperbarui, duplikat, tidak valid, kolom tidak dikenali.

```text
21 baris diperiksa
15 sudah cocok
6 data baru
0 data perlu diperbarui
0 data tidak valid
```

## 8. Pratinjau dan konfirmasi untuk operasi massal

Tahap 1, pratinjau: apa yang ditambah/diubah/dihapus, lokasi setiap record, nilai lama dan baru, jumlah perubahan.

Tahap 2, konfirmasi: setujui, batalkan, unduh hasil pemeriksaan, atau perbaiki data dulu.

Berlaku untuk import, penambahan massal, perubahan status massal, pemindahan proyek, penghapusan,
pengelompokan koding, dan perubahan brand.

## 9. Perbandingan nilai lama dan baru

| Kolom | Data web | Data kiriman |
|---|---|---|
| Gramasi | 180 g | 150 g |
| Tanggal CPB | 08/07/2026 | 28/10/2026 |
| Status | Belum dibuat | Belum dicek |

Tindakan per baris: gunakan data web, gunakan data kiriman, lewati, tinjau manual.

## 10. Normalisasi data

Perbaikan format otomatis, hasilnya terlihat di pratinjau: huruf besar/kecil nama produk, spasi ganda,
format kode batch, format tanggal, format gramasi, variasi `caps`/`kapsul`, karakter asing, baris kosong,
teks tambahan seperti `"1"`.

Nama produk standar disimpan di master produk agar variasi ejaan tidak dianggap produk berbeda.

## 11. Master produk per brand

Isi: brand, nama produk resmi, kode produk, sediaan, gramasi standar, kemasan standar, status aktif,
alias nama produk, catatan khusus.

Item baru dapat terisi otomatis (nama standar, sediaan, gramasi, kebutuhan kemasan, template desain).
Gramasi yang berbeda dari master memunculkan peringatan.

## 12. Validasi data

- Brand, proyek, produk, kode batch, dan gramasi wajib.
- Brand item sama dengan brand proyek.
- Batch tidak boleh duplikat dalam brand yang sama.
- Tanggal CPB harus valid dan dibandingkan dengan tanggal pada kode batch.
- Status "Ada" meminta tanggal pemeriksaan; status "Tidak berlaku" meminta alasan.
- Record selesai tidak boleh memiliki proses wajib yang masih kosong.
- Item dalam kelompok koding berasal dari proyek dan brand yang sama.

## 13. Kelompok koding per proyek dan brand

- Kelompok koding tidak memiliki brand campuran.
- Nomor kelompok dapat dimulai dari 1 untuk setiap proyek.
- Satu produk dengan beberapa batch dapat tampil sebagai satu grup bila aturan bisnis mengizinkan.
- Maksimal item per kelompok dapat dikonfigurasi.
- Item yang sudah diserahkan tidak berpindah kelompok tanpa konfirmasi.
- Riwayat perubahan kelompok disimpan.

```text
AZH — SISIPAN 14 — KODING 1
```

## 14. Dashboard per brand

Dashboard AZH dan EPI (indikator sama, data terpisah): proyek aktif, item belum dicek, sampel tidak ada,
status koding, status produksi, data tidak lengkap.

Dashboard gabungan untuk manajemen: total seluruh brand, perbandingan progres AZH dan EPI, jumlah proyek
aktif, jumlah sampel belum tersedia, beban kerja per PIC, tren penyelesaian. Tidak dipakai untuk mengedit
data lintas brand.

## 15. Dashboard kualitas data

Batch duplikat, produk tanpa gramasi, data tanpa Tanggal CPB, record tanpa proyek, brand item berbeda dari
brand proyek, status saling bertentangan, data belum dicek terlalu lama, record terhapus 30 hari terakhir,
import gagal atau sebagian.

## 16. Riwayat perubahan

Setiap perubahan mencatat pengguna, waktu, nilai sebelum dan sesudah, alasan, sumber (web, import, API, AI),
ID transaksi, serta brand dan proyek terkait.

```text
08/12/2026 08:34
Gramasi: kosong → 280 g
Diubah oleh: admin@gmail.com via AI
Transaksi: Import AZH Desember
```

## 17. Soft delete dan pemulihan

Soft delete, arsip penghapusan, pratinjau target, konfirmasi, alasan penghapusan, fitur pulihkan, riwayat
penghapusan. Sebelum menghapus, tampilkan hubungan data: proyek, brand, kelompok koding, status produksi,
lampiran, catatan.

## 18. Transaksi massal dan rollback

Penambahan, perubahan, dan penghapusan massal berjalan dalam satu transaksi. Bila satu langkah gagal,
seluruhnya dibatalkan atau tersedia rollback. Setiap transaksi memiliki ID, ringkasan, daftar record,
status, tombol rollback, waktu eksekusi, dan pelaksana.

## 19. Hak akses

Izin terpisah: melihat, menambah, mengedit, import massal, hapus sementara, hapus permanen, memulihkan,
menyetujui transaksi massal, mengubah pengaturan, mengelola proyek AZH, mengelola proyek EPI.

AI dapat membaca data yang diizinkan, membuat pratinjau, mendeteksi duplikat, menjelaskan perubahan, dan
menjalankan perubahan hanya setelah persetujuan.

## 20. Lampiran dan dokumen

Per proyek atau item: foto sampel, file kemasan, desain, bukti serah koding, bukti serah produksi, dokumen
pendukung. Setiap lampiran memiliki nama file, jenis dokumen, tanggal unggah, pengunggah, versi, dan
hubungan dengan batch.

## 21. Notifikasi

Sampel belum dicek, sampel tidak tersedia, data duplikat, batch baru masuk, status terlalu lama tidak
berubah, kelompok koding siap diserahkan, produksi belum selesai, import gagal, pengguna lain mengubah data,
proyek mendekati tenggat.

## 22. API dan MCP untuk AI

Fungsi tambahan: `global_search`, `get_brand_projects`, `compare_records`, `find_duplicates`,
`validate_import`, `preview_import`, `commit_import`, `preview_update`, `commit_update`, `preview_delete`,
`commit_delete`, `rollback_transaction`, `get_record_history`, `restore_record`,
`get_data_quality_summary`, `get_missing_fields`, `get_sample_monitoring`.

Setiap hasil menyertakan ID dan jenis record, brand, proyek, produk, batch, gramasi, Tanggal CPB, status
lengkap, lokasi data, pembuat dan pengubah beserta waktunya, serta status aktif/arsip.

## 23. Tampilan antarmuka

Setiap halaman menampilkan brand, nama proyek, nama produk, batch, gramasi, Tanggal CPB, status sampel
pertinggal, status proses, PIC, dan waktu terakhir diubah.

Warna status konsisten (selalu disertai teks):

- Abu-abu: belum dicek
- Hijau: ada atau selesai
- Merah: tidak ada atau bermasalah
- Kuning: perlu tindakan
- Biru: sedang diproses
- Ungu: tidak berlaku

## 24. Migrasi data lama

1. Cadangkan seluruh database.
2. Inventarisasi proyek yang berisi dua brand.
3. Pisahkan menjadi proyek AZH dan EPI.
4. Pindahkan item sesuai brand.
5. Pertahankan ID atau catat pemetaan ID lama ke baru.
6. Pindahkan kelompok koding.
7. Pindahkan riwayat dan catatan.
8. Normalisasi produk dan batch.
9. Deteksi duplikat.
10. Verifikasi jumlah sebelum dan sesudah.
11. Minta persetujuan sebelum mengarsipkan proyek lama.
12. Simpan proyek lama dalam mode hanya-baca selama transisi.

## 25. Urutan implementasi

### Tahap 1 — paling mendesak (selesai 08/12/2026)

1. Satu proyek hanya untuk satu brand.
2. Pisahkan proyek AZH dan EPI.
3. Pencarian global.
4. Validasi duplikat lintas proyek.
5. Tanggal CPB sebagai kolom resmi.
6. Status sampel pertinggal: Belum dicek / Ada / Tidak ada / Tidak berlaku.
7. Pratinjau wajib sebelum perubahan massal.

### Tahap 2 — konsolidasi data (selesai 08/12/2026)

8. Data proyek sebagai sumber utama.
9. "Sampel Belum Ada" menjadi tampilan otomatis.
10. Master produk per brand.
11. Audit log dan soft delete.
12. Import CSV dan data tempel (melengkapi import Excel).

### Tahap 3 — keamanan dan efisiensi (selesai 08/12/2026)

13. Transaksi dan rollback.
14. Hak akses per brand.
15. Dashboard kualitas data.
16. Notifikasi.
17. Lengkapi API/MCP untuk AI.

### Sudah tersedia di aplikasi (per 08/12/2026)

- PIC per item (pilihan dropdown sendiri).
- Kelompok koding dipisah per brand EPI/AZH.
- Import Excel dengan pratinjau; duplikat project + brand + no batch dilewati.
- Hapus lewat MCP/REST API dengan izin khusus dan arsip di tabel `deleted_records`.
- Pengelompokan koding otomatis lewat MCP dengan pratinjau sebelum disimpan.
- Tahap 1 lengkap: brand per project (dijaga database), pencarian global (web, MCP `global_search`, REST `/search`),
  cek duplikat brand + no batch lintas project, kolom Tanggal CPB, status sampel pertinggal, dan pratinjau wajib
  untuk ubah/hapus massal, kelompokkan otomatis, serta tambah/ubah massal lewat MCP.
  Project yang ada sudah satu brand (SISIPAN 13 = EPI, SISIPAN 14 = AZH), jadi tidak ada item yang dipindah.
- Tahap 2 lengkap: "Sampel Belum Ada" menjadi tampilan dari item (tabel `sample_missing` tidak dipakai lagi), master produk
  per brand dengan alias (isi otomatis + peringatan gramasi), riwayat perubahan otomatis (`audit_log`), soft delete dengan
  alasan + menu Arsip untuk memulihkan, serta impor CSV/data tempel dengan pemetaan kolom, normalisasi, perbandingan
  data web vs kiriman, dan penyimpanan satu transaksi.
- Tahap 3 lengkap: transaksi tercatat untuk semua operasi massal + rollback dengan pratinjau & deteksi konflik (menu Transaksi),
  hak akses per anggota (brand + izin impor/hapus/pulihkan/rollback, ditegakkan RLS dan fungsi Edge), dashboard Kualitas Data
  (per brand + gabungan + beban kerja PIC), notifikasi di aplikasi (lonceng), tenggat project, dan tool API/MCP §22.
  Belum: notifikasi lewat email/WhatsApp (butuh layanan pengirim), lampiran dokumen (§20).

## Rekomendasi akhir

```text
Brand AZH
├── AZH — SISIPAN 14
├── AZH — SISIPAN 15
└── AZH — SISIPAN 16

Brand EPI
├── EPI — SISIPAN 10
├── EPI — SISIPAN 11
└── EPI — SISIPAN 12
```

Setiap produk/batch hanya memiliki satu record utama. Koding, produksi, kemasan, dan pemeriksaan sampel
menjadi data turunan dari record tersebut. Halaman monitoring hanya menampilkan filter berdasarkan status.

Hasilnya:

- Brand tidak tercampur.
- Batch tidak mudah terduplikasi.
- Data dapat dicari dari satu tempat.
- Import dapat diperiksa sebelum disimpan.
- Perubahan dapat dilacak dan dibatalkan.
- AI dapat bekerja lebih aman dan akurat.
