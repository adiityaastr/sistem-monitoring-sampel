import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { fetchDeletedRecords, fetchItems, fetchProjects } from '../lib/data';
import { formatIsoDate } from '../lib/columns';
import { globalSearch, type DeletedRecord, type ResultKind, type SearchResult } from '../lib/globalSearch';
import { projectLabel } from '../lib/project';
import { BRANDS, SAMPEL_PERTINGGAL, type Brand, type Item, type Project, type SampleMissing } from '../lib/types';
import { PageHeader } from '../components/Layout';
import { Badge, EmptyState, ErrorBox, inputCls, Spinner, errMsg } from '../components/ui';
import { IconSearch } from '../components/icons';

const KIND_TITLE: Record<ResultKind, string> = {
  project: 'Project',
  item: 'Item produk / batch',
  sampel: 'Sampel Belum Ada',
  terhapus: 'Data terhapus (arsip)',
};

interface Data {
  projects: Project[];
  items: Item[];
  samples: SampleMissing[];
  deleted: DeletedRecord[];
}

/** Pencarian global ke semua project AZH & EPI, sampel, dan arsip terhapus (rencana §5). */
export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const brand = (params.get('brand') ?? '') as Brand | '';
  const projectId = params.get('project') ?? '';
  const pertinggal = params.get('pertinggal') ?? '';
  const selesai = (params.get('selesai') ?? '') as '' | 'sudah' | 'belum';
  const terhapus = params.get('terhapus') !== '0';

  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState(q);

  useEffect(() => setDraft(q), [q]);

  const load = () => {
    setError(null);
    // "Sampel Belum Ada" kini bagian dari item (sampel pertinggal), tabel lamanya tidak dicari lagi
    Promise.all([fetchProjects(), fetchItems(), fetchDeletedRecords().catch(() => [] as DeletedRecord[])])
      .then(([projects, items, deleted]) => setData({ projects, items, samples: [], deleted }))
      .catch((e) => setError(errMsg(e)));
  };
  useEffect(load, []);

  const setParam = (k: string, v: string) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (v) n.set(k, v);
        else n.delete(k);
        return n;
      },
      { replace: true },
    );

  // ketik → hasil langsung berubah; URL ikut diperbarui agar bisa dibagikan
  useEffect(() => {
    const t = setTimeout(() => draft !== q && setParam('q', draft.trim() ? draft : ''), 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  const results = useMemo(
    () => (data ? globalSearch(q, data, { brand, projectId, sampelPertinggal: pertinggal, selesai, sertakanTerhapus: terhapus }) : []),
    [data, q, brand, projectId, pertinggal, selesai, terhapus],
  );
  const groups = (['project', 'item', 'sampel', 'terhapus'] as ResultKind[]).map((k) => ({ kind: k, list: results.filter((r) => r.kind === k) })).filter((g) => g.list.length);
  const selectCls = `${inputCls} !h-9 !w-auto !text-[13px]`;

  return (
    <>
      <PageHeader title="Cari" subtitle="Cari di semua project AZH & EPI (aktif dan selesai), termasuk sampel pertinggal, dan data yang sudah dihapus." />

      <div className="mb-3 flex flex-col gap-2">
        <div className="relative max-w-2xl">
          <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            type="search"
            autoFocus
            aria-label="Kata kunci pencarian"
            className={`${inputCls} !h-11 pl-9 text-base`}
            placeholder="Nama produk, no batch, PIC, kelompok koding, tanggal CPB, catatan…"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[13px] text-slate-700">
          <select aria-label="Filter brand" className={selectCls} value={brand} onChange={(e) => setParam('brand', e.target.value)}>
            <option value="">Semua brand</option>
            {BRANDS.map((b) => (
              <option key={b}>{b}</option>
            ))}
          </select>
          <select aria-label="Filter project" className={selectCls} value={projectId} onChange={(e) => setParam('project', e.target.value)}>
            <option value="">Semua project</option>
            {data?.projects
              .filter((p) => !brand || p.brand === brand)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {projectLabel(p)}
                </option>
              ))}
          </select>
          <select aria-label="Filter sampel pertinggal" className={selectCls} value={pertinggal} onChange={(e) => setParam('pertinggal', e.target.value)}>
            <option value="">Sampel pertinggal: semua</option>
            {SAMPEL_PERTINGGAL.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <select aria-label="Filter selesai" className={selectCls} value={selesai} onChange={(e) => setParam('selesai', e.target.value)}>
            <option value="">Selesai: semua</option>
            <option value="sudah">Sudah selesai</option>
            <option value="belum">Belum selesai</option>
          </select>
          <label className="flex h-9 cursor-pointer items-center gap-2 px-1">
            <input type="checkbox" className="h-4 w-4 cursor-pointer rounded border-slate-400" checked={terhapus} onChange={(e) => setParam('terhapus', e.target.checked ? '' : '0')} />
            Sertakan data terhapus
          </label>
        </div>
      </div>

      {error ? (
        <ErrorBox message={error} onRetry={load} />
      ) : !data ? (
        <Spinner label="Memuat semua data…" />
      ) : !q.trim() ? (
        <EmptyState title="Ketik kata kunci">
          Contoh: <b>GIFIX</b>, <b>BKL 021026</b>, <b>AZH 14</b>, <b>28/10/2026</b>, atau nama PIC. Beberapa kata dicari bersamaan.
        </EmptyState>
      ) : results.length === 0 ? (
        <EmptyState title="Tidak ditemukan">Tidak ada data yang cocok dengan “{q}”. Coba kata yang lebih pendek atau hapus filter.</EmptyState>
      ) : (
        <div className="space-y-6">
          <p className="text-[13px] text-slate-600" aria-live="polite">
            <b className="text-slate-900">{results.length}</b> hasil untuk “{q}”
          </p>
          {groups.map((g) => (
            <section key={g.kind}>
              <h2 className="mb-2 text-sm font-bold uppercase tracking-wider text-slate-600">
                {KIND_TITLE[g.kind]} <span className="font-medium normal-case tracking-normal text-slate-500">· {g.list.length}</span>
              </h2>
              <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
                {g.list.map((r) => (
                  <ResultRow key={`${r.kind}:${r.id}`} r={r} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </>
  );
}

function ResultRow({ r }: { r: SearchResult }) {
  const href =
    r.kind === 'project' ? `/project/${r.projectId}` : r.kind === 'item' ? `/project/${r.projectId}?cari=${encodeURIComponent(r.noBatch || r.judul)}` : r.kind === 'sampel' ? '/sampel' : null;
  const facts: [string, string | null][] = [
    ['Batch', r.noBatch],
    ['Gramasi', r.gramasi],
    ['PIC', r.pic],
    ['Tgl CPB', r.tanggalCpb ? formatIsoDate(r.tanggalCpb) : null],
  ];
  const body = (
    <div className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          {r.brand && <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[11px] font-bold text-white">{r.brand}</span>}
          <span className="font-semibold text-slate-900">{r.judul}</span>
        </div>
        <div className="mt-0.5 text-[13px] text-slate-600">
          <span className="font-medium text-slate-800">{r.lokasi}</span>
          {facts
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <span key={k}>
                {' '}
                · {k}: <span className="tabular-nums text-slate-800">{v}</span>
              </span>
            ))}
        </div>
        {r.info && <div className="mt-0.5 text-xs text-slate-500">{r.info}</div>}
        <div className="mt-1 text-[11px] text-slate-500">Cocok di: {r.cocokDi.join(', ')}</div>
      </div>
      <div className="flex shrink-0 flex-wrap gap-1.5">
        {r.sampelPertinggal && <Badge value={r.sampelPertinggal} />}
        {r.langkah && <Badge value={r.langkah} />}
        {r.kind === 'terhapus' && <Badge value="TERHAPUS" tone="red" />}
      </div>
    </div>
  );
  return <li>{href ? <Link to={href} className="block transition-colors hover:bg-sky-50 focus:outline-none focus-visible:bg-sky-50">{body}</Link> : body}</li>;
}
