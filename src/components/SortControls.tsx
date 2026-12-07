import type { SortDir, SortState } from '../lib/sorting';
import { nextSort } from '../lib/sorting';
import { Button } from './ui';
import { IconArrowDown, IconArrowUp, IconArrowUpDown } from './icons';

/**
 * Kontrol pengurutan bersama untuk tabel: judul kolom yang bisa diklik
 * (naik → turun → bawaan) dan menu "Urutkan" + tombol arah (untuk HP).
 */

const defaultDirLabel = (_key: string, dir: SortDir) => (dir === 'asc' ? 'A → Z' : 'Z → A');

/** Isi <th>: label kolom + panah status urutan. */
export function SortHeaderButton({
  colKey,
  label,
  sort,
  onSortChange,
  dirLabel = defaultDirLabel,
}: {
  colKey: string;
  label: string;
  sort: SortState | null;
  onSortChange: (s: SortState | null) => void;
  dirLabel?: (key: string, dir: SortDir) => string;
}) {
  const active = sort?.key === colKey ? sort.dir : null;
  return (
    <button
      type="button"
      onClick={() => onSortChange(nextSort(sort, colKey))}
      title={
        active ? `Diurutkan: ${dirLabel(colKey, active)}. Klik untuk ${active === 'asc' ? 'membalik' : 'kembali ke urutan bawaan'}.` : `Urutkan menurut ${label}`
      }
      className={`group/sort inline-flex w-full items-center gap-1 rounded-md px-1 py-1 text-left transition-colors hover:bg-slate-200/70 ${active ? 'text-sky-800' : ''}`}
    >
      {label}
      {active === 'asc' ? (
        <IconArrowUp className="h-3.5 w-3.5 text-sky-700" />
      ) : active === 'desc' ? (
        <IconArrowDown className="h-3.5 w-3.5 text-sky-700" />
      ) : (
        <IconArrowUpDown className="h-3.5 w-3.5 text-slate-400 opacity-60 group-hover/sort:opacity-100" />
      )}
    </button>
  );
}

/** Nilai aria-sort untuk <th>. */
export function ariaSort(sort: SortState | null, colKey: string): 'ascending' | 'descending' | 'none' {
  if (sort?.key !== colKey) return 'none';
  return sort.dir === 'asc' ? 'ascending' : 'descending';
}

/** Menu "Urutkan" + tombol arah. */
export function SortMenu({
  options,
  sort,
  onSortChange,
  defaultLabel,
  dirLabel = defaultDirLabel,
}: {
  options: { key: string; label: string }[];
  sort: SortState | null;
  onSortChange: (s: SortState | null) => void;
  defaultLabel: string;
  dirLabel?: (key: string, dir: SortDir) => string;
}) {
  return (
    <>
      <label className="flex items-center gap-1.5 text-[13px] text-slate-600">
        <IconArrowUpDown className="h-3.5 w-3.5" />
        Urutkan
        <select
          aria-label="Urutkan berdasarkan kolom"
          className="h-9 max-w-[11rem] cursor-pointer rounded-lg border border-slate-300 bg-white px-2 text-[13px] text-slate-800 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
          value={sort?.key ?? ''}
          onChange={(e) => onSortChange(e.target.value ? { key: e.target.value, dir: sort?.dir ?? 'asc' } : null)}
        >
          <option value="">{defaultLabel}</option>
          {options.map((o) => (
            <option key={o.key} value={o.key}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      {sort && (
        <Button size="sm" onClick={() => onSortChange({ ...sort, dir: sort.dir === 'asc' ? 'desc' : 'asc' })} title="Balik arah urutan">
          {sort.dir === 'asc' ? <IconArrowUp className="h-3.5 w-3.5" /> : <IconArrowDown className="h-3.5 w-3.5" />}
          {dirLabel(sort.key, sort.dir)}
        </Button>
      )}
    </>
  );
}
