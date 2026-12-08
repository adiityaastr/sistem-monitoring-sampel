import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { fetchDeletedRecords, fetchItems, fetchProducts, fetchProjects, fetchTransactions } from '../lib/data';
import type { DeletedRecord } from '../lib/globalSearch';
import { projectLabel } from '../lib/project';
import { brandSummary, computeQuality, picWorkload, SEVERITY_LABEL, sortIndicators, TANPA_PIC, type BrandSummary, type Indicator, type QualityRow, type Severity } from '../lib/quality';
import { STEP_BAR, type Tone } from '../lib/badge';
import { norm, STEP_ORDER } from '../lib/rules';
import { BRANDS, type Brand, type Item, type Product, type Project, type Transaction } from '../lib/types';
import { PageHeader } from '../components/Layout';
import { Badge, Button, EmptyState, ErrorBox, inputCls, Spinner, errMsg } from '../components/ui';
import { IconChevronDown } from '../components/icons';

interface Data {
  projects: Project[];
  items: Item[];
  products: Product[];
  deleted: DeletedRecord[];
  transactions: Transaction[];
  /** sumber opsional yang gagal dimuat */
  gagal: string[];
}

const SEVERITY_TONE: Record<Severity, Tone> = { merah: 'red', kuning: 'yellow', abu: 'gray' };
const SEVERITY_BORDER: Record<Severity, string> = { merah: 'border-l-rose-500', kuning: 'border-l-amber-500', abu: 'border-l-slate-400' };
const ROW_LIMIT = 50;

/** Dashboard kualitas data + ringkasan per brand (rencana §14–15). */
export function QualityPage() {
  const [params, setParams] = useSearchParams();
  const brand = (params.get('brand') ?? '') as Brand | '';
  const projectId = params.get('project') ?? '';
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());

  const load = () => {
    setError(null);
    setData(null);
    const gagal: string[] = [];
    const opt = <T,>(p: Promise<T[]>, nama: string) =>
      p.catch(() => {
        gagal.push(nama);
        return [] as T[];
      });
    Promise.all([
      fetchProjects(),
      fetchItems(),
      opt(fetchProducts(), 'master produk'),
      opt(fetchDeletedRecords(), 'arsip data terhapus'),
      opt(fetchTransactions({}, 500), 'transaksi'),
    ])
      .then(([projects, items, products, deleted, transactions]) => {
        setNow(new Date());
        setData({ projects, items, products, deleted, transactions, gagal });
      })
      .catch((e) => setError(errMsg(e)));
  };
  useEffect(load, []);

  const setParam = (k: string, v: string) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (v) n.set(k, v);
        else n.delete(k);
        // project lain brand → kosongkan filter project
        if (k === 'brand' && v && data) {
          const pid = n.get('project');
          if (pid && data.projects.find((x) => x.id === pid)?.brand !== v) n.delete('project');
        }
        return n;
      },
      { replace: true },
    );

  const indicators = useMemo(() => (data ? sortIndicators(computeQuality({ ...data, now, brand, projectId })) : []), [data, now, brand, projectId]);
  const selectCls = `${inputCls} !h-9 !w-auto max-w-full !text-[13px]`;
  const selectedProject = data?.projects.find((p) => p.id === projectId);
  const masalah = indicators.filter((i) => i.count > 0).length;

  return (
    <>
      <PageHeader
        title="Kualitas Data"
        subtitle="Data yang perlu dirapikan, ringkasan per brand, dan beban kerja per PIC. Klik kartu untuk melihat datanya."
        actions={
          <Button size="sm" onClick={load}>
            Muat ulang
          </Button>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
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
                {norm(p.project_selesai) === 'SUDAH' ? ' (selesai)' : ''}
              </option>
            ))}
        </select>
      </div>

      {error ? (
        <ErrorBox message={error} onRetry={load} />
      ) : !data ? (
        <Spinner label="Memeriksa semua data…" />
      ) : (
        <div className="space-y-8">
          {data.gagal.length > 0 && (
            <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-[13px] text-amber-900">
              Sebagian data tidak bisa dimuat ({data.gagal.join(', ')}), indikator terkait mungkin 0.
            </p>
          )}

          <section aria-labelledby="q-indikator">
            <h2 id="q-indikator" className="mb-1 text-base font-bold text-slate-900">
              Indikator kualitas data
            </h2>
            <p className="mb-3 text-[13px] text-slate-600" aria-live="polite">
              {masalah === 0 ? 'Semua indikator aman.' : `${masalah} dari ${indicators.length} indikator perlu diperiksa.`}
              {selectedProject && ` Hanya ${projectLabel(selectedProject)}.`}
            </p>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {indicators.map((ind) => (
                <IndicatorCard key={ind.key} ind={ind} />
              ))}
            </div>
          </section>

          <BrandSection data={data} brand={brand} projectId={projectId} />
        </div>
      )}
    </>
  );
}

// ------------------------------------------------------------ indikator
function IndicatorCard({ ind }: { ind: Indicator }) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const ok = ind.count === 0;
  const panelId = `q-${ind.key}`;
  const rows = all ? ind.rows : ind.rows.slice(0, ROW_LIMIT);

  return (
    <div
      className={`rounded-xl border border-l-4 border-slate-200 bg-white shadow-sm ${ok ? 'border-l-emerald-500' : SEVERITY_BORDER[ind.severity]} ${open ? 'sm:col-span-2 xl:col-span-3' : ''}`}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={ok}
        aria-expanded={ok ? undefined : open}
        aria-controls={ok ? undefined : panelId}
        className="flex w-full items-start gap-3 rounded-xl px-4 py-3 text-left transition-colors enabled:hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:cursor-default"
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            {ok ? <Badge value="Aman" tone="green" /> : <Badge value={SEVERITY_LABEL[ind.severity]} tone={SEVERITY_TONE[ind.severity]} />}
          </div>
          <p className="mt-1.5 font-semibold text-slate-900">{ind.label}</p>
          <p className="mt-0.5 text-xs text-slate-600">{ind.keterangan}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span className={`text-2xl font-bold tabular-nums ${ok ? 'text-slate-400' : 'text-slate-900'}`}>{ind.count}</span>
          {!ok && <IconChevronDown className={`h-4 w-4 text-slate-500 transition-transform ${open ? 'rotate-180' : ''}`} />}
        </div>
      </button>
      {open && !ok && (
        <div id={panelId} className="border-t border-slate-100">
          {ind.groups ? (
            <div className="divide-y divide-slate-100">
              {ind.groups.slice(0, all ? undefined : ROW_LIMIT).map((g) => (
                <div key={g.label} className="py-1">
                  <p className="px-4 pt-2 text-[13px] font-bold text-slate-800">{g.label}</p>
                  <RowList rows={g.rows} />
                </div>
              ))}
            </div>
          ) : (
            <RowList rows={rows} />
          )}
          {(ind.groups ? ind.groups.length : ind.rows.length) > ROW_LIMIT && (
            <div className="border-t border-slate-100 px-4 py-2">
              <Button size="sm" variant="ghost" onClick={() => setAll((v) => !v)}>
                {all ? `Tampilkan ${ROW_LIMIT} pertama` : `Tampilkan semua (${ind.groups ? ind.groups.length : ind.rows.length})`}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function RowList({ rows }: { rows: QualityRow[] }) {
  return (
    <ul className="divide-y divide-slate-100">
      {rows.map((r) => {
        const body = (
          <div className="min-w-0 px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              {r.brand && <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[11px] font-bold text-white">{r.brand}</span>}
              <span className="break-words font-semibold text-slate-900">{r.judul}</span>
              {r.noBatch && <span className="text-[13px] tabular-nums text-slate-700">· {r.noBatch}</span>}
            </div>
            <div className="mt-0.5 break-words text-[13px] text-slate-600">
              <span className="font-medium text-slate-800">{r.lokasi}</span>
              {r.detail && <span> · {r.detail}</span>}
            </div>
          </div>
        );
        return (
          <li key={r.id}>
            {r.href ? (
              <Link to={r.href} className="block transition-colors hover:bg-sky-50 focus:outline-none focus-visible:bg-sky-50">
                {body}
              </Link>
            ) : (
              body
            )}
          </li>
        );
      })}
    </ul>
  );
}

// ------------------------------------------------------------ per brand
function BrandSection({ data, brand, projectId }: { data: Data; brand: Brand | ''; projectId: string }) {
  const summaries = useMemo(
    () => (brand ? [brand] : (['AZH', 'EPI'] as Brand[])).map((b) => brandSummary(data.projects, data.items, b, projectId || undefined)),
    [data, brand, projectId],
  );

  // item dalam cakupan ringkasan (project aktif, atau project terpilih)
  const scopeItems = useMemo(() => {
    const ids = new Set(data.projects.filter((p) => (projectId ? p.id === projectId : norm(p.project_selesai) !== 'SUDAH')).map((p) => p.id));
    return data.items.filter((i) => ids.has(i.project_id) && (!brand || i.brand === brand));
  }, [data, brand, projectId]);
  const pics = useMemo(() => picWorkload(scopeItems), [scopeItems]);
  const maxPic = Math.max(1, ...pics.map((p) => p.total));

  return (
    <>
      <section aria-labelledby="q-brand">
        <h2 id="q-brand" className="mb-1 text-base font-bold text-slate-900">
          Ringkasan per brand
        </h2>
        <p className="mb-3 text-[13px] text-slate-600">{projectId ? 'Dihitung dari project yang dipilih.' : 'Dihitung dari project yang belum selesai.'}</p>
        <div className="grid gap-3 lg:grid-cols-2">
          {summaries.map((s) => (
            <BrandCard key={s.brand} s={s} />
          ))}
        </div>
      </section>

      <section aria-labelledby="q-gabungan" className="grid gap-3 lg:grid-cols-2">
        <h2 id="q-gabungan" className="text-base font-bold text-slate-900 lg:col-span-2">
          Gabungan
        </h2>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h3 className="text-sm font-bold text-slate-900">Progres selesai per brand</h3>
          <p className="mb-3 text-xs text-slate-600">Selesai = kolom Selesai SUDAH atau sampel sudah jadi.</p>
          <div className="space-y-3">
            {summaries.map((s) => (
              <div key={s.brand}>
                <div className="mb-1 flex items-baseline justify-between gap-2 text-[13px]">
                  <span className="font-semibold text-slate-800">{s.brand}</span>
                  <span className="tabular-nums text-slate-700">
                    <b className="text-slate-900">{s.progres.persen}%</b> ({s.progres.selesai}/{s.progres.total} item)
                  </span>
                </div>
                <div className="h-2.5 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-label={`Progres ${s.brand}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={s.progres.persen}>
                  <div className="h-full rounded-full bg-emerald-500" style={{ width: `${s.progres.persen}%` }} />
                </div>
              </div>
            ))}
            <p className="text-[13px] text-slate-700">
              Project aktif: <b className="tabular-nums">{summaries.reduce((a, s) => a + s.projectAktif, 0)}</b> · Sampel tidak ada:{' '}
              <b className="tabular-nums">{summaries.reduce((a, s) => a + s.sampelTidakAda, 0)}</b>
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h3 className="text-sm font-bold text-slate-900">Beban kerja per PIC</h3>
          <p className="mb-3 text-xs text-slate-600">Jumlah item yang belum selesai.</p>
          {pics.length === 0 ? (
            <EmptyState title="Tidak ada item yang belum selesai" />
          ) : (
            <ul className="space-y-2">
              {pics.map((p) => (
                <li key={p.pic} className="grid grid-cols-[minmax(0,7rem)_1fr_auto] items-center gap-2 text-[13px] sm:grid-cols-[minmax(0,10rem)_1fr_auto]">
                  <span className={`truncate font-semibold ${p.pic === TANPA_PIC ? 'italic text-rose-700' : 'text-slate-800'}`} title={p.pic}>
                    {p.pic}
                  </span>
                  <span className="h-2.5 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
                    <span className={`block h-full rounded-full ${p.pic === TANPA_PIC ? 'bg-rose-400' : 'bg-sky-500'}`} style={{ width: `${(p.total / maxPic) * 100}%` }} />
                  </span>
                  <span className="whitespace-nowrap text-right tabular-nums text-slate-700">
                    <b className="text-slate-900">{p.total}</b>
                    {!brand && (
                      <span className="text-xs text-slate-500">
                        {' '}
                        (AZH {p.perBrand.AZH} · EPI {p.perBrand.EPI})
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </>
  );
}

function BrandCard({ s }: { s: BrandSummary }) {
  const stats: { label: string; value: number; warn?: boolean }[] = [
    { label: 'Project aktif', value: s.projectAktif },
    { label: 'Total item', value: s.totalItem },
    { label: 'Sampel belum dicek', value: s.belumDicek, warn: s.belumDicek > 0 },
    { label: 'Sampel tidak ada', value: s.sampelTidakAda, warn: s.sampelTidakAda > 0 },
    { label: 'Data tidak lengkap', value: s.tidakLengkap, warn: s.tidakLengkap > 0 },
  ];
  const maxStep = Math.max(1, ...STEP_ORDER.map((st) => s.perLangkah[st]));
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
          <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[11px] font-bold text-white">{s.brand}</span>
          Dashboard {s.brand}
        </h3>
        <span className="text-[13px] tabular-nums text-slate-700">
          <b className="text-slate-900">{s.progres.persen}%</b> selesai
        </span>
      </div>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {stats.map((st) => (
          <div key={st.label} className={`rounded-lg px-3 py-2 ${st.warn ? 'bg-amber-50 ring-1 ring-inset ring-amber-600/25' : 'bg-slate-50'}`}>
            <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">{st.label}</dt>
            <dd className={`text-lg font-bold tabular-nums ${st.warn ? 'text-amber-900' : 'text-slate-900'}`}>{st.value}</dd>
          </div>
        ))}
      </dl>
      <h4 className="mb-1.5 mt-4 text-xs font-bold uppercase tracking-wide text-slate-600">Langkah berikutnya</h4>
      <ul className="space-y-1.5">
        {STEP_ORDER.map((st) => (
          <li key={st} className="grid grid-cols-[minmax(0,1fr)_minmax(0,6rem)_2.5rem] items-center gap-2 text-[13px] sm:grid-cols-[14rem_1fr_2.5rem]">
            <span className="truncate text-slate-700" title={st}>
              {st}
            </span>
            <span className="h-2 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
              <span className={`block h-full rounded-full ${STEP_BAR[st] ?? 'bg-slate-400'}`} style={{ width: `${(s.perLangkah[st] / maxStep) * 100}%` }} />
            </span>
            <span className="text-right font-semibold tabular-nums text-slate-900">{s.perLangkah[st]}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
