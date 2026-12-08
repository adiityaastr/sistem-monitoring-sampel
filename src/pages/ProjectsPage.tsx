import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { createProject, fetchItems, fetchProjects } from '../lib/data';
import { langkahBerikutnya, norm, STEP_ORDER, type Step } from '../lib/rules';
import { STEP_BAR } from '../lib/badge';
import { BRANDS, type Brand, type Item, type Project } from '../lib/types';
import { projectLabel } from '../lib/project';
import { useAuth } from '../components/AuthProvider';
import { PageHeader } from '../components/Layout';
import { Badge, Button, EmptyState, ErrorBox, Field, inputCls, Modal, Spinner, errMsg, useToast } from '../components/ui';
import { IconPlus } from '../components/icons';

export function ProjectsPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [hideDone, setHideDone] = useState(false);
  const [brandFilter, setBrandFilter] = useState<Brand | 'ALL'>('ALL');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [p, i] = await Promise.all([fetchProjects(), fetchItems()]);
      setProjects(p);
      setItems(i);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const byProject = useMemo(() => {
    const m = new Map<string, Item[]>();
    for (const it of items) m.set(it.project_id, [...(m.get(it.project_id) ?? []), it]);
    return m;
  }, [items]);

  const shown = projects.filter((p) => (!hideDone || norm(p.project_selesai) !== 'SUDAH') && (brandFilter === 'ALL' || p.brand === brandFilter));
  // tiap brand dikelompokkan sendiri; data operasional tidak dicampur
  const sections = BRANDS.map((b) => ({ brand: b, list: shown.filter((p) => p.brand === b) })).filter((s) => s.list.length);

  return (
    <>
      <PageHeader
        title="Project Sisipan"
        subtitle="Progres tiap sisipan berdasarkan langkah berikutnya per item."
        actions={
          <>
            <div className="flex rounded-lg bg-white p-1 text-sm font-semibold ring-1 ring-slate-200" role="group" aria-label="Tampilkan brand">
              {(['ALL', ...BRANDS] as const).map((b) => (
                <button
                  key={b}
                  aria-pressed={brandFilter === b}
                  className={`h-8 rounded-md px-3 transition-colors ${brandFilter === b ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'}`}
                  onClick={() => setBrandFilter(b)}
                >
                  {b === 'ALL' ? 'Semua' : b}
                </button>
              ))}
            </div>
            <label className="flex h-10 cursor-pointer items-center gap-2 px-1 text-sm text-slate-700">
              <input type="checkbox" className="h-4 w-4 cursor-pointer rounded border-slate-400" checked={hideDone} onChange={(e) => setHideDone(e.target.checked)} />
              Sembunyikan yang selesai
            </label>
            <Button variant="primary" onClick={() => setShowNew(true)}>
              <IconPlus />
              Project baru
            </Button>
          </>
        }
      />

      {loading ? (
        <Spinner />
      ) : error ? (
        <ErrorBox message={error} onRetry={load} />
      ) : shown.length === 0 ? (
        <EmptyState title="Belum ada project">
          Buat project baru, atau impor dari file Excel lama lewat menu <Link className="font-semibold text-sky-700" to="/impor">Impor</Link>.
        </EmptyState>
      ) : (
        <div className="space-y-8">
          {sections.map((s) => (
            <section key={s.brand} aria-label={`Project ${s.brand}`}>
              <h2 className="mb-3 text-sm font-bold uppercase tracking-wider text-slate-600">
                Brand {s.brand} <span className="font-medium normal-case tracking-normal text-slate-500">· {s.list.length} project</span>
              </h2>
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {s.list.map((p) => (
                  <ProjectCard key={p.id} project={p} items={byProject.get(p.id) ?? []} />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      <NewProjectModal open={showNew} onClose={() => setShowNew(false)} />
    </>
  );
}

function ProjectCard({ project, items }: { project: Project; items: Item[] }) {
  const counts = useMemo(() => {
    const c = Object.fromEntries(STEP_ORDER.map((s) => [s, 0])) as Record<Step, number>;
    for (const it of items) c[langkahBerikutnya(it)]++;
    return c;
  }, [items]);
  const total = items.length;
  const done = counts.SELESAI;
  const pct = total ? Math.round((done / total) * 100) : 0;

  return (
    <Link
      to={`/project/${project.id}`}
      className="group flex flex-col rounded-xl border border-slate-200 bg-white p-5 shadow-sm transition duration-200 hover:border-sky-300 hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-lg font-bold text-slate-900 group-hover:text-sky-800" title={projectLabel(project)}>
            <span className="shrink-0 rounded bg-slate-900 px-1.5 py-0.5 text-xs font-bold text-white">{project.brand}</span>
            <span className="truncate">{project.nama}</span>
          </h3>
          <p className="mt-0.5 text-sm text-slate-600">
            {total} item
            {project.tenggat && <TenggatBadge tenggat={project.tenggat} done={norm(project.project_selesai) === 'SUDAH'} />}
          </p>
        </div>
        <div className="text-right">
          <div className="text-2xl font-bold tabular-nums text-slate-900">{pct}%</div>
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">selesai</div>
        </div>
      </div>

      <div className="mt-4 flex h-3 overflow-hidden rounded-full bg-slate-100" aria-hidden>
        {STEP_ORDER.map((s) => (counts[s] ? <div key={s} className={STEP_BAR[s]} style={{ width: `${(counts[s] / total) * 100}%` }} /> : null))}
      </div>

      <dl className="mt-4 grid grid-cols-1 gap-y-1.5 text-[13px]">
        {STEP_ORDER.map((s) => (
          <div key={s} className="flex items-center justify-between gap-2">
            <dt className="flex min-w-0 items-center gap-1.5 text-slate-700">
              <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${STEP_BAR[s]}`} />
              <span className="truncate" title={s}>
                {s}
              </span>
            </dt>
            <dd className={`font-semibold tabular-nums ${counts[s] ? 'text-slate-900' : 'text-slate-400'}`}>{counts[s]}</dd>
          </div>
        ))}
      </dl>

      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-[13px] text-slate-600">
        <span>Full cetak</span>
        <Badge value={project.full_cetak} />
        <span className="ml-2">Project selesai</span>
        <Badge value={project.project_selesai} />
      </div>
    </Link>
  );
}

function NewProjectModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const nav = useNavigate();
  const toast = useToast();
  const { brands } = useAuth();
  const [brand, setBrand] = useState<Brand | ''>(brands.length === 1 ? brands[0] : '');
  const [nama, setNama] = useState('');
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!nama.trim() || !brand) return;
    setBusy(true);
    try {
      const p = await createProject({ brand, nama: norm(nama), link_folder_desain: link.trim() || null });
      toast(`Project ${projectLabel(p)} dibuat`);
      nav(`/project/${p.id}`);
    } catch (e) {
      toast(errMsg(e).includes('duplicate') ? `Project ${brand} — ${norm(nama)} sudah ada` : errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Project baru"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Batal</Button>
          <Button variant="primary" disabled={busy || !nama.trim() || !brand} onClick={save}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Brand" hint="Satu project hanya untuk satu brand. Brand tidak bisa diganti setelah project berisi item.">
          <div className="flex gap-2" role="radiogroup" aria-label="Brand">
            {brands.map((b) => (
              <button
                key={b}
                type="button"
                role="radio"
                aria-checked={brand === b}
                onClick={() => setBrand(b)}
                className={`h-10 flex-1 rounded-lg text-sm font-bold ring-1 transition-colors ${brand === b ? 'bg-slate-900 text-white ring-slate-900' : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50'}`}
              >
                {b}
              </button>
            ))}
          </div>
        </Field>
        <Field label="Nama project">
          <input className={inputCls} placeholder="SISIPAN 14" value={nama} onChange={(e) => setNama(e.target.value)} />
        </Field>
        <Field label="Link folder desain">
          <input className={inputCls} placeholder="https://drive.google.com/…" value={link} onChange={(e) => setLink(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

/** Tenggat project: merah bila lewat, kuning bila ≤ 7 hari lagi (selalu dengan teks). */
function TenggatBadge({ tenggat, done }: { tenggat: string; done: boolean }) {
  const [y, m, d] = tenggat.split('-').map(Number);
  const days = Math.round((new Date(y, m - 1, d).getTime() - new Date(new Date().toDateString()).getTime()) / 86400000);
  const label = `tenggat ${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
  const cls = done ? 'text-slate-500' : days < 0 ? 'font-semibold text-rose-700' : days <= 7 ? 'font-semibold text-amber-800' : 'text-slate-600';
  const note = done ? '' : days < 0 ? ` (lewat ${-days} hari)` : days <= 7 ? ` (${days === 0 ? 'hari ini' : `${days} hari lagi`})` : '';
  return (
    <span className={cls}>
      {' · '}
      {label}
      {note}
    </span>
  );
}
