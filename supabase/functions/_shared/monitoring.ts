// =====================================================================
// Logika data bersama untuk Edge Function "mcp" (MCP) dan "api" (REST).
// Semua fungsi di sini BACA-SAJA. Autentikasi memakai API key milik
// anggota tim (tabel mcp_tokens, hanya hash SHA-256 yang disimpan).
// =====================================================================

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";
import { derive, kebutuhanKategori, langkahBerikutnya, norm, REKAP_KEBUTUHAN, sortItems, STEP, STEP_ORDER } from "./rules.ts";
import { compareKelompok, kelompokNumber } from "./koding.ts";

export { STEP_ORDER };
export { MAX_PER_KELOMPOK } from "./koding.ts";

export type Row = Record<string, any>;
export type Json = Record<string, unknown>;

/** Kesalahan input/data yang pesannya aman ditampilkan ke pemanggil. */
export class InputError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export const ITEM_COLS =
  "id,project_id,brand,nama_produk,gramasi,no_batch,sediaan,kebutuhan,cek_kemasan,status_desain_manual,file_kemasan,kemasan,kelompok_koding," +
  "diserahkan_ke_koding,tanggal_diserahkan_koding,koding_kemasan,tanggal_terima_koding,diserahkan_ke_produksi,tanggal_diserahkan," +
  "status_sampel,tanggal_terima_produksi,selesai,catatan,catatan_sampel,pic,updated_by,updated_at";

export function serviceClient(): SupabaseClient {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function check<T>(res: { data: T | null; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message);
  return res.data as T;
}

const isSudah = (v: unknown) => norm(v as string) === "SUDAH";
const noLink = (i: Row) => !String(i.file_kemasan ?? "").trim();

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ------------------------------------------------------------------ auth

/**
 * Ambil API key dari header "Authorization: Bearer", header "X-API-Key",
 * atau parameter URL ?key= / ?token=. Kunci berlaku bila hash-nya terdaftar
 * dan pemiliknya masih anggota tim yang aktif.
 */
export interface KeyOwner {
  email: string;
  /** kunci boleh menambah/mengubah data (hanya dipakai server MCP) */
  canWrite: boolean;
  /** kunci boleh menghapus item & sampel (MCP dan REST API) */
  canDelete: boolean;
  /** pemilik kunci ber-peran admin (syarat hapus project) */
  isAdmin: boolean;
}

export async function authenticateKey(req: Request, db: SupabaseClient): Promise<KeyOwner | null> {
  const url = new URL(req.url);
  const bearer = (req.headers.get("Authorization") ?? "").match(/^Bearer\s+(.+)$/i)?.[1];
  const key = (bearer ?? req.headers.get("X-API-Key") ?? url.searchParams.get("key") ?? url.searchParams.get("token") ?? "").trim();
  if (!key.startsWith("msm_")) return null;

  const { data: tok } = await db.from("mcp_tokens").select("id, member_email, can_write, can_delete").eq("token_hash", await sha256Hex(key)).maybeSingle();
  if (!tok) return null;

  const { data: member } = await db
    .from("team_members")
    .select("aktif, role")
    .ilike("email", String(tok.member_email).replace(/[%_\\]/g, "\\$&"))
    .maybeSingle();
  if (!member?.aktif) return null;

  // catat pemakaian terakhir (tidak ditunggu)
  db.from("mcp_tokens").update({ last_used_at: new Date().toISOString() }).eq("id", tok.id).then(() => {});
  return { email: tok.member_email, canWrite: tok.can_write === true, canDelete: tok.can_delete === true, isAdmin: member.role === "admin" };
}

// ------------------------------------------------------------------ data

export async function fetchAllItems(db: SupabaseClient, projectId?: string): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += 1000) {
    let q = db.from("items").select(ITEM_COLS).order("id").range(from, from + 999);
    if (projectId) q = q.eq("project_id", projectId);
    const rows = check(await q) as Row[];
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

async function fetchProjects(db: SupabaseClient): Promise<Row[]> {
  return check(await db.from("projects").select("id,nama,link_folder_desain,full_cetak,project_selesai,created_at,updated_at").order("created_at")) as Row[];
}

export async function fetchProjectsList(db: SupabaseClient): Promise<Row[]> {
  return fetchProjects(db);
}

export async function resolveProject(db: SupabaseClient, ref: unknown): Promise<Row> {
  const raw = String(ref ?? "").trim();
  if (!raw) throw new InputError("Parameter 'project' wajib diisi (nama, nomor, atau id project).");
  const projects = await fetchProjects(db);
  const key = norm(raw);
  const hit =
    projects.find((p) => p.id === raw) ??
    projects.find((p) => norm(p.nama) === key) ??
    (/^\d+$/.test(raw) ? projects.find((p) => norm(p.nama) === `SISIPAN ${raw}`) : undefined) ??
    (() => {
      const partial = projects.filter((p) => norm(p.nama).includes(key));
      return partial.length === 1 ? partial[0] : undefined;
    })();
  if (!hit) throw new InputError(`Project '${raw}' tidak ditemukan. Project yang ada: ${projects.map((p) => p.nama).join(", ") || "(belum ada)"}.`, 404);
  return hit;
}

/** Item lengkap: kolom isi + hasil hitungan aplikasi (langkah, status, status desain). */
export function itemView(it: Row, projectName?: string): Json {
  const d = derive(it);
  return {
    id: it.id,
    ...(projectName ? { project: projectName } : {}),
    brand: it.brand,
    nama_produk: it.nama_produk,
    gramasi: it.gramasi,
    no_batch: it.no_batch,
    tanggal_batch: d.tanggalBatch || null,
    sediaan: it.sediaan,
    pic: it.pic,
    kebutuhan: it.kebutuhan,
    langkah_berikutnya: d.langkah,
    status: d.status,
    status_desain: d.statusDesain,
    cek_kemasan: it.cek_kemasan,
    file_kemasan: it.file_kemasan,
    kemasan: it.kemasan,
    kelompok_koding: it.kelompok_koding,
    diserahkan_ke_koding: it.diserahkan_ke_koding,
    tgl_serah_ke_koding: it.tanggal_diserahkan_koding,
    koding_kemasan: it.koding_kemasan,
    tgl_terima_dari_koding: it.tanggal_terima_koding,
    diserahkan_ke_produksi: it.diserahkan_ke_produksi,
    tgl_serah_ke_produksi: it.tanggal_diserahkan,
    status_sampel: it.status_sampel,
    tgl_terima_dari_produksi: it.tanggal_terima_produksi,
    selesai: it.selesai,
    catatan: it.catatan,
    catatan_sampel: it.catatan_sampel,
    diubah_oleh: it.updated_by,
    diubah_pada: it.updated_at,
  };
}

function stepCounts(items: Row[]): Record<string, number> {
  const c: Record<string, number> = Object.fromEntries(STEP_ORDER.map((s) => [s, 0]));
  for (const it of items) c[langkahBerikutnya(it)]++;
  return c;
}

function projectSummary(p: Row, items: Row[]): Json {
  const total = items.length;
  const steps = stepCounts(items);
  return {
    id: p.id,
    nama: p.nama,
    total_item: total,
    item_epi: items.filter((i) => i.brand === "EPI").length,
    item_azh: items.filter((i) => i.brand === "AZH").length,
    persen_selesai: total ? Math.round((steps[STEP.SELESAI] / total) * 100) : 0,
    per_langkah: steps,
    full_cetak: p.full_cetak,
    project_selesai: p.project_selesai,
    link_folder_desain: p.link_folder_desain,
  };
}

function rekapKebutuhan(items: Row[]): Json {
  const blank = () => ({ jumlah: 0, selesai: 0, belum: 0 });
  const out: Record<string, Record<string, ReturnType<typeof blank>>> = {};
  for (const k of [...REKAP_KEBUTUHAN, "TOTAL"]) out[k] = { EPI: blank(), AZH: blank(), total: blank() };
  for (const it of items) {
    const k = kebutuhanKategori(it);
    out[k] ??= { EPI: blank(), AZH: blank(), total: blank() };
    for (const row of [out[k], out.TOTAL]) {
      for (const col of [it.brand, "total"]) {
        const cell = row[col] ?? (row[col] = blank());
        cell.jumlah++;
        isSudah(it.selesai) ? cell.selesai++ : cell.belum++;
      }
    }
  }
  return out;
}

/** Brand sebuah kelompok: 'EPI', 'AZH', atau 'CAMPURAN' (kelompok lama yang belum dirapikan). */
function groupBrand(rows: Row[]): string {
  const brands = [...new Set(rows.map((r) => r.brand))];
  return brands.length === 1 ? brands[0] : "CAMPURAN";
}

function groupByKelompok(items: Row[]): [string, Row[]][] {
  const groups = new Map<string, Row[]>();
  for (const it of items) {
    const l = norm(it.kelompok_koding);
    if (l) groups.set(l, [...(groups.get(l) ?? []), it]);
  }
  return [...groups.entries()].sort(([x], [y]) => compareKelompok(x, y));
}

// ------------------------------------------------------------ operasi baca

export async function listProjects(db: SupabaseClient, opts: { sembunyikan_selesai?: boolean } = {}): Promise<Json[]> {
  const [projects, items] = await Promise.all([fetchProjects(db), fetchAllItems(db)]);
  const byProject = new Map<string, Row[]>();
  for (const it of items) byProject.set(it.project_id, [...(byProject.get(it.project_id) ?? []), it]);
  return projects
    .filter((p) => !opts.sembunyikan_selesai || norm(p.project_selesai) !== "SUDAH")
    .map((p) => projectSummary(p, byProject.get(p.id) ?? []));
}

export async function getProject(db: SupabaseClient, ref: unknown): Promise<Json> {
  const p = await resolveProject(db, ref);
  const items = await fetchAllItems(db, p.id);
  return {
    project: projectSummary(p, items),
    rekap_monitoring: rekapKebutuhan(items),
    kelompok_koding: groupByKelompok(items).map(([label, list]) => ({
      kelompok: label,
      brand: groupBrand(list),
      jumlah_item: list.length,
      sudah_diserahkan: list.every((i) => isSudah(i.diserahkan_ke_koding)),
      nama_tidak_baku: kelompokNumber(label) === null,
    })),
    item_tanpa_link_file: items.filter(noLink).length,
  };
}

export interface ItemFilters {
  project?: unknown;
  query?: string;
  brand?: string;
  langkah_berikutnya?: string;
  kebutuhan?: string;
  kelompok_koding?: string;
  /** potongan nama PIC; '-' = item tanpa PIC */
  pic?: string;
  selesai?: boolean;
  tanpa_link_file?: boolean;
  limit?: number;
  offset?: number;
}

export async function searchItems(db: SupabaseClient, f: ItemFilters, maxLimit = 300): Promise<Json> {
  if (f.brand && !["EPI", "AZH"].includes(f.brand)) throw new InputError("brand harus EPI atau AZH.");
  if (f.langkah_berikutnya && !(STEP_ORDER as string[]).includes(f.langkah_berikutnya)) {
    throw new InputError(`langkah_berikutnya harus salah satu dari: ${STEP_ORDER.join(", ")}.`);
  }
  const project = f.project ? await resolveProject(db, f.project) : null;
  const projects = project ? [project] : await fetchProjects(db);
  const names = new Map(projects.map((p) => [p.id, p.nama]));
  let items = await fetchAllItems(db, project?.id);
  const q = norm(f.query);
  if (q) items = items.filter((i) => `${norm(i.nama_produk)} ${norm(i.no_batch)}`.includes(q));
  if (f.brand) items = items.filter((i) => i.brand === f.brand);
  if (f.langkah_berikutnya) items = items.filter((i) => langkahBerikutnya(i) === f.langkah_berikutnya);
  if (f.kebutuhan) items = items.filter((i) => kebutuhanKategori(i) === norm(f.kebutuhan));
  if (f.kelompok_koding) {
    const k = norm(f.kelompok_koding);
    items = items.filter((i) => (k === "-" ? !norm(i.kelompok_koding) : norm(i.kelompok_koding) === k));
  }
  if (f.pic) {
    const pic = norm(f.pic);
    items = items.filter((i) => (pic === "-" ? !norm(i.pic) : norm(i.pic).includes(pic)));
  }
  if (typeof f.selesai === "boolean") items = items.filter((i) => isSudah(i.selesai) === f.selesai);
  if (f.tanpa_link_file) items = items.filter(noLink);

  const limit = Math.min(Math.max(Math.trunc(Number(f.limit)) || 100, 1), maxLimit);
  const offset = Math.max(Math.trunc(Number(f.offset)) || 0, 0);
  const sorted = sortItems(items);
  const page = sorted.slice(offset, offset + limit);
  return {
    total_cocok: sorted.length,
    offset,
    limit,
    ditampilkan: page.length,
    items: page.map((i) => itemView(i, names.get(i.project_id))),
  };
}

export async function getKodingGroups(db: SupabaseClient, ref: unknown, sertakanSudahDiserahkan = true): Promise<Json> {
  const p = await resolveProject(db, ref);
  const items = await fetchAllItems(db, p.id);
  const brief = (i: Row) => ({
    id: i.id,
    brand: i.brand,
    nama_produk: i.nama_produk,
    gramasi: i.gramasi,
    no_batch: i.no_batch,
    sediaan: i.sediaan,
    pic: i.pic,
    file_kemasan: i.file_kemasan,
    diserahkan_ke_koding: i.diserahkan_ke_koding,
    tgl_serah_ke_koding: i.tanggal_diserahkan_koding,
    koding_kemasan: i.koding_kemasan,
    tgl_terima_dari_koding: i.tanggal_terima_koding,
    catatan: i.catatan,
    catatan_sampel: i.catatan_sampel,
  });
  const kelompok = groupByKelompok(items)
    .map(([label, rows]) => ({
      kelompok: label,
      brand: groupBrand(rows),
      nama_tidak_baku: kelompokNumber(label) === null,
      jumlah_item: rows.length,
      sudah_diserahkan: rows.every((i) => isSudah(i.diserahkan_ke_koding)),
      tanpa_link_file: rows.filter(noLink).length,
      items: sortItems(rows).map(brief),
    }))
    .filter((g) => sertakanSudahDiserahkan || !g.sudah_diserahkan);
  const belum = sortItems(items.filter((i) => langkahBerikutnya(i) === STEP.SERAHKAN_KODING && !norm(i.kelompok_koding)));
  return { project: p.nama, kelompok, belum_berkelompok: belum.map(brief) };
}

export async function listMissingSamples(db: SupabaseClient, f: { brand?: string; query?: string; selesai?: boolean } = {}): Promise<Json> {
  let rows = check(
    await db.from("sample_missing").select("id,brand,nama_produk,gramasi,no_batch,sediaan,cek_kemasan,kemasan,selesai,updated_by,updated_at").order("nama_produk"),
  ) as Row[];
  if (f.brand) rows = rows.filter((r) => r.brand === f.brand);
  const q = norm(f.query);
  if (q) rows = rows.filter((r) => `${norm(r.nama_produk)} ${norm(r.no_batch)}`.includes(q));
  if (typeof f.selesai === "boolean") rows = rows.filter((r) => isSudah(r.selesai) === f.selesai);
  return { total: rows.length, sampel: rows };
}
