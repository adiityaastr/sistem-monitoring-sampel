import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchItems, fetchProjects, updateItem } from '../lib/data';
import { formatIsoDate } from '../lib/columns';
import { projectLabel } from '../lib/project';
import { langkahBerikutnya, norm } from '../lib/rules';
import { BRANDS, SAMPEL_PERTINGGAL, type Brand, type Item, type Project } from '../lib/types';
import { PageHeader } from '../components/Layout';
import { SelectCell, TextCell } from '../components/cells';
import { Badge, EmptyState, ErrorBox, inputCls, Spinner, errMsg, useToast } from '../components/ui';
import { IconSearch } from '../components/icons';

type Tab = 'TIDAK ADA' | 'BELUM DICEK' | 'SEMUA';
const TABS: { key: Tab; label: string }[] = [
  { key: 'TIDAK ADA', label: 'Tidak ada' },
  { key: 'BELUM DICEK', label: 'Belum dicek' },
  { key: 'SEMUA', label: 'Keduanya' },
];

/**
 * Sampel Belum Ada = tampilan otomatis dari item project (satu sumber data,
 * rencana §2): item dengan sampel pertinggal TIDAK ADA atau BELUM DICEK.
 * Mengubah status di sini langsung mengubah item aslinya.
 */
export function SamplesPage() {
  const toast = useToast();
  const [items, setItems] = useState<Item[] | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('TIDAK ADA');
  const [brand, setBrand] = useState<Brand | ''>('');
  const [projectId, setProjectId] = useState('');
  const [q, setQ] = useState('');

  const load = () => {
    setError(null);
    Promise.all([fetchItems(), fetchProjects()]).then(([i, p]) => {
      setItems(i);
      setProjects(p);
    }, (e) => setError(errMsg(e)));
  };
  useEffect(load, []);

  const projById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const inScope = (it: Item) => (!brand || it.brand === brand) && (!projectId || it.project_id === projectId);
  const counts = useMemo(() => {
    const c: Record<Tab, number> = { 'TIDAK ADA': 0, 'BELUM DICEK': 0, SEMUA: 0 };
    for (const it of items ?? []) {
      if (!inScope(it)) continue;
      if (it.sampel_pertinggal === 'TIDAK ADA' || it.sampel_pertinggal === 'BELUM DICEK') {
        c[it.sampel_pertinggal]++;
        c.SEMUA++;
      }
    }
    return c;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, brand, projectId]);

  const shown = useMemo(() => {
    const key = norm(q);
    return (items ?? [])
      .filter((it) => (tab === 'SEMUA' ? it.sampel_pertinggal === 'TIDAK ADA' || it.sampel_pertinggal === 'BELUM DICEK' : it.sampel_pertinggal === tab))
      .filter(inScope)
      .filter((it) => !key || norm(`${it.nama_produk} ${it.no_batch ?? ''} ${it.gramasi ?? ''} ${it.pic ?? ''}`).includes(key))
      .sort(
        (a, b) =>
          projectLabel(projById.get(a.project_id)).localeCompare(projectLabel(projById.get(b.project_id))) ||
          norm(a.nama_produk).localeCompare(norm(b.nama_produk)) ||
          norm(a.no_batch).localeCompare(norm(b.no_batch)),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, tab, brand, projectId, q, projById]);

  const patch = async (id: string, p: Partial<Item>) => {
    const before = items?.find((i) => i.id === id);
    setItems((prev) => prev?.map((i) => (i.id === id ? { ...i, ...p } : i)) ?? prev);
    try {
      const saved = await updateItem(id, p);
      setItems((prev) => prev?.map((i) => (i.id === id ? saved : i)) ?? prev);
    } catch (e) {
      if (before) setItems((prev) => prev?.map((i) => (i.id === id ? before : i)) ?? prev);
      toast(`Gagal menyimpan: ${errMsg(e)}`, 'error');
    }
  };

  const selectCls = `${inputCls} !h-9 !w-auto !text-[13px]`;

  return (
    <>
      <PageHeader
        title="Sampel Belum Ada"
        subtitle="Item dari semua project yang sampel pertinggalnya TIDAK ADA atau BELUM DICEK. Ubah statusnya di sini atau di tabel project; keduanya data yang sama."
      />

      <div className="mb-3 flex flex-wrap items-center gap-2 text-[13px]">
        <div className="flex rounded-lg bg-white p-1 font-semibold ring-1 ring-slate-200" role="tablist" aria-label="Status sampel pertinggal">
          {TABS.map((t) => (
            <button
              key={t.key}
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => setTab(t.key)}
              className={`h-8 rounded-md px-3 transition-colors ${tab === t.key ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'}`}
            >
              {t.label} <span className="tabular-nums opacity-70">{counts[t.key]}</span>
            </button>
          ))}
        </div>
        <select aria-label="Brand" className={selectCls} value={brand} onChange={(e) => (setBrand(e.target.value as Brand | ''), setProjectId(''))}>
          <option value="">Semua brand</option>
          {BRANDS.map((b) => (
            <option key={b}>{b}</option>
          ))}
        </select>
        <select aria-label="Project" className={selectCls} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          <option value="">Semua project</option>
          {projects
            .filter((p) => !brand || p.brand === brand)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {projectLabel(p)}
              </option>
            ))}
        </select>
        <div className="relative min-w-0 flex-1 sm:max-w-xs">
          <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input type="search" aria-label="Cari produk" className={`${inputCls} !h-9 pl-9`} placeholder="Cari produk, batch, PIC…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>

      {error ? (
        <ErrorBox message={error} onRetry={load} />
      ) : !items ? (
        <Spinner />
      ) : shown.length === 0 ? (
        <EmptyState title="Tidak ada sampel">Tidak ada item dengan sampel pertinggal {tab === 'SEMUA' ? 'TIDAK ADA / BELUM DICEK' : tab} untuk filter ini.</EmptyState>
      ) : (
        <div className="max-h-[calc(100dvh-14rem)] overflow-auto rounded-xl border border-slate-200 bg-white shadow-sm">
          <table className="w-full min-w-[980px] border-separate border-spacing-0 text-left text-[13px]">
            <thead className="sticky top-0 z-10 bg-slate-50 text-xs font-semibold text-slate-700">
              <tr>
                {['Project', 'Nama produk', 'No batch', 'Gramasi', 'Tgl CPB', 'Sampel pertinggal', 'Status sampel', 'PIC', 'Langkah', 'Catatan sampel'].map((h) => (
                  <th key={h} className="whitespace-nowrap border-b border-slate-200 px-2 py-2">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((it, idx) => {
                const p = projById.get(it.project_id);
                const bg = idx % 2 ? 'bg-slate-50' : 'bg-white';
                return (
                  <tr key={it.id} className={bg}>
                    <td className="whitespace-nowrap border-b border-slate-100 px-2 py-1.5">
                      <Link to={`/project/${it.project_id}?cari=${encodeURIComponent(it.no_batch || it.nama_produk)}`} className="font-medium text-sky-700 hover:underline">
                        {projectLabel(p)}
                      </Link>
                    </td>
                    <td className="border-b border-slate-100 px-2 py-1.5 font-semibold text-slate-900">{it.nama_produk}</td>
                    <td className="whitespace-nowrap border-b border-slate-100 px-2 py-1.5 tabular-nums">{it.no_batch ?? '—'}</td>
                    <td className="whitespace-nowrap border-b border-slate-100 px-2 py-1.5">{it.gramasi ?? '—'}</td>
                    <td className="whitespace-nowrap border-b border-slate-100 px-2 py-1.5 tabular-nums">{formatIsoDate(it.tanggal_cpb) || '—'}</td>
                    <td className="border-b border-slate-100 px-2 py-1.5">
                      <SelectCell
                        required
                        label={`Sampel pertinggal ${it.nama_produk} ${it.no_batch ?? ''}`}
                        value={it.sampel_pertinggal}
                        options={SAMPEL_PERTINGGAL}
                        onSave={(v) => v && patch(it.id, { sampel_pertinggal: v as Item['sampel_pertinggal'] })}
                      />
                    </td>
                    <td className="border-b border-slate-100 px-2 py-1.5">
                      <Badge value={it.status_sampel} />
                    </td>
                    <td className="whitespace-nowrap border-b border-slate-100 px-2 py-1.5">{it.pic ?? '—'}</td>
                    <td className="border-b border-slate-100 px-2 py-1.5">
                      <Badge value={langkahBerikutnya(it)} className="!text-[11px]" />
                    </td>
                    <td className="min-w-[200px] border-b border-slate-100 px-2 py-1.5">
                      <TextCell multiline value={it.catatan_sampel} label={`Catatan sampel ${it.nama_produk} ${it.no_batch ?? ''}`} onSave={(v) => patch(it.id, { catatan_sampel: v })} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
