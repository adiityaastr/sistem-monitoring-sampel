// =====================================================================
// Operasi HAPUS untuk MCP & REST API.
// - Hanya untuk API key dengan izin hapus (mcp_tokens.can_delete).
// - Hapus project (beserta semua itemnya) hanya bila pemilik kunci admin.
// - Tanpa `konfirmasi: true` hanya mengembalikan PRATINJAU (tidak menghapus),
//   berapa pun jumlahnya; pratinjau menyebut lokasi setiap baris.
// - Sebelum dihapus, isi lengkap setiap baris disalin ke deleted_records
//   (siapa, kapan, lewat apa) agar bisa dipulihkan bila keliru.
// =====================================================================

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";
import { check, InputError, ITEM_COLS, type Json, type KeyOwner, projectLabel, resolveProject, type Row } from "./monitoring.ts";

export const MAX_DELETE = 200;
export type Via = "MCP" | "API";

const SAMPLE_COLS = "id,brand,nama_produk,gramasi,no_batch,sediaan,cek_kemasan,kemasan,selesai,created_at,updated_by,updated_at";

function idList(v: unknown, name: string): string[] {
  if (!Array.isArray(v) || v.length === 0) throw new InputError(`'${name}' harus berupa daftar id berisi minimal 1 id.`);
  if (v.length > MAX_DELETE) throw new InputError(`'${name}' maksimal ${MAX_DELETE} id per panggilan.`);
  return [...new Set(v.map(String))];
}

function requireDelete(who: KeyOwner) {
  if (!who.canDelete) {
    throw new InputError("API key ini tidak punya izin hapus. Buat API key dengan izin 'hapus data' di Pengaturan, bagian Akses AI & API.", 403);
  }
}

async function archive(db: SupabaseClient, rows: Json[]) {
  if (rows.length) check(await db.from("deleted_records").insert(rows));
}

const briefItem = (r: Row, projectLabelText?: string) => ({
  id: r.id,
  project: projectLabelText ?? null,
  brand: r.brand,
  nama_produk: r.nama_produk,
  gramasi: r.gramasi,
  no_batch: r.no_batch,
  tanggal_cpb: r.tanggal_cpb ?? null,
  kelompok_koding: r.kelompok_koding,
});

// ------------------------------------------------------------ item

export async function deleteItems(db: SupabaseClient, who: KeyOwner, args: Json, via: Via): Promise<Json> {
  requireDelete(who);
  const ids = idList(args.item_ids, "item_ids");
  const rows = check(await db.from("items").select(ITEM_COLS).in("id", ids)) as Row[];
  const found = new Set(rows.map((r) => r.id));
  const projects = check(await db.from("projects").select("id, brand, nama")) as Row[];
  const names = new Map(projects.map((p) => [p.id, p.nama]));
  const labels = new Map(projects.map((p) => [p.id, projectLabel(p)]));
  const preview = rows.map((r) => briefItem(r, labels.get(r.project_id)));
  const tidakDitemukan = ids.filter((id) => !found.has(id));

  if (args.konfirmasi !== true) {
    return {
      dihapus: false,
      pesan: `PRATINJAU: ${rows.length} item akan dihapus permanen. Tampilkan daftar ini ke pengguna; bila disetujui, panggil lagi dengan konfirmasi=true.`,
      akan_dihapus: preview,
      tidak_ditemukan: tidakDitemukan,
    };
  }
  if (rows.length === 0) return { dihapus: true, jumlah: 0, tidak_ditemukan: tidakDitemukan };

  await archive(
    db,
    rows.map((r) => ({ table_name: "items", record_id: r.id, project_nama: names.get(r.project_id) ?? null, data: r, deleted_by: who.email, deleted_via: via })),
  );
  check(await db.from("items").delete().in("id", rows.map((r) => r.id)));
  return { dihapus: true, jumlah: rows.length, items: preview, tidak_ditemukan: tidakDitemukan, arsip: "Salinan disimpan di tabel deleted_records." };
}

// ------------------------------------------------------------ sampel belum ada

export async function deleteSamples(db: SupabaseClient, who: KeyOwner, args: Json, via: Via): Promise<Json> {
  requireDelete(who);
  const ids = idList(args.sample_ids, "sample_ids");
  const rows = check(await db.from("sample_missing").select(SAMPLE_COLS).in("id", ids)) as Row[];
  const found = new Set(rows.map((r) => r.id));
  const preview = rows.map((r) => ({ id: r.id, brand: r.brand, nama_produk: r.nama_produk, no_batch: r.no_batch }));
  const tidakDitemukan = ids.filter((id) => !found.has(id));

  if (args.konfirmasi !== true) {
    return {
      dihapus: false,
      pesan: `PRATINJAU: ${rows.length} sampel akan dihapus permanen. Bila disetujui, panggil lagi dengan konfirmasi=true.`,
      akan_dihapus: preview,
      tidak_ditemukan: tidakDitemukan,
    };
  }
  if (rows.length === 0) return { dihapus: true, jumlah: 0, tidak_ditemukan: tidakDitemukan };

  await archive(db, rows.map((r) => ({ table_name: "sample_missing", record_id: r.id, data: r, deleted_by: who.email, deleted_via: via })));
  check(await db.from("sample_missing").delete().in("id", rows.map((r) => r.id)));
  return { dihapus: true, jumlah: rows.length, sampel: preview, tidak_ditemukan: tidakDitemukan, arsip: "Salinan disimpan di tabel deleted_records." };
}

// ------------------------------------------------------------ project

export async function deleteProject(db: SupabaseClient, who: KeyOwner, args: Json, via: Via): Promise<Json> {
  requireDelete(who);
  if (!who.isAdmin) throw new InputError("Hapus project hanya boleh dilakukan admin.", 403);
  const p = await resolveProject(db, args.project, args.brand);
  const label = projectLabel(p);
  const items = check(await db.from("items").select(ITEM_COLS).eq("project_id", p.id)) as Row[];

  if (args.konfirmasi !== true) {
    return {
      dihapus: false,
      pesan: `PRATINJAU: project '${label}' beserta ${items.length} item akan dihapus permanen. Bila disetujui, panggil lagi dengan konfirmasi=true.`,
      project: { id: p.id, brand: p.brand, nama: p.nama, label },
      jumlah_item: items.length,
    };
  }

  await archive(db, [
    { table_name: "projects", record_id: p.id, project_nama: p.nama, data: p, deleted_by: who.email, deleted_via: via },
    ...items.map((r) => ({ table_name: "items", record_id: r.id, project_nama: p.nama, data: r, deleted_by: who.email, deleted_via: via })),
  ]);
  // item ikut terhapus lewat ON DELETE CASCADE
  check(await db.from("projects").delete().eq("id", p.id));
  return { dihapus: true, project: label, jumlah_item: items.length, arsip: "Salinan project & item disimpan di tabel deleted_records." };
}
