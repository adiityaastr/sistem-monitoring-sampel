// =====================================================================
// REST API — Monitoring Sisipan & Sampel (baca; hapus untuk kunci berizin hapus)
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
// Logika data dipakai bersama server MCP (../_shared/monitoring.ts).
// =====================================================================

import {
  authenticateKey,
  getKodingGroups,
  getProject,
  getRecordHistory,
  globalSearch,
  InputError,
  type ItemFilters,
  listMissingSamples,
  listProducts,
  listProjects,
  SAMPEL_PERTINGGAL,
  searchItems,
  serviceClient,
  STEP_ORDER,
} from "../_shared/monitoring.ts";
import { deleteItems, deleteProject, deleteSamples, MAX_DELETE } from "../_shared/deletions.ts";

const VERSION = "1.3.0";
const MAX_LIMIT = 1000;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-api-key, content-type, accept, x-client-info, apikey",
  "Access-Control-Allow-Methods": "GET, DELETE, OPTIONS",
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
  return {
    openapi: "3.1.0",
    info: {
      title: "Monitoring Sisipan & Sampel API",
      version: VERSION,
      description:
        "API untuk data monitoring sisipan & sampel (EPI/AZH): baca dengan kunci apa pun; hapus (DELETE) hanya dengan kunci berizin hapus dan wajib ?alasan=, data yang dihapus diarsipkan dan bisa dipulihkan dari menu Arsip di aplikasi. 'langkah_berikutnya', 'status', dan 'status_desain' dihitung dengan aturan yang sama seperti aplikasi. 'Sampel Belum Ada' (/samples) adalah tampilan item dengan sampel_pertinggal TIDAK ADA / BELUM DICEK.",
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
  if (req.method !== "GET" && req.method !== "DELETE") return fail(405, "Metode tidak didukung: gunakan GET (baca) atau DELETE (hapus).");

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
      akses: "baca (semua kunci); hapus lewat DELETE (kunci berizin hapus, wajib ?alasan=, project khusus admin; data diarsipkan dan bisa dipulihkan dari menu Arsip)",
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

    const brand = sp.get("brand") ?? undefined;
    if (head === "projects" && !project) return ok(await listProjects(db, { sembunyikan_selesai: bool(sp.get("sembunyikan_selesai")), brand }));
    if (head === "projects" && project && !sub) return ok(await getProject(db, project, brand));
    if (head === "projects" && sub === "items") return ok(await searchItems(db, itemFilters(sp, project), MAX_LIMIT));
    if (head === "projects" && sub === "koding-groups") return ok(await getKodingGroups(db, project, bool(sp.get("sertakan_sudah_diserahkan")) !== false, brand));
    if (head === "projects" && sub === "history") return ok(await getRecordHistory(db, { project, brand, limit: num(sp.get("limit"), "limit") }, 300));
    if (head === "items" && !project) return ok(await searchItems(db, itemFilters(sp), MAX_LIMIT));
    if (head === "items" && project && sub === "history") return ok(await getRecordHistory(db, { item_id: project, limit: num(sp.get("limit"), "limit") }, 300));
    if (head === "products" && !project) {
      const aktif = sp.get("aktif");
      return ok(await listProducts(db, { brand, query: sp.get("q") ?? sp.get("query") ?? undefined, aktif: aktif !== null && aktif.trim().toLowerCase() === "semua" ? "semua" : bool(aktif) }));
    }
    if (head === "search" && !project) {
      return ok(
        await globalSearch(
          db,
          {
            query: sp.get("q") ?? sp.get("query") ?? undefined,
            brand,
            project: sp.get("project") ?? undefined,
            sampel_pertinggal: sp.get("sampel_pertinggal") ?? undefined,
            selesai: bool(sp.get("selesai")),
            sertakan_terhapus: bool(sp.get("sertakan_terhapus")),
            limit: num(sp.get("limit"), "limit"),
          },
          MAX_LIMIT,
        ),
      );
    }
    if (head === "samples" && !project) {
      return ok(
        await listMissingSamples(
          db,
          {
            status: sp.get("status") ?? undefined,
            brand,
            project: sp.get("project") ?? undefined,
            query: sp.get("query") ?? sp.get("q") ?? undefined,
            limit: num(sp.get("limit"), "limit"),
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
