import { formatIsoDate } from './columns';
import { projectLabel } from './project';
import { langkahBerikutnya, norm } from './rules';
import type { Brand, Item, Project, SampleMissing } from './types';

/**
 * Pencarian global (rencana §5): satu kata kunci dicari di semua project
 * AZH & EPI (aktif dan selesai), sampel belum ada, dan arsip data terhapus.
 *
 * Cara mencocokkan (sama dengan tool MCP global_search):
 * 1. Seluruh frasa dicari di mana saja dalam satu kolom ("gfx 281026", "fix").
 * 2. Bila tidak ada hasil, tiap kata harus cocok di AWAL kata pada kolom mana
 *    pun ("azh gifix"), agar "sisipan 12" tidak cocok dengan batch "010126".
 */

export interface DeletedRecord {
  id: string;
  table_name: string;
  record_id: string | null;
  project_id?: string | null;
  /** label project saat dihapus, mis. "AZH — SISIPAN 14" (arsip lama: nama saja) */
  project_nama: string | null;
  data: Record<string, unknown>;
  deleted_by: string;
  deleted_via: string;
  deleted_at: string;
  alasan?: string | null;
  restored_at?: string | null;
  restored_by?: string | null;
}

export type ResultKind = 'item' | 'project' | 'sampel' | 'terhapus';

export interface SearchResult {
  kind: ResultKind;
  id: string;
  brand: Brand | null;
  /** lokasi data, mis. "AZH — SISIPAN 14" atau "Sampel Belum Ada" */
  lokasi: string;
  projectId: string | null;
  judul: string;
  noBatch: string | null;
  gramasi: string | null;
  pic: string | null;
  tanggalCpb: string | null;
  sampelPertinggal: string | null;
  langkah: string | null;
  selesai: string | null;
  /** kolom yang cocok, mis. ["No batch", "PIC"] */
  cocokDi: string[];
  /** keterangan tambahan (mis. siapa yang menghapus) */
  info?: string;
}

export interface SearchFilters {
  brand?: Brand | '';
  projectId?: string;
  sampelPertinggal?: string;
  selesai?: '' | 'sudah' | 'belum';
  sertakanTerhapus?: boolean;
}

/** Kata kunci → token. Tanggal DD/MM/YYYY juga dicari sebagai YYYY-MM-DD dan sebaliknya. */
export function tokenize(query: string): string[][] {
  return norm(query)
    .split(' ')
    .filter(Boolean)
    .map((t) => {
      const alts = [t];
      let m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t);
      if (m) alts.push(`${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`);
      m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
      if (m) alts.push(`${m[3]}/${m[2]}/${m[1]}`);
      return alts;
    });
}

type Fields = [label: string, value: unknown][];
export type MatchMode = 'anywhere' | 'wordStart';

/** `a` muncul di awal sebuah kata dalam `v` (awal teks atau setelah karakter non-huruf/angka). */
function hasWordStart(v: string, a: string): boolean {
  for (let i = v.indexOf(a); i !== -1; i = v.indexOf(a, i + 1)) {
    if (i === 0 || !/[A-Z0-9]/.test(v[i - 1])) return true;
  }
  return false;
}

/** Cocokkan semua token; kembalikan label kolom yang cocok, atau null bila ada token yang tidak cocok. */
export function matchFields(tokens: string[][], fields: Fields, mode: MatchMode = 'anywhere'): string[] | null {
  if (!tokens.length) return null;
  const hits = new Set<string>();
  const vals = fields.map(([label, v]) => [label, norm(v == null ? '' : String(v))] as const);
  const test = mode === 'anywhere' ? (v: string, a: string) => v.includes(a) : hasWordStart;
  for (const alts of tokens) {
    let found = false;
    for (const [label, v] of vals) {
      if (v && alts.some((a) => test(v, a))) {
        hits.add(label);
        found = true;
      }
    }
    if (!found) return null;
  }
  return [...hits];
}

function itemFields(it: Partial<Item>, lokasi: string): Fields {
  return [
    ['Nama produk', it.nama_produk],
    ['No batch', it.no_batch],
    ['Gramasi', it.gramasi],
    ['PIC', it.pic],
    ['Tanggal CPB', it.tanggal_cpb],
    ['Tanggal CPB', formatIsoDate(it.tanggal_cpb ?? null)],
    ['Sampel pertinggal', it.sampel_pertinggal],
    ['Kelompok koding', it.kelompok_koding],
    ['Catatan', it.catatan],
    ['Catatan sampel', it.catatan_sampel],
    ['Sediaan', it.sediaan],
    ['Kebutuhan', it.kebutuhan],
    ['Status sampel', it.status_sampel],
    ['Project', lokasi],
  ];
}

const str = (v: unknown) => (v == null || v === '' ? null : String(v));

type SearchData = { projects: Project[]; items: Item[]; samples: SampleMissing[]; deleted: DeletedRecord[] };

export function globalSearch(query: string, data: SearchData, f: SearchFilters = {}): SearchResult[] {
  const words = tokenize(query);
  if (!words.length) return [];
  // 1) frasa utuh di mana saja; 2) bila kosong, tiap kata di awal kata
  const phrase = [[words.map((w) => w[0]).join(' '), ...(words.length === 1 ? words[0].slice(1) : [])]];
  const first = searchWith(phrase, 'anywhere', data, f);
  return first.length || words.length === 1 ? first : searchWith(words, 'wordStart', data, f);
}

function searchWith(tokens: string[][], mode: MatchMode, data: SearchData, f: SearchFilters): SearchResult[] {
  const matchFields_ = (t: string[][], fields: Fields) => matchFields(t, fields, mode);
  const projById = new Map(data.projects.map((p) => [p.id, p]));
  const out: SearchResult[] = [];
  const brandOk = (b: unknown) => !f.brand || b === f.brand;
  const selesaiOk = (v: unknown) => !f.selesai || (norm(v as string) === 'SUDAH') === (f.selesai === 'sudah');
  const pertinggalOk = (v: unknown) => !f.sampelPertinggal || v === f.sampelPertinggal;
  const itemOnly = Boolean(f.sampelPertinggal);

  if (!f.projectId && !itemOnly && !f.selesai) {
    for (const p of data.projects) {
      if (!brandOk(p.brand)) continue;
      const hit = matchFields_(tokens, [['Project', projectLabel(p)]]);
      if (hit)
        out.push({
          kind: 'project', id: p.id, brand: p.brand, lokasi: projectLabel(p), projectId: p.id, judul: projectLabel(p),
          noBatch: null, gramasi: null, pic: null, tanggalCpb: null, sampelPertinggal: null, langkah: null, selesai: p.project_selesai, cocokDi: hit,
        });
    }
  }

  for (const it of data.items) {
    const p = projById.get(it.project_id);
    if (!brandOk(it.brand) || (f.projectId && it.project_id !== f.projectId) || !selesaiOk(it.selesai) || !pertinggalOk(it.sampel_pertinggal)) continue;
    const lokasi = projectLabel(p) || 'Project tidak ditemukan';
    const hit = matchFields_(tokens, itemFields(it, lokasi));
    if (hit)
      out.push({
        kind: 'item', id: it.id, brand: it.brand, lokasi, projectId: it.project_id, judul: it.nama_produk,
        noBatch: it.no_batch, gramasi: it.gramasi, pic: it.pic, tanggalCpb: it.tanggal_cpb, sampelPertinggal: it.sampel_pertinggal,
        langkah: langkahBerikutnya(it), selesai: it.selesai, cocokDi: hit,
      });
  }

  if (!f.projectId && !itemOnly) {
    for (const s of data.samples) {
      if (!brandOk(s.brand) || !selesaiOk(s.selesai)) continue;
      const hit = matchFields_(tokens, itemFields(s as Partial<Item>, 'Sampel Belum Ada'));
      if (hit)
        out.push({
          kind: 'sampel', id: s.id, brand: s.brand, lokasi: 'Sampel Belum Ada', projectId: null, judul: s.nama_produk,
          noBatch: s.no_batch, gramasi: s.gramasi, pic: null, tanggalCpb: null, sampelPertinggal: null, langkah: null, selesai: s.selesai, cocokDi: hit,
        });
    }
  }

  if (f.sertakanTerhapus !== false && !f.projectId) {
    for (const d of data.deleted) {
      const x = d.data ?? {};
      if (!brandOk(x.brand) || !selesaiOk(x.selesai) || !pertinggalOk(x.sampel_pertinggal)) continue;
      const asal = d.table_name === 'items' ? `Item ${d.project_nama ?? ''}`.trim() : d.table_name === 'projects' ? 'Project' : 'Sampel Belum Ada';
      const fields = d.table_name === 'projects' ? ([['Project', x.nama]] as Fields) : itemFields(x as Partial<Item>, d.project_nama ?? '');
      const hit = matchFields_(tokens, fields);
      if (hit)
        out.push({
          kind: 'terhapus', id: d.id, brand: (str(x.brand) as Brand | null) ?? null, lokasi: `Terhapus · ${asal}`, projectId: null,
          judul: str(x.nama_produk) ?? str(x.nama) ?? '(tanpa nama)', noBatch: str(x.no_batch), gramasi: str(x.gramasi), pic: str(x.pic),
          tanggalCpb: str(x.tanggal_cpb), sampelPertinggal: str(x.sampel_pertinggal), langkah: null, selesai: str(x.selesai), cocokDi: hit,
          info: `Dihapus ${formatIsoDate(d.deleted_at)} oleh ${d.deleted_by} (via ${d.deleted_via})`,
        });
    }
  }

  const order: Record<ResultKind, number> = { project: 0, item: 1, sampel: 2, terhapus: 3 };
  return out.sort((a, b) => order[a.kind] - order[b.kind] || a.lokasi.localeCompare(b.lokasi) || a.judul.localeCompare(b.judul) || (a.noBatch ?? '').localeCompare(b.noBatch ?? ''));
}
