import { norm } from './rules';
import type { Brand, Item, Project } from './types';

/** Label project yang selalu menyebut brand: "AZH — SISIPAN 14". */
export function projectLabel(p: Pick<Project, 'brand' | 'nama'> | null | undefined): string {
  if (!p) return '';
  return `${p.brand} — ${p.nama}`;
}

/** No batch baku untuk pembanding duplikat: huruf besar, spasi rapat. "" bila kosong. */
export function batchKey(noBatch: string | null | undefined): string {
  return norm(noBatch);
}

export interface BatchMatch {
  item: Pick<Item, 'id' | 'project_id' | 'brand' | 'nama_produk' | 'no_batch'>;
  project: Pick<Project, 'id' | 'brand' | 'nama'> | undefined;
}

/**
 * Cari item lain dengan brand + no batch yang sama di SELURUH project
 * (identitas utama batch, rencana §6). Batch kosong tidak pernah dianggap duplikat.
 */
export function findBatchMatches(
  brand: Brand,
  noBatch: string | null | undefined,
  items: BatchMatch['item'][],
  projects: Pick<Project, 'id' | 'brand' | 'nama'>[],
  excludeId?: string,
): BatchMatch[] {
  const key = batchKey(noBatch);
  if (!key) return [];
  const byId = new Map(projects.map((p) => [p.id, p]));
  return items
    .filter((i) => i.id !== excludeId && i.brand === brand && batchKey(i.no_batch) === key)
    .map((item) => ({ item, project: byId.get(item.project_id) }));
}

/** Kalimat lokasi duplikat: "GIFIX di AZH — SISIPAN 14". */
export function describeMatch(m: BatchMatch): string {
  return `${m.item.nama_produk} di ${m.project ? projectLabel(m.project) : 'project lain'}`;
}
