import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { fetchMembers, fetchOptions } from '../lib/data';
import type { MasterOption, OptionKategori, TeamMember } from '../lib/types';

/** Cadangan bila tabel master_options kosong / gagal dimuat. */
export const DEFAULT_OPTIONS: Record<OptionKategori, string[]> = {
  status: ['SUDAH', 'BELUM', 'SISIPAN TAMBAHAN'],
  sediaan: ['COD', 'COD (SACHET)', 'COL', 'KAPSUL', 'SERBUK', 'SEMI SOLID', 'TEH'],
  kebutuhan: ['BUAT BARU', 'GANTI CODING', 'GANTI KEMASAN', 'PERBAIKI DESAIN', 'TIDAK PERLU'],
  kemasan: ['PERLU CETAK', 'TIDAK PERLU', 'SUDAH DICETAK'],
  status_sampel: ['BELUM DIBUAT', 'PROSES PRODUKSI', 'SAMPEL JADI'],
};

export const KATEGORI_LABEL: Record<OptionKategori, string> = {
  status: 'Status (Sudah/Belum)',
  sediaan: 'Sediaan',
  kebutuhan: 'Kebutuhan',
  kemasan: 'Kemasan',
  status_sampel: 'Status Sampel',
};

/** Nilai yang dipakai aturan otomatis — tidak boleh diubah/dihapus. */
export const SYSTEM_VALUES: Partial<Record<OptionKategori, string[]>> = {
  status: ['SUDAH', 'BELUM'],
  kebutuhan: ['TIDAK PERLU'],
  kemasan: ['PERLU CETAK'],
  status_sampel: ['SAMPEL JADI'],
};

/** Nama yang ditampilkan & disimpan sebagai PIC: nama anggota, atau email bila nama kosong. */
export function picName(m: Pick<TeamMember, 'nama' | 'email'>): string {
  return m.nama?.trim() || m.email;
}

interface OptionsState {
  raw: MasterOption[];
  options: Record<OptionKategori, string[]>;
  /** pilihan PIC = anggota tim yang aktif */
  picOptions: string[];
  reload: () => Promise<void>;
}

const Ctx = createContext<OptionsState>({ raw: [], options: DEFAULT_OPTIONS, picOptions: [], reload: async () => {} });

export function OptionsProvider({ children }: { children: ReactNode }) {
  const [raw, setRaw] = useState<MasterOption[]>([]);
  const [members, setMembers] = useState<TeamMember[]>([]);

  const reload = useCallback(async () => {
    const [opts, mems] = await Promise.allSettled([fetchOptions(), fetchMembers()]);
    setRaw(opts.status === 'fulfilled' ? opts.value : []);
    setMembers(mems.status === 'fulfilled' ? mems.value : []);
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  const options = useMemo(() => {
    const out = { ...DEFAULT_OPTIONS };
    for (const k of Object.keys(DEFAULT_OPTIONS) as OptionKategori[]) {
      const vals = raw.filter((o) => o.kategori === k && o.aktif).sort((a, b) => a.urutan - b.urutan).map((o) => o.nilai);
      if (vals.length) out[k] = vals;
    }
    return out;
  }, [raw]);

  const picOptions = useMemo(
    () => [...new Set(members.filter((m) => m.aktif).map(picName))].sort((a, b) => a.localeCompare(b, 'id', { sensitivity: 'base' })),
    [members],
  );

  return <Ctx.Provider value={{ raw, options, picOptions, reload }}>{children}</Ctx.Provider>;
}

export const useOptions = () => useContext(Ctx);
