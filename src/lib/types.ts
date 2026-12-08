export type Brand = 'EPI' | 'AZH';
export const BRANDS: Brand[] = ['EPI', 'AZH'];

/** Status sampel pertinggal (terpisah dari status produksi sampel). Urutan = urutan pilihan. */
export const SAMPEL_PERTINGGAL = ['BELUM DICEK', 'ADA', 'TIDAK ADA', 'TIDAK BERLAKU'] as const;
export type SampelPertinggal = (typeof SAMPEL_PERTINGGAL)[number];

export interface Project {
  id: string;
  /** satu project hanya untuk satu brand */
  brand: Brand;
  nama: string;
  link_folder_desain: string | null;
  /** tenggat waktu project (YYYY-MM-DD) */
  tenggat?: string | null;
  full_cetak: string;
  project_selesai: string;
  created_at?: string;
  updated_by?: string | null;
  updated_at?: string;
}

export interface Item {
  id: string;
  project_id: string;
  brand: Brand;
  nama_produk: string;
  gramasi: string | null;
  no_batch: string | null;
  sediaan: string | null;
  kebutuhan: string | null;
  cek_kemasan: string | null;
  status_desain_manual: string | null;
  file_kemasan: string | null;
  kemasan: string | null;
  kelompok_koding: string | null;
  diserahkan_ke_koding: string | null;
  koding_kemasan: string | null;
  diserahkan_ke_produksi: string | null;
  /** tanggal diserahkan ke produksi */
  tanggal_diserahkan: string | null;
  /** tanggal diserahkan ke koding */
  tanggal_diserahkan_koding: string | null;
  /** tanggal hasil koding diterima dari tim koding */
  tanggal_terima_koding: string | null;
  /** tanggal sampel diterima dari produksi */
  tanggal_terima_produksi: string | null;
  status_sampel: string | null;
  /** Tanggal CPB (YYYY-MM-DD) */
  tanggal_cpb: string | null;
  /** status sampel pertinggal */
  sampel_pertinggal: SampelPertinggal;
  selesai: string | null;
  catatan: string | null;
  catatan_sampel: string | null;
  /** PIC (penanggung jawab): nama anggota tim */
  pic: string | null;
  updated_by?: string | null;
  updated_at?: string;
}

/** Kolom item yang boleh diisi user (tanpa id & audit). */
export type ItemInput = Omit<Item, 'id' | 'updated_by' | 'updated_at'>;

export interface SampleMissing {
  id: string;
  brand: Brand;
  nama_produk: string;
  gramasi: string | null;
  no_batch: string | null;
  sediaan: string | null;
  cek_kemasan: string | null;
  kemasan: string | null;
  selesai: string | null;
  updated_by?: string | null;
  updated_at?: string;
}

/** Master produk per brand (nama resmi + standar + alias ejaan lain). */
export interface Product {
  id: string;
  brand: Brand;
  nama: string;
  kode: string | null;
  sediaan: string | null;
  gramasi: string | null;
  kemasan: string | null;
  alias: string[];
  catatan: string | null;
  aktif: boolean;
  updated_by?: string | null;
  updated_at?: string;
}

/** Satu baris riwayat perubahan (tabel audit_log, diisi trigger database). */
export interface AuditEntry {
  id: number;
  table_name: string;
  record_id: string | null;
  project_id: string | null;
  action: 'INSERT' | 'UPDATE' | 'DELETE';
  /** {kolom: [lama, baru]} */
  changes: Record<string, [unknown, unknown]>;
  changed_by: string | null;
  /** WEB, AI, API, IMPOR, PULIHKAN, MCP */
  source: string | null;
  at: string;
  transaction_id?: string | null;
  brand?: Brand | null;
}

export type OptionKategori = 'status' | 'sediaan' | 'kebutuhan' | 'kemasan' | 'status_sampel' | 'pic';

export interface MasterOption {
  id: string;
  kategori: OptionKategori;
  nilai: string;
  urutan: number;
  aktif: boolean;
}

export interface TeamMember {
  id: string;
  email: string;
  nama: string | null;
  role: 'admin' | 'member';
  aktif: boolean;
  /** brand yang boleh dilihat & dikelola (admin selalu semua) */
  brands?: Brand[];
  boleh_impor?: boolean;
  boleh_hapus?: boolean;
  boleh_pulihkan?: boolean;
  boleh_rollback?: boolean;
}

export type Izin = 'impor' | 'hapus' | 'pulihkan' | 'rollback';

/** Satu operasi massal yang tercatat (tabel transactions). */
export interface Transaction {
  id: string;
  /** IMPOR, UBAH_MASSAL, HAPUS, PULIHKAN, KELOMPOK_KODING, ROLLBACK */
  jenis: string;
  label: string;
  brand: Brand | null;
  project_id: string | null;
  source: string | null;
  created_by: string | null;
  created_at: string;
  jumlah: number;
  status: 'BERHASIL' | 'DIBATALKAN';
  rollback_of: string | null;
  rolled_back_at: string | null;
  rolled_back_by: string | null;
  rolled_back_tx: string | null;
}

export interface RollbackPlanStep {
  aksi: 'PULIHKAN' | 'KEMBALIKAN' | 'HAPUS';
  tabel: string;
  record_id: string;
  nama: string;
  kolom?: Record<string, { sekarang: unknown; menjadi: unknown }>;
}

export interface RollbackConflict {
  tabel: string;
  record_id: string;
  nama?: string;
  kolom?: string;
  sekarang?: unknown;
  nilai_transaksi?: unknown;
  alasan: string;
}

export interface RollbackResult {
  transaksi: string;
  disimpan: boolean;
  rencana: RollbackPlanStep[];
  konflik: RollbackConflict[];
  rollback_transaction_id: string | null;
}

export interface MemberPrefs {
  email: string;
  notif_seen_at: string | null;
  notif_muted: string[];
}

/** Token akses MCP untuk asisten AI (hanya hash yang disimpan di database). */
export interface McpToken {
  id: string;
  member_email: string;
  label: string | null;
  token_prefix: string;
  created_at: string;
  last_used_at: string | null;
  /** true = boleh menambah/mengubah data lewat MCP */
  can_write: boolean;
  /** true = boleh menghapus lewat MCP/API (project hanya bila pemiliknya admin) */
  can_delete: boolean;
}
