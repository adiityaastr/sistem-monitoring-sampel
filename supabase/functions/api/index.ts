// =====================================================================
// REST API baca-saja — Monitoring Sisipan & Sampel
//
// Basis URL : https://<project-ref>.supabase.co/functions/v1/api
// Kunci     : API key anggota tim (Pengaturan → Akses AI & API), dikirim lewat
//             "Authorization: Bearer <key>", header "X-API-Key: <key>", atau ?key=<key>
// Format    : JSON. Berhasil → { "data": ... }, gagal → { "error": { "message": ... } }
// Dokumen   : GET /api (ringkasan) dan GET /api/openapi.json (OpenAPI 3.1, tanpa kunci)
// Logika data dipakai bersama server MCP (../_shared/monitoring.ts).
// =====================================================================

import {
  authenticateKey,
  getKodingGroups,
  getProject,
  InputError,
  type ItemFilters,
  listMissingSamples,
  listProjects,
  searchItems,
  serviceClient,
  STEP_ORDER,
} from "../_shared/monitoring.ts";

const VERSION = "1.0.0";
const MAX_LIMIT = 1000;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-api-key, content-type, accept, x-client-info, apikey",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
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
    selesai: bool(sp.get("selesai")),
    tanpa_link_file: bool(sp.get("tanpa_link_file")),
    limit: num(sp.get("limit"), "limit"),
    offset: num(sp.get("offset"), "offset"),
  };
}

// ------------------------------------------------------------------ dokumentasi

const ENDPOINTS = [
  { path: "/projects", desc: "Semua project + jumlah item, persen selesai, jumlah per langkah. ?sembunyikan_selesai=true" },
  { path: "/projects/{project}", desc: "Ringkasan project: rekap monitoring per kebutuhan, kelompok koding." },
  { path: "/projects/{project}/items", desc: "Item satu project (filter sama dengan /items)." },
  { path: "/projects/{project}/koding-groups", desc: "Kelompok koding + item. ?sertakan_sudah_diserahkan=false" },
  {
    path: "/items",
    desc: "Cari item. Filter: project, q, brand, langkah_berikutnya, kebutuhan, kelompok_koding ('-' = tanpa), pic ('-' = tanpa), selesai, tanpa_link_file, limit (maks 1000), offset.",
  },
  { path: "/samples", desc: "Sampel belum ada. Filter: brand, q, selesai." },
];

function openApi(base: string) {
  const projectParam = {
    name: "project",
    in: "path",
    required: true,
    description: "Nama ('SISIPAN 13'), nomor ('13'), atau id project.",
    schema: { type: "string" },
  };
  const q = (name: string, description: string, schema: Record<string, unknown> = { type: "string" }) => ({ name, in: "query", required: false, description, schema });
  const itemParams = [
    q("q", "Potongan nama produk atau no batch."),
    q("brand", "Brand.", { type: "string", enum: ["EPI", "AZH"] }),
    q("langkah_berikutnya", "Langkah berikutnya.", { type: "string", enum: STEP_ORDER }),
    q("kebutuhan", "BUAT BARU, GANTI CODING, GANTI KEMASAN, PERBAIKI DESAIN, TIDAK PERLU, BELUM DITENTUKAN."),
    q("kelompok_koding", "Mis. 'KODING 2'; '-' untuk item tanpa kelompok."),
    q("pic", "Potongan nama PIC (penanggung jawab); '-' untuk item tanpa PIC."),
    q("selesai", "true = kolom Selesai SUDAH; false = belum.", { type: "boolean" }),
    q("tanpa_link_file", "true = hanya item tanpa link file kemasan.", { type: "boolean" }),
    q("limit", `Maks. item per halaman (1–${MAX_LIMIT}, bawaan 100).`, { type: "integer", minimum: 1, maximum: MAX_LIMIT }),
    q("offset", "Lewati sejumlah item (paginasi).", { type: "integer", minimum: 0 }),
  ];
  const res = { "200": { description: "Berhasil. Isi ada di properti 'data'." }, "401": { description: "API key tidak valid." }, "404": { description: "Project tidak ditemukan." } };
  return {
    openapi: "3.1.0",
    info: {
      title: "Monitoring Sisipan & Sampel API",
      version: VERSION,
      description:
        "API baca-saja untuk data monitoring sisipan & sampel (EPI/AZH). 'langkah_berikutnya', 'status', dan 'status_desain' dihitung dengan aturan yang sama seperti aplikasi.",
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
          parameters: [q("sembunyikan_selesai", "true = sembunyikan project yang sudah selesai.", { type: "boolean" })],
          responses: res,
        },
      },
      "/projects/{project}": { get: { operationId: "getProject", summary: "Ringkasan project", parameters: [projectParam], responses: res } },
      "/projects/{project}/items": {
        get: { operationId: "listProjectItems", summary: "Item dalam satu project", parameters: [projectParam, ...itemParams], responses: res },
      },
      "/projects/{project}/koding-groups": {
        get: {
          operationId: "getKodingGroups",
          summary: "Kelompok koding satu project",
          parameters: [projectParam, q("sertakan_sudah_diserahkan", "false = hanya kelompok yang belum diserahkan.", { type: "boolean" })],
          responses: res,
        },
      },
      "/items": {
        get: { operationId: "searchItems", summary: "Cari item lintas project", parameters: [q("project", "Nama/nomor/id project (opsional)."), ...itemParams], responses: res },
      },
      "/samples": {
        get: {
          operationId: "listMissingSamples",
          summary: "Sampel belum ada",
          parameters: [q("brand", "Brand.", { type: "string", enum: ["EPI", "AZH"] }), q("q", "Potongan nama produk atau no batch."), q("selesai", "Filter selesai.", { type: "boolean" })],
          responses: res,
        },
      },
    },
  };
}

// ------------------------------------------------------------------ router

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "GET") return fail(405, "API ini baca-saja: gunakan GET.");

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
      akses: "baca-saja",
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

    if (head === "projects" && !project) return ok(await listProjects(db, { sembunyikan_selesai: bool(sp.get("sembunyikan_selesai")) }));
    if (head === "projects" && project && !sub) return ok(await getProject(db, project));
    if (head === "projects" && sub === "items") return ok(await searchItems(db, itemFilters(sp, project), MAX_LIMIT));
    if (head === "projects" && sub === "koding-groups") return ok(await getKodingGroups(db, project, bool(sp.get("sertakan_sudah_diserahkan")) !== false));
    if (head === "items" && !project) return ok(await searchItems(db, itemFilters(sp), MAX_LIMIT));
    if (head === "samples" && !project) {
      return ok(await listMissingSamples(db, { brand: sp.get("brand")?.toUpperCase() ?? undefined, query: sp.get("query") ?? sp.get("q") ?? undefined, selesai: bool(sp.get("selesai")) }));
    }
    return fail(404, "Endpoint tidak ditemukan. Lihat GET /api untuk daftar endpoint.");
  } catch (e) {
    if (e instanceof InputError) return fail(e.status, e.message);
    return fail(500, `Gagal mengambil data: ${e instanceof Error ? e.message : String(e)}`);
  }
});
