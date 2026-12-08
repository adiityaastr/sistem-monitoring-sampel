// =====================================================================
// REST API — Monitoring Sisipan & Sampel (baca; hapus untuk kunci berizin hapus;
// impor, pulihkan, rollback untuk kunci berizin tulis)
//
// Basis URL : https://<project-ref>.supabase.co/functions/v1/api
// Kunci     : API key anggota tim (Pengaturan → Akses AI & API), dikirim lewat
//             "Authorization: Bearer <key>", header "X-API-Key: <key>", atau ?key=<key>
// Format    : JSON. Berhasil → { "data": ... }, gagal → { "error": { "message": ... } }
// Dokumen   : GET /api (ringkasan) dan GET /api/openapi.json (OpenAPI 3.1, tanpa kunci)
// Hapus     : DELETE /items/{id}?alasan=…, /items?ids=a,b&alasan=…, /projects/{project}?alasan=…
//             (admin). Butuh kunci berizin hapus + alasan; data diarsipkan (bisa dipulihkan
//             dari menu Arsip). /samples tidak dipakai lagi (410).
// Project   : satu project = satu brand, label "AZH — SISIPAN 14". {project} boleh label,
//             id, atau nama/nomor bila hanya ada di satu brand; ?brand=EPI|AZH membedakan.
// Cari      : GET /search?q=... mencari di semua project, item, dan arsip data terhapus.
// Sampel    : GET /samples = item dengan sampel_pertinggal TIDAK ADA / BELUM DICEK.
// Lainnya   : GET /products (master produk), GET /items/{id}/history & /projects/{project}/history.
// Tahap 3   : GET /transactions, /transactions/{id}, /archive, /duplicates, /quality, /missing-fields;
//             POST /compare, /import/validate, /import/preview (baca-saja), /import/commit,
//             /transactions/{id}/rollback, /archive/{id}/restore (kunci berizin tulis + izin anggota).
// Hak akses : hanya brand yang boleh untuk pemilik kunci (team_members.brands) yang terlihat;
//             izin anggota impor/hapus/pulihkan/rollback berlaku di samping izin kunci.
// Logika data dipakai bersama server MCP (../_shared/monitoring.ts, mutations.ts, quality.ts).
// =====================================================================

import {
  authenticateKey,
  getKodingGroups,
  getProject,
  getRecordHistory,
  getTransaction,
  globalSearch,
  InputError,
  type ItemFilters,
  JENIS_TRANSAKSI,
  type Json,
  listArchive,
  listMissingSamples,
  listProducts,
  listProjects,
  listTransactions,
  SAMPEL_PERTINGGAL,
  searchItems,
  serviceClient,
  STATUS_TRANSAKSI,
  STEP_ORDER,
} from "../_shared/monitoring.ts";
import { deleteItems, deleteProject, deleteSamples, MAX_DELETE } from "../_shared/deletions.ts";
import { restoreRecord, rollbackTransaction } from "../_shared/mutations.ts";
import {
  commitImport,
  compareRecords,
  findDuplicates,
  getDataQualitySummary,
  getMissingFields,
  KOLOM_PENTING,
  MAX_IMPORT,
  previewImport,
  validateImport,
} from "../_shared/quality.ts";

const VERSION = "1.4.0";
const MAX_LIMIT = 1000;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-api-key, content-type, accept, x-client-info, apikey",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body, null, 1), { status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8" } });
const ok = (data: unknown) => json(200, { data });
const fail = (status: number, message: string) => json(status, { error: { status, message } });

function bool(v: string | null): boolean | undefined {
  if (v === null) return undefined;
  const s = v.trim().toLowerCase();
  if (["true", "1", "ya", "yes"].includes(s)) return true;
  if (["false", "0", "tidak", "no"].includes(s)) return false;
  throw new InputError(`Nilai boolean tidak valid: '${v}' (pakai true atau false).`);
}

function num(v: string | null, name: string): number | undefined {
  if (v === null || v.trim() === "") return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new InputError(`Parameter '${name}' harus angka ≥ 0.`);
  return n;
}

/** Body JSON untuk POST (kosong = {}). */
async function readBody(req: Request): Promise<Json> {
  const text = (await req.text()).trim();
  if (!text) return {};
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new InputError("Body harus JSON yang valid.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new InputError("Body harus berupa objek JSON.");
  return body as Json;
}

function itemFilters(sp: URLSearchParams, project?: string): ItemFilters {
  return {
    project: project ?? sp.get("project") ?? undefined,
    query: sp.get("query") ?? sp.get("q") ?? undefined,
    brand: sp.get("brand")?.toUpperCase() ?? undefined,
    langkah_berikutnya: sp.get("langkah_berikutnya")?.toUpperCase() ?? undefined,
    kebutuhan: sp.get("kebutuhan") ?? undefined,
    kelompok_koding: sp.get("kelompok_koding") ?? undefined,
    pic: sp.get("pic") ?? undefined,
    sampel_pertinggal: sp.get("sampel_pertinggal") ?? undefined,
    selesai: bool(sp.get("selesai")),
    tanpa_link_file: bool(sp.get("tanpa_link_file")),
    limit: num(sp.get("limit"), "limit"),
    offset: num(sp.get("offset"), "offset"),
  };
}

// ------------------------------------------------------------------ dokumentasi

const ENDPOINTS = [
  { path: "/projects", desc: "Semua project + brand, label ('AZH — SISIPAN 14'), jumlah item, persen selesai, jumlah per langkah. ?sembunyikan_selesai=true, ?brand=EPI|AZH" },
  {
    path: "/projects/{project}",
    desc: "Ringkasan project: rekap monitoring per kebutuhan, kelompok koding. {project} = label ('AZH — SISIPAN 14' / 'AZH SISIPAN 14'), id, atau nama/nomor bila hanya ada di satu brand; ?brand=EPI|AZH untuk membedakan.",
  },
  { path: "/projects/{project}/items", desc: "Item satu project (filter sama dengan /items; ?brand juga membedakan project)." },
  { path: "/projects/{project}/koding-groups", desc: "Kelompok koding + item. ?sertakan_sudah_diserahkan=false, ?brand=EPI|AZH" },
  {
    path: "/items",
    desc: "Cari item. Filter: project, q, brand, langkah_berikutnya, kebutuhan, kelompok_koding ('-' = tanpa), pic ('-' = tanpa), sampel_pertinggal (BELUM DICEK/ADA/TIDAK ADA/TIDAK BERLAKU), selesai, tanpa_link_file, limit (maks 1000), offset.",
  },
  {
    path: "/search?q=...",
    desc: "Pencarian global di semua project (aktif & selesai), item, dan arsip data terhapus: nama produk, no batch, gramasi, PIC, kelompok koding, catatan, sediaan, kebutuhan, status sampel, sampel pertinggal, Tanggal CPB (YYYY-MM-DD atau DD/MM/YYYY), brand, label/nomor project. Filter: brand, project, sampel_pertinggal, selesai, sertakan_terhapus (bawaan true), limit (bawaan 50, maks 1000).",
  },
  {
    path: "/samples",
    desc: "Sampel Belum Ada = item yang sampel_pertinggal-nya TIDAK ADA (bawaan) / BELUM DICEK. Filter: status (TIDAK ADA, BELUM DICEK, semua), brand, project, q, limit (bawaan & maks 1000), offset.",
  },
  { path: "/products", desc: "Master produk per brand (nama resmi, kode, sediaan, gramasi, kemasan, alias). Filter: brand, q (nama/alias/kode), aktif (true bawaan, false, semua)." },
  { path: "/items/{id}/history", desc: "Riwayat perubahan satu item (siapa, kapan, sumber, nilai lama → baru), terbaru dulu. ?limit (bawaan 50, maks 300)." },
  { path: "/projects/{project}/history", desc: "Riwayat perubahan project beserta semua itemnya, terbaru dulu. ?brand, ?limit (bawaan 50, maks 300)." },
  {
    path: "DELETE /items/{id}?alasan=… atau /items?ids=a,b&alasan=…",
    desc: `Hapus item (maks ${MAX_DELETE}). Butuh kunci berizin hapus dan alasan; data diarsipkan dan bisa dipulihkan dari menu Arsip di aplikasi.`,
  },
  { path: "DELETE /projects/{project}?alasan=…", desc: "Hapus project beserta semua item. Khusus kunci milik admin dengan izin hapus; wajib alasan; bisa dipulihkan dari menu Arsip." },
  { path: "DELETE /samples", desc: "Tidak dipakai lagi (HTTP 410): ubah sampel_pertinggal item lewat aplikasi/MCP update_items, atau hapus item lewat DELETE /items." },
  {
    path: "/transactions",
    desc: `Transaksi (operasi massal tercatat), terbaru dulu. Filter: project, brand, jenis (${JENIS_TRANSAKSI.join("/")}), status (${STATUS_TRANSAKSI.join("/")}), limit (bawaan 50, maks 200).`,
  },
  { path: "/transactions/{id}", desc: "Detail transaksi: header + setiap perubahan (nama produk, batch, project, nilai lama → baru). ?limit (bawaan 500, maks 2000)." },
  {
    path: "POST /transactions/{id}/rollback?simpan=true",
    desc: "Rollback satu transaksi. Tanpa simpan=true = pratinjau (rencana + konflik). Butuh kunci berizin tulis + izin anggota 'Rollback transaksi' + akses brand.",
  },
  { path: "/archive", desc: "Arsip data terhapus. Filter: brand, table (item/project/produk/sampel), q, sertakan_dipulihkan (bawaan false), limit (bawaan 50, maks 1000)." },
  {
    path: "POST /archive/{arsip_id}/restore?simpan=true",
    desc: "Pulihkan satu arsip (project beserta item; ?sertakan_item=false untuk project saja). Tanpa simpan=true = pratinjau. Butuh kunci berizin tulis + izin anggota 'Pulihkan dari Arsip'.",
  },
  { path: "/duplicates", desc: "Batch duplikat (brand + no batch) lintas project beserta lokasinya. Filter: brand, project, sertakan_kemungkinan (true = juga produk sama + tanggal batch sama, tulisan batch beda), limit." },
  { path: "/quality", desc: "Ringkasan kualitas data (jumlah + contoh per masalah). Filter: brand, project, contoh (bawaan 5, maks 50)." },
  { path: "/missing-fields", desc: `Item dengan kolom penting kosong. Filter: project, brand, fields (dipisah koma: ${KOLOM_PENTING.join(", ")}), limit, offset.` },
  { path: "POST /compare", desc: "Bandingkan per kolom. Body JSON: {item_ids: [2–20 id]} atau {records: [...baris seperti add_items], project?, brand?} (data web vs data kiriman). Baca-saja." },
  {
    path: "POST /import/validate · /import/preview · /import/commit?simpan=true",
    desc: `Impor ke satu project. Body JSON: {project, brand?, rows: [...maks ${MAX_IMPORT} baris, kolom seperti add_items], perbarui?: [no batch / id / urutan] | 'semua', izinkan_duplikat_lintas_proyek?, label?}. validate/preview tidak menyimpan; commit (butuh kunci berizin tulis + izin anggota 'Impor & tambah massal') menyimpan dalam satu transaksi.`,
  },
];

function openApi(base: string) {
  const projectParam = {
    name: "project",
    in: "path",
    required: true,
    description: "Label project ('AZH — SISIPAN 14' / 'AZH SISIPAN 14'), id, atau nama/nomor ('SISIPAN 14' / '14') bila hanya ada di satu brand.",
    schema: { type: "string" },
  };
  const q = (name: string, description: string, schema: Record<string, unknown> = { type: "string" }) => ({ name, in: "query", required: false, description, schema });
  const brandParam = q("brand", "Brand (EPI/AZH); juga membedakan project bernama sama.", { type: "string", enum: ["EPI", "AZH"] });
  const pertinggalParam = q("sampel_pertinggal", "Status sampel pertinggal.", { type: "string", enum: [...SAMPEL_PERTINGGAL] });
  const itemParams = [
    q("q", "Potongan nama produk atau no batch."),
    brandParam,
    q("langkah_berikutnya", "Langkah berikutnya.", { type: "string", enum: STEP_ORDER }),
    q("kebutuhan", "BUAT BARU, GANTI CODING, GANTI KEMASAN, PERBAIKI DESAIN, TIDAK PERLU, BELUM DITENTUKAN."),
    q("kelompok_koding", "Mis. 'KODING 2'; '-' untuk item tanpa kelompok."),
    q("pic", "Potongan nama PIC (penanggung jawab); '-' untuk item tanpa PIC."),
    pertinggalParam,
    q("selesai", "true = kolom Selesai SUDAH; false = belum.", { type: "boolean" }),
    q("tanpa_link_file", "true = hanya item tanpa link file kemasan.", { type: "boolean" }),
    q("limit", `Maks. item per halaman (1–${MAX_LIMIT}, bawaan 100).`, { type: "integer", minimum: 1, maximum: MAX_LIMIT }),
    q("offset", "Lewati sejumlah item (paginasi).", { type: "integer", minimum: 0 }),
  ];
  const res = { "200": { description: "Berhasil. Isi ada di properti 'data'." }, "401": { description: "API key tidak valid." }, "404": { description: "Project tidak ditemukan." } };
  const delRes = { ...res, "400": { description: "Parameter tidak valid, mis. alasan kosong." }, "403": { description: "Kunci tidak punya izin hapus / bukan admin." } };
  const goneRes = { "410": { description: "Tidak dipakai lagi: 'Sampel Belum Ada' kini tampilan item (sampel_pertinggal)." } };
  const idParam = { name: "id", in: "path", required: true, description: "Id baris.", schema: { type: "string" } };
  const idsParam = { name: "ids", in: "query", required: true, description: `Daftar id dipisah koma (maks ${MAX_DELETE}).`, schema: { type: "string" } };
  const alasanParam = { name: "alasan", in: "query", required: true, description: "Alasan penghapusan (wajib, maks 500 karakter).", schema: { type: "string", minLength: 1, maxLength: 500 } };
  const historyLimit = q("limit", "Maks. entri riwayat (1–300, bawaan 50).", { type: "integer", minimum: 1, maximum: 300 });
  const writeRes = { ...res, "400": { description: "Parameter/body tidak valid." }, "403": { description: "Kunci tanpa izin tulis, izin anggota kurang, atau brand tidak boleh." } };
  const simpanParam = q("simpan", "true = jalankan; tanpa ini hanya pratinjau.", { type: "boolean" });
  const rowSchema = { type: "object", description: "Satu baris item; nama kolom sama dengan MCP add_items (wajib nama_produk).", additionalProperties: true };
  const jsonBody = (schema: Record<string, unknown>) => ({ required: true, content: { "application/json": { schema } } });
  const importBody = (withCommit: boolean) =>
    jsonBody({
      type: "object",
      required: ["project", "rows"],
      properties: {
        project: { type: "string", description: "Label/id/nama/nomor project tujuan." },
        brand: { type: "string", enum: ["EPI", "AZH"] },
        rows: { type: "array", maxItems: MAX_IMPORT, items: rowSchema },
        perbarui: { oneOf: [{ type: "array", items: { type: ["string", "integer"] } }, { type: "string", enum: ["semua"] }], description: "Baris 'perlu diperbarui' yang diterapkan: no batch / id item / nomor urutan, atau 'semua'." },
        izinkan_duplikat_lintas_proyek: { type: "boolean" },
        ...(withCommit ? { label: { type: "string", maxLength: 200 }, simpan: { type: "boolean" } } : {}),
      },
    });
  return {
    openapi: "3.1.0",
    info: {
      title: "Monitoring Sisipan & Sampel API",
      version: VERSION,
      description:
        "API untuk data monitoring sisipan & sampel (EPI/AZH): baca dengan kunci apa pun (hanya brand yang boleh untuk pemilik kunci); hapus (DELETE) hanya dengan kunci berizin hapus + izin anggota hapus dan wajib ?alasan=, data yang dihapus diarsipkan dan bisa dipulihkan. Impor (POST /import/commit), pulihkan (POST /archive/{id}/restore), dan rollback (POST /transactions/{id}/rollback) butuh kunci berizin tulis + izin anggota; tanpa simpan=true hanya pratinjau. Setiap penyimpanan massal = satu transaksi (transaction_id) yang bisa di-rollback. 'langkah_berikutnya', 'status', dan 'status_desain' dihitung dengan aturan yang sama seperti aplikasi. 'Sampel Belum Ada' (/samples) adalah tampilan item dengan sampel_pertinggal TIDAK ADA / BELUM DICEK.",
    },
    servers: [{ url: base }],
    security: [{ bearer: [] }, { apiKeyHeader: [] }, { apiKeyQuery: [] }],
    components: {
      securitySchemes: {
        bearer: { type: "http", scheme: "bearer", description: "API key (msm_…) dari Pengaturan → Akses AI & API." },
        apiKeyHeader: { type: "apiKey", in: "header", name: "X-API-Key" },
        apiKeyQuery: { type: "apiKey", in: "query", name: "key" },
      },
    },
    paths: {
      "/projects": {
        get: {
          operationId: "listProjects",
          summary: "Daftar project",
          parameters: [q("sembunyikan_selesai", "true = sembunyikan project yang sudah selesai.", { type: "boolean" }), q("brand", "Hanya project brand ini.", { type: "string", enum: ["EPI", "AZH"] })],
          responses: res,
        },
      },
      "/projects/{project}": {
        get: { operationId: "getProject", summary: "Ringkasan project", parameters: [projectParam, brandParam], responses: res },
        delete: {
          operationId: "deleteProject",
          summary: "Hapus project beserta semua item (khusus admin, izin hapus, wajib alasan; bisa dipulihkan)",
          parameters: [projectParam, brandParam, alasanParam],
          responses: delRes,
        },
      },
      "/projects/{project}/history": {
        get: { operationId: "getProjectHistory", summary: "Riwayat perubahan project beserta itemnya (terbaru dulu)", parameters: [projectParam, brandParam, historyLimit], responses: res },
      },
      "/projects/{project}/items": {
        get: { operationId: "listProjectItems", summary: "Item dalam satu project", parameters: [projectParam, ...itemParams], responses: res },
      },
      "/projects/{project}/koding-groups": {
        get: {
          operationId: "getKodingGroups",
          summary: "Kelompok koding satu project",
          parameters: [projectParam, brandParam, q("sertakan_sudah_diserahkan", "false = hanya kelompok yang belum diserahkan.", { type: "boolean" })],
          responses: res,
        },
      },
      "/items": {
        get: { operationId: "searchItems", summary: "Cari item lintas project", parameters: [q("project", "Label/id/nama/nomor project (opsional)."), ...itemParams], responses: res },
        delete: { operationId: "deleteItems", summary: "Hapus beberapa item (izin hapus, wajib alasan; bisa dipulihkan)", parameters: [idsParam, alasanParam], responses: delRes },
      },
      "/search": {
        get: {
          operationId: "globalSearch",
          summary: "Pencarian global (project, item, arsip terhapus)",
          description:
            "Cari kata kunci di semua project EPI & AZH (aktif dan selesai), item, dan arsip data terhapus. Frasa utuh dicari di mana saja; bila tidak ketemu, setiap kata harus jadi awal kata di salah satu kolom. Hasil: tipe (item/project/terhapus), brand, project, nama_produk, no_batch, gramasi, pic, tanggal_cpb, sampel_pertinggal, langkah_berikutnya, id, cocok_di; plus jumlah per tipe.",
          parameters: [
            { ...q("q", "Kata kunci (min. 2 karakter). Alias: query.", { type: "string", minLength: 2 }), required: true },
            brandParam,
            q("project", "Batasi ke satu project (label/id/nama/nomor)."),
            pertinggalParam,
            q("selesai", "true = hanya yang selesai (item: Selesai; project: Project Selesai); false = belum.", { type: "boolean" }),
            q("sertakan_terhapus", "Bawaan true. false = jangan cari di arsip data terhapus.", { type: "boolean" }),
            q("limit", `Maks. hasil (1–${MAX_LIMIT}, bawaan 50).`, { type: "integer", minimum: 1, maximum: MAX_LIMIT }),
          ],
          responses: res,
        },
      },
      "/items/{id}": {
        delete: { operationId: "deleteItem", summary: "Hapus satu item (izin hapus, wajib alasan; bisa dipulihkan)", parameters: [idParam, alasanParam], responses: delRes },
      },
      "/items/{id}/history": {
        get: { operationId: "getItemHistory", summary: "Riwayat perubahan satu item (terbaru dulu)", parameters: [idParam, historyLimit], responses: res },
      },
      "/samples": {
        get: {
          operationId: "listMissingSamples",
          summary: "Sampel Belum Ada (item dengan sampel_pertinggal TIDAK ADA / BELUM DICEK)",
          parameters: [
            q("status", "Bawaan 'TIDAK ADA'. 'semua' = TIDAK ADA + BELUM DICEK.", { type: "string", enum: ["TIDAK ADA", "BELUM DICEK", "semua"] }),
            brandParam,
            q("project", "Batasi ke satu project (label/id/nama/nomor)."),
            q("q", "Potongan nama produk, no batch, gramasi, atau PIC."),
            q("limit", `Maks. item per halaman (1–${MAX_LIMIT}, bawaan ${MAX_LIMIT}).`, { type: "integer", minimum: 1, maximum: MAX_LIMIT }),
            q("offset", "Lewati sejumlah item (paginasi).", { type: "integer", minimum: 0 }),
          ],
          responses: res,
        },
        delete: { operationId: "deleteSamples", summary: "Tidak dipakai lagi (410)", deprecated: true, responses: goneRes },
      },
      "/samples/{id}": { delete: { operationId: "deleteSample", summary: "Tidak dipakai lagi (410)", deprecated: true, parameters: [idParam], responses: goneRes } },
      "/transactions": {
        get: {
          operationId: "listTransactions",
          summary: "Daftar transaksi (operasi massal tercatat), terbaru dulu",
          parameters: [
            q("project", "Label/id/nama/nomor project (opsional)."),
            brandParam,
            q("jenis", "Jenis transaksi.", { type: "string", enum: [...JENIS_TRANSAKSI] }),
            q("status", "Status transaksi.", { type: "string", enum: [...STATUS_TRANSAKSI] }),
            q("limit", "Maks. transaksi (1–200, bawaan 50).", { type: "integer", minimum: 1, maximum: 200 }),
          ],
          responses: res,
        },
      },
      "/transactions/{id}": {
        get: {
          operationId: "getTransaction",
          summary: "Detail transaksi + setiap perubahan (lama → baru)",
          parameters: [idParam, q("limit", "Maks. perubahan (1–2000, bawaan 500).", { type: "integer", minimum: 1, maximum: 2000 })],
          responses: res,
        },
      },
      "/transactions/{id}/rollback": {
        post: { operationId: "rollbackTransaction", summary: "Rollback transaksi (tanpa simpan=true = pratinjau rencana + konflik)", parameters: [idParam, simpanParam], responses: writeRes },
      },
      "/archive": {
        get: {
          operationId: "listArchive",
          summary: "Arsip data terhapus",
          parameters: [
            brandParam,
            q("table", "Jenis record.", { type: "string", enum: ["item", "project", "produk", "sampel"] }),
            q("q", "Potongan nama, no batch, gramasi, PIC, alasan, atau penghapus."),
            q("sertakan_dipulihkan", "true = ikut tampilkan yang sudah dipulihkan.", { type: "boolean" }),
            q("limit", `Maks. arsip (1–${MAX_LIMIT}, bawaan 50).`, { type: "integer", minimum: 1, maximum: MAX_LIMIT }),
          ],
          responses: res,
        },
      },
      "/archive/{id}/restore": {
        post: {
          operationId: "restoreRecord",
          summary: "Pulihkan satu arsip (tanpa simpan=true = pratinjau)",
          parameters: [{ ...idParam, description: "arsip_id (bukan id record asal)." }, simpanParam, q("sertakan_item", "Untuk project: bawaan true = item ikut dipulihkan.", { type: "boolean" })],
          responses: writeRes,
        },
      },
      "/duplicates": {
        get: {
          operationId: "findDuplicates",
          summary: "Batch duplikat (brand + no batch) lintas project",
          parameters: [
            brandParam,
            q("project", "Hanya kelompok yang menyentuh project ini."),
            q("sertakan_kemungkinan", "true = juga produk sama + tanggal batch sama dengan tulisan batch berbeda.", { type: "boolean" }),
            q("limit", "Maks. kelompok per jenis (bawaan 100).", { type: "integer", minimum: 1, maximum: MAX_LIMIT }),
          ],
          responses: res,
        },
      },
      "/quality": {
        get: {
          operationId: "getDataQualitySummary",
          summary: "Ringkasan kualitas data",
          parameters: [brandParam, q("project", "Batasi ke satu project."), q("contoh", "Contoh per masalah (1–50, bawaan 5).", { type: "integer", minimum: 1, maximum: 50 })],
          responses: res,
        },
      },
      "/missing-fields": {
        get: {
          operationId: "getMissingFields",
          summary: "Item dengan kolom penting kosong",
          parameters: [
            q("project", "Batasi ke satu project."),
            brandParam,
            q("fields", `Kolom dipisah koma (bawaan semua): ${KOLOM_PENTING.join(", ")}.`),
            q("limit", `Maks. item (1–${MAX_LIMIT}, bawaan 100).`, { type: "integer", minimum: 1, maximum: MAX_LIMIT }),
            q("offset", "Lewati sejumlah item.", { type: "integer", minimum: 0 }),
          ],
          responses: res,
        },
      },
      "/compare": {
        post: {
          operationId: "compareRecords",
          summary: "Bandingkan per kolom: antar item (item_ids) atau data web vs data kiriman (records)",
          requestBody: jsonBody({
            type: "object",
            properties: {
              item_ids: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 20 },
              records: { type: "array", maxItems: MAX_IMPORT, items: rowSchema },
              project: { type: "string" },
              brand: { type: "string", enum: ["EPI", "AZH"] },
            },
          }),
          responses: res,
        },
      },
      "/import/validate": { post: { operationId: "validateImport", summary: "Periksa data impor (tidak menyimpan)", requestBody: importBody(false), responses: res } },
      "/import/preview": { post: { operationId: "previewImport", summary: "Pratinjau impor + isi yang akan disimpan (tidak menyimpan)", requestBody: importBody(false), responses: res } },
      "/import/commit": {
        post: {
          operationId: "commitImport",
          summary: "Simpan impor dalam satu transaksi (butuh simpan=true; kunci berizin tulis + izin impor)",
          parameters: [simpanParam],
          requestBody: importBody(true),
          responses: writeRes,
        },
      },
      "/products": {
        get: {
          operationId: "listProducts",
          summary: "Master produk per brand",
          parameters: [
            brandParam,
            q("q", "Potongan nama, alias, atau kode produk."),
            q("aktif", "true (bawaan) = hanya aktif, false = hanya nonaktif, 'semua' = keduanya.", { type: "string", enum: ["true", "false", "semua"] }),
          ],
          responses: res,
        },
      },
    },
  };
}

// ------------------------------------------------------------------ router

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "GET" && req.method !== "POST" && req.method !== "DELETE") {
    return fail(405, "Metode tidak didukung: gunakan GET (baca), POST (bandingkan, impor, pulihkan, rollback), atau DELETE (hapus).");
  }

  const url = new URL(req.url);
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const at = parts.indexOf("api");
  const route = at >= 0 ? parts.slice(at + 1) : parts;
  // alamat publik (host di dalam runtime bisa berupa alamat internal)
  const publicBase = `${(Deno.env.get("SUPABASE_URL") ?? `${url.protocol}//${url.host}`).replace(/\/$/, "")}/functions/v1/api`;

  // dokumentasi tanpa kunci
  if (route.length === 0) {
    return ok({
      nama: "Monitoring Sisipan & Sampel API",
      versi: VERSION,
      akses:
        "baca (semua kunci, hanya brand yang boleh untuk pemilik kunci); hapus lewat DELETE (kunci berizin hapus + izin anggota hapus, wajib ?alasan=, project khusus admin; data diarsipkan); impor/pulihkan/rollback lewat POST (kunci berizin tulis + izin anggota). Setiap penyimpanan massal = satu transaksi (transaction_id) yang bisa di-rollback.",
      kunci: "Kirim API key lewat 'Authorization: Bearer <key>', 'X-API-Key: <key>', atau ?key=<key>. Buat di aplikasi: Pengaturan → Akses AI & API.",
      openapi: `${publicBase}/openapi.json`,
      endpoints: ENDPOINTS.map((e) => ({ url: `${publicBase}${e.path}`, keterangan: e.desc })),
    });
  }
  if (route.length === 1 && route[0] === "openapi.json") return json(200, openApi(publicBase));

  const db = serviceClient();
  const who = await authenticateKey(req, db);
  if (!who) return fail(401, "API key tidak valid, sudah dicabut, atau pemiliknya bukan anggota aktif.");

  const sp = url.searchParams;
  try {
    const [head, project, sub, ...rest] = route;
    if (rest.length) return fail(404, "Endpoint tidak ditemukan. Lihat GET /api untuk daftar endpoint.");

    if (req.method === "DELETE") {
      // DELETE langsung menghapus (sudah eksplisit) tetapi wajib ?alasan=; data diarsipkan oleh database
      const ids = project ? [project] : (sp.get("ids") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
      const alasan = sp.get("alasan") ?? undefined;
      if (head === "items" && !sub) return ok(await deleteItems(db, who, { item_ids: ids, konfirmasi: true, alasan }, "API"));
      if (head === "samples" && !sub) return ok(await deleteSamples(db, who, {}, "API"));
      if (head === "projects" && project && !sub) {
        return ok(await deleteProject(db, who, { project, brand: sp.get("brand") ?? undefined, konfirmasi: true, alasan }, "API"));
      }
      return fail(404, "Endpoint hapus tidak ditemukan. Lihat GET /api untuk daftar endpoint.");
    }

    if (req.method === "POST") {
      const body = await readBody(req);
      const qsSimpan = bool(sp.get("simpan"));
      const simpan = qsSimpan !== undefined ? qsSimpan : body.simpan === true;
      if (head === "transactions" && project && sub === "rollback") return ok(await rollbackTransaction(db, who, { transaction_id: project, simpan }, "API"));
      if (head === "archive" && project && sub === "restore") {
        const qsItem = bool(sp.get("sertakan_item"));
        return ok(await restoreRecord(db, who, { arsip_id: project, sertakan_item: qsItem !== undefined ? qsItem : body.sertakan_item, simpan }, "API"));
      }
      if (head === "compare" && !project) return ok(await compareRecords(db, who, body));
      if (head === "import" && project && !sub) {
        if (project === "validate") return ok(await validateImport(db, who, body));
        if (project === "preview") return ok(await previewImport(db, who, body));
        if (project === "commit") return ok(await commitImport(db, who, { ...body, simpan }, "API"));
      }
      return fail(404, "Endpoint POST tidak ditemukan. Lihat GET /api untuk daftar endpoint.");
    }

    const brand = sp.get("brand") ?? undefined;
    const limit = num(sp.get("limit"), "limit");
    if (head === "projects" && !project) return ok(await listProjects(db, who, { sembunyikan_selesai: bool(sp.get("sembunyikan_selesai")), brand }));
    if (head === "projects" && project && !sub) return ok(await getProject(db, who, project, brand));
    if (head === "projects" && sub === "items") return ok(await searchItems(db, who, itemFilters(sp, project), MAX_LIMIT));
    if (head === "projects" && sub === "koding-groups") return ok(await getKodingGroups(db, who, project, bool(sp.get("sertakan_sudah_diserahkan")) !== false, brand));
    if (head === "projects" && sub === "history") return ok(await getRecordHistory(db, who, { project, brand, limit }, 300));
    if (head === "items" && !project) return ok(await searchItems(db, who, itemFilters(sp), MAX_LIMIT));
    if (head === "items" && project && sub === "history") return ok(await getRecordHistory(db, who, { item_id: project, limit }, 300));
    if (head === "products" && !project) {
      const aktif = sp.get("aktif");
      return ok(await listProducts(db, who, { brand, query: sp.get("q") ?? sp.get("query") ?? undefined, aktif: aktif !== null && aktif.trim().toLowerCase() === "semua" ? "semua" : bool(aktif) }));
    }
    if (head === "transactions" && !project) {
      return ok(await listTransactions(db, who, { project: sp.get("project") ?? undefined, brand, jenis: sp.get("jenis") ?? undefined, status: sp.get("status") ?? undefined, limit }, 200));
    }
    if (head === "transactions" && project && !sub) return ok(await getTransaction(db, who, { transaction_id: project, limit }, 2000));
    if (head === "archive" && !project) {
      return ok(
        await listArchive(
          db,
          who,
          { brand, table: sp.get("table") ?? undefined, query: sp.get("q") ?? sp.get("query") ?? undefined, sertakan_dipulihkan: bool(sp.get("sertakan_dipulihkan")), limit },
          MAX_LIMIT,
        ),
      );
    }
    if (head === "duplicates" && !project) {
      return ok(await findDuplicates(db, who, { brand, project: sp.get("project") ?? undefined, sertakan_kemungkinan: bool(sp.get("sertakan_kemungkinan")), limit }, MAX_LIMIT));
    }
    if (head === "quality" && !project) return ok(await getDataQualitySummary(db, who, { brand, project: sp.get("project") ?? undefined, contoh: num(sp.get("contoh"), "contoh") }));
    if (head === "missing-fields" && !project) {
      return ok(
        await getMissingFields(
          db,
          who,
          { project: sp.get("project") ?? undefined, brand, fields: sp.get("fields") ?? undefined, limit, offset: num(sp.get("offset"), "offset") },
          MAX_LIMIT,
        ),
      );
    }
    if (head === "search" && !project) {
      return ok(
        await globalSearch(
          db,
          who,
          {
            query: sp.get("q") ?? sp.get("query") ?? undefined,
            brand,
            project: sp.get("project") ?? undefined,
            sampel_pertinggal: sp.get("sampel_pertinggal") ?? undefined,
            selesai: bool(sp.get("selesai")),
            sertakan_terhapus: bool(sp.get("sertakan_terhapus")),
            limit,
          },
          MAX_LIMIT,
        ),
      );
    }
    if (head === "samples" && !project) {
      return ok(
        await listMissingSamples(
          db,
          who,
          {
            status: sp.get("status") ?? undefined,
            brand,
            project: sp.get("project") ?? undefined,
            query: sp.get("query") ?? sp.get("q") ?? undefined,
            limit,
            offset: num(sp.get("offset"), "offset"),
          },
          MAX_LIMIT,
        ),
      );
    }
    return fail(404, "Endpoint tidak ditemukan. Lihat GET /api untuk daftar endpoint.");
  } catch (e) {
    if (e instanceof InputError) return fail(e.status, e.message);
    return fail(500, `Gagal memproses: ${e instanceof Error ? e.message : String(e)}`);
  }
});
