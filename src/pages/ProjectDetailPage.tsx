import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { deleteProject, fetchBatchIndex, fetchProducts, fetchProject, fetchProjects, insertItems, updateProject } from '../lib/data';
import { findProduct, gramasiWarning } from '../lib/products';
import { describeMatch, findBatchMatches, projectLabel, type BatchMatch } from '../lib/project';
import { exportProjectXlsx } from '../lib/excelExport';
import { langkahBerikutnya, norm, STEP_ORDER } from '../lib/rules';
import { STEP_BAR } from '../lib/badge';
import { kelompokOptions } from '../lib/koding';
import type { SortState } from '../lib/sorting';
import { useItems } from '../lib/useItems';
import type { Brand, Product, Project } from '../lib/types';
import { PageHeader } from '../components/Layout';
import { BulkBar, ItemTable } from '../components/ItemTable';
import { RekapPanel } from '../components/RekapPanel';
import { SelectCell } from '../components/cells';
import { useOptions } from '../components/OptionsProvider';
import { useAuth } from '../components/AuthProvider';
import { Button, ErrorBox, Field, inputCls, Modal, Spinner, errMsg, useToast } from '../components/ui';
import { IconArrowLeft, IconChevronDown, IconDownload, IconExternal, IconFolder, IconHistory, IconPencil, IconPlus, IconSearch } from '../components/icons';
import { HistoryModal } from '../components/HistoryModal';

export function ProjectDetailPage() {
  const { id } = useParams<{ id: string }>();
  const toast = useToast();
  const { options } = useOptions();
  const [project, setProject] = useState<Project | null>(null);
  const [projectError, setProjectError] = useState<string | null>(null);
  const { items, setItems, loading, error, reload, patch, bulk, remove } = useItems(id);
  // ?cari=… dari halaman Cari langsung mengisi kotak pencarian
  const [params] = useSearchParams();
  const [search, setSearch] = useState(() => params.get('cari') ?? '');
  // di HP rekap disembunyikan dulu agar tabel item langsung terlihat
  const [showRekap, setShowRekap] = useState(() => typeof window === 'undefined' || window.matchMedia('(min-width: 640px)').matches);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // urutan kolom; null = urutan bawaan
  const [sort, setSort] = useState<SortState | null>(null);

  useEffect(() => {
    if (!id) return;
    fetchProject(id).then(setProject, (e) => setProjectError(errMsg(e)));
  }, [id]);

  // satu project = satu brand, jadi pilihan kelompok koding cukup dari item project ini
  const kelompok = useMemo(() => kelompokOptions(items), [items]);
  const selectedItems = useMemo(() => items.filter((i) => selected.has(i.id)), [items, selected]);

  const stepCounts = useMemo(() => {
    const c = new Map<string, number>();
    for (const it of items) c.set(langkahBerikutnya(it), (c.get(langkahBerikutnya(it)) ?? 0) + 1);
    return c;
  }, [items]);

  const saveProject = async (p: Partial<Project>) => {
    if (!project) return;
    const before = project;
    setProject({ ...project, ...p });
    try {
      setProject(await updateProject(project.id, p));
    } catch (e) {
      setProject(before);
      toast(`Gagal menyimpan: ${errMsg(e)}`, 'error');
    }
  };

  if (projectError) return <ErrorBox message={projectError} />;
  if (!project) return <Spinner />;

  return (
    <>
      <Link to="/" className="-ml-2 mb-1 inline-flex h-9 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-slate-600 transition-colors hover:bg-white hover:text-slate-900 print:hidden">
        <IconArrowLeft />
        Semua project
      </Link>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-slate-900 px-2 py-0.5 text-base font-bold text-white sm:text-lg">{project.brand}</span>
            {project.nama}
          </span>
        }
        subtitle={
          <span className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {project.link_folder_desain ? (
              <a href={project.link_folder_desain} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 font-semibold text-sky-700 hover:underline">
                <IconFolder />
                Folder desain
                <IconExternal className="h-3.5 w-3.5" />
              </a>
            ) : (
              <span className="font-medium text-rose-700">Link folder desain belum diisi</span>
            )}
            <span className="flex items-center gap-1.5">
              Full cetak
              <SelectCell label="Full cetak" value={project.full_cetak} options={options.status} onSave={(v) => saveProject({ full_cetak: v ?? 'BELUM' })} />
            </span>
            <span className="flex items-center gap-1.5">
              Project selesai
              <SelectCell label="Project selesai" value={project.project_selesai} options={options.status} onSave={(v) => saveProject({ project_selesai: v ?? 'BELUM' })} />
            </span>
          </span>
        }
        actions={
          <>
            <Button onClick={() => setEditing(true)}>
              <IconPencil className="h-3.5 w-3.5" />
              Ubah project
            </Button>
            <Button onClick={() => setShowHistory(true)}>
              <IconHistory className="h-3.5 w-3.5" />
              Riwayat
            </Button>
            <Button onClick={() => exportProjectXlsx(project, items).catch((e) => toast(errMsg(e), 'error'))}>
              <IconDownload />
              Ekspor Excel
            </Button>
            <Button variant="primary" onClick={() => setAdding(true)}>
              <IconPlus />
              Tambah item {project.brand}
            </Button>
          </>
        }
      />

      {/* ringkasan tahap */}
      <div className="mb-5 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
        {STEP_ORDER.map((s) => {
          const n = stepCounts.get(s) ?? 0;
          return (
            <div key={s} className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 shadow-sm">
              <div className="flex items-center gap-1.5 text-xs font-medium leading-tight text-slate-600">
                <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${STEP_BAR[s]}`} />
                {s}
              </div>
              <div className={`mt-1 text-2xl font-bold tabular-nums ${n ? 'text-slate-900' : 'text-slate-400'}`}>{n}</div>
            </div>
          );
        })}
      </div>

      <div className="mb-4">
        <button
          className="-ml-2 mb-2 inline-flex h-9 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-slate-600 transition-colors hover:bg-white hover:text-slate-900 print:hidden"
          onClick={() => setShowRekap((v) => !v)}
          aria-expanded={showRekap}
        >
          <IconChevronDown className={`h-4 w-4 transition-transform duration-200 ${showRekap ? '' : '-rotate-90'}`} />
          {showRekap ? 'Sembunyikan rekap monitoring' : 'Tampilkan rekap monitoring'}
        </button>
        {showRekap && <RekapPanel items={items} />}
      </div>

      {/* menempel tepat di bawah header; naik ke paling atas saat header disembunyikan (HP/tablet) */}
      <div className="sticky top-[var(--header-h,57px)] z-30 -mx-4 mb-3 flex items-center gap-2 bg-slate-100/95 px-4 py-2 pr-[calc(1rem+var(--nav-fab,0px))] backdrop-blur print:hidden">
        <div className="relative min-w-0 flex-1 sm:max-w-sm">
          <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            type="search"
            className={`${inputCls} pl-9`}
            placeholder="Cari…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Cari nama produk atau no batch"
          />
        </div>
        <span className="shrink-0 text-sm text-slate-600">
          <b className="font-semibold text-slate-900">{items.length}</b> item {project.brand}
        </span>
      </div>

      {loading ? (
        <Spinner />
      ) : error ? (
        <ErrorBox message={error} onRetry={reload} />
      ) : (
        <ItemTable items={items} search={search} onPatch={patch} selected={selected} setSelected={setSelected} kelompok={kelompok} sort={sort} onSortChange={setSort} />
      )}

      {selected.size > 0 && (
        <BulkBar
          kelompok={kelompok}
          items={selectedItems}
          onClear={() => setSelected(new Set())}
          onApply={(p) => bulk([...selected], p)}
          onDelete={async (alasan) => {
            // konfirmasi & alasan sudah lewat pratinjau di BulkBar
            await remove([...selected], alasan);
            setSelected(new Set());
          }}
        />
      )}
      {selected.size > 0 && <div className="h-20" />}

      <AddItemModal
        open={adding}
        project={project}
        onClose={() => setAdding(false)}
        onSave={async (row) => {
          const [created] = await insertItems([{ ...row, project_id: project.id }]);
          setItems((prev) => (prev.some((i) => i.id === created.id) ? prev : [...prev, created]));
          toast('Item ditambahkan');
        }}
      />
      <HistoryModal open={showHistory} title={`Riwayat perubahan — ${projectLabel(project)}`} projectId={project.id} onClose={() => setShowHistory(false)} />
      <EditProjectModal open={editing} project={project} onClose={() => setEditing(false)} onSave={saveProject} />
    </>
  );
}

type NewItem = Parameters<typeof insertItems>[0][number];

function AddItemModal({ open, project, onClose, onSave }: { open: boolean; project: Project; onClose: () => void; onSave: (row: Omit<NewItem, 'project_id'>) => Promise<void> }) {
  const { options, picOptions } = useOptions();
  const toast = useToast();
  const brand: Brand = project.brand;
  const [form, setForm] = useState({ nama_produk: '', gramasi: '', no_batch: '', tanggal_cpb: '', sediaan: '', kebutuhan: '', pic: '' });
  const [busy, setBusy] = useState(false);
  // batch yang sama ditemukan di project lain: tampilkan dulu, simpan hanya bila dikonfirmasi
  const [dupes, setDupes] = useState<BatchMatch[] | null>(null);
  // master produk brand ini: saran nama, isi otomatis, peringatan gramasi
  const [products, setProducts] = useState<Product[]>([]);

  useEffect(() => {
    if (open) {
      setForm((f) => ({ ...f, no_batch: '' }));
      setDupes(null);
      fetchProducts().then((ps) => setProducts(ps.filter((p) => p.brand === brand && p.aktif)), () => setProducts([]));
    }
  }, [open, brand]);

  const master = findProduct(products, brand, form.nama_produk);
  const aliasOf = master && norm(master.nama) !== norm(form.nama_produk) ? master.nama : null;
  const gramWarn = gramasiWarning(master, form.gramasi);

  // nama cocok dengan master: isi sediaan & gramasi yang masih kosong
  const applyMaster = () => {
    if (!master) return;
    setForm((f) => ({ ...f, sediaan: f.sediaan || master.sediaan || '', gramasi: f.gramasi || master.gramasi || '' }));
  };

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
    if (k === 'no_batch') setDupes(null);
  };

  const save = async (keepOpen: boolean, allowOtherProject = false) => {
    if (!form.nama_produk.trim()) return;
    setBusy(true);
    try {
      // cek duplikat brand + no batch di SELURUH project (rencana §6)
      if (!allowOtherProject && norm(form.no_batch)) {
        const [index, projects] = await Promise.all([fetchBatchIndex(), fetchProjects()]);
        const matches = findBatchMatches(brand, form.no_batch, index, projects);
        if (matches.some((m) => m.item.project_id === project.id)) {
          toast(`No batch ini sudah ada di project ini: ${matches.find((m) => m.item.project_id === project.id)!.item.nama_produk}`, 'error');
          return;
        }
        if (matches.length) {
          setDupes(matches);
          return;
        }
      }
      await onSave({
        brand,
        // alias di master produk → nama resmi
        nama_produk: master ? master.nama : form.nama_produk.trim().toUpperCase(),
        gramasi: form.gramasi.trim() || null,
        no_batch: norm(form.no_batch) || null,
        sediaan: form.sediaan || null,
        kebutuhan: form.kebutuhan || null,
        cek_kemasan: 'BELUM',
        status_desain_manual: null,
        file_kemasan: null,
        kemasan: null,
        kelompok_koding: null,
        diserahkan_ke_koding: 'BELUM',
        koding_kemasan: 'BELUM',
        diserahkan_ke_produksi: 'BELUM',
        tanggal_diserahkan: null,
        tanggal_diserahkan_koding: null,
        tanggal_terima_koding: null,
        tanggal_terima_produksi: null,
        status_sampel: 'BELUM DIBUAT',
        selesai: 'BELUM',
        catatan: null,
        catatan_sampel: null,
        pic: form.pic || null,
        tanggal_cpb: form.tanggal_cpb || null,
        sampel_pertinggal: 'BELUM DICEK',
      });
      setDupes(null);
      if (keepOpen) setForm((f) => ({ ...f, no_batch: '', tanggal_cpb: '' }));
      else onClose();
    } catch (e) {
      const m = errMsg(e);
      toast(m.includes('duplicate') ? 'No batch ini sudah ada untuk brand tersebut di project ini' : m, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title={`Tambah item — ${projectLabel(project)}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Batal</Button>
          <Button disabled={busy || !form.nama_produk.trim()} onClick={() => save(true)}>
            Simpan & tambah batch lain
          </Button>
          <Button variant="primary" disabled={busy || !form.nama_produk.trim()} onClick={() => save(false)}>
            Simpan
          </Button>
        </>
      }
    >
      {dupes && (
        <div role="alert" className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="font-semibold">Batch {norm(form.no_batch)} sudah ada untuk brand {brand}:</p>
          <ul className="mt-1 list-disc pl-5">
            {dupes.map((m) => (
              <li key={m.item.id}>{describeMatch(m)}</li>
            ))}
          </ul>
          <p className="mt-2">Biasanya ini data ganda. Tambahkan hanya bila memang batch yang sama dipakai lagi di project ini.</p>
          <div className="mt-2 flex gap-2">
            <Button size="sm" onClick={() => setDupes(null)}>
              Periksa lagi
            </Button>
            <Button size="sm" variant="danger" disabled={busy} onClick={() => save(false, true)}>
              Tetap tambahkan
            </Button>
          </div>
        </div>
      )}
      <div className="grid grid-cols-2 gap-4">
        <Field label="Brand">
          <input className={`${inputCls} bg-slate-50`} value={brand} readOnly aria-readonly title="Mengikuti brand project" />
        </Field>
        <Field label="Gramasi">
          <input className={inputCls} value={form.gramasi} onChange={set('gramasi')} placeholder={master?.gramasi ?? '150 ML'} />
          {gramWarn && <span className="mt-1 block text-xs font-medium text-amber-800">{gramWarn}</span>}
        </Field>
        <div className="col-span-2">
          <Field label="Nama produk" hint={master ? undefined : products.length ? 'Belum ada di master produk; boleh tetap disimpan.' : undefined}>
            <input className={inputCls} value={form.nama_produk} onChange={set('nama_produk')} onBlur={applyMaster} list="master-produk" autoFocus autoComplete="off" />
          </Field>
          <datalist id="master-produk">
            {products.map((p) => (
              <option key={p.id} value={p.nama}>
                {[p.gramasi, p.sediaan].filter(Boolean).join(' · ')}
              </option>
            ))}
          </datalist>
          {aliasOf && <p className="mt-1 text-xs text-sky-800">Alias dari master produk: akan disimpan sebagai <b>{aliasOf}</b>.</p>}
        </div>
        <Field label="No batch" hint="6 digit terakhir = tanggal (DDMMYY)">
          <input className={inputCls} value={form.no_batch} onChange={set('no_batch')} placeholder="SKD 130426" />
        </Field>
        <Field label="Tanggal CPB">
          <input type="date" className={inputCls} value={form.tanggal_cpb} onChange={set('tanggal_cpb')} />
        </Field>
        <Field label="Sediaan">
          <select className={inputCls} value={form.sediaan} onChange={set('sediaan')}>
            <option value="">—</option>
            {options.sediaan.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        </Field>
        <Field label="Kebutuhan">
          <select className={inputCls} value={form.kebutuhan} onChange={set('kebutuhan')}>
            <option value="">Belum ditentukan</option>
            {options.kebutuhan.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        </Field>
        <Field label="PIC">
          <select className={inputCls} value={form.pic} onChange={set('pic')}>
            <option value="">Belum ada PIC</option>
            {picOptions.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        </Field>
      </div>
    </Modal>
  );
}

function EditProjectModal({ open, project, onClose, onSave }: { open: boolean; project: Project; onClose: () => void; onSave: (p: Partial<Project>) => Promise<void> }) {
  const nav = useNavigate();
  const toast = useToast();
  const { isAdmin } = useAuth();
  const [nama, setNama] = useState(project.nama);
  const [link, setLink] = useState(project.link_folder_desain ?? '');
  const [tenggat, setTenggat] = useState(project.tenggat ?? '');

  useEffect(() => {
    if (open) {
      setNama(project.nama);
      setLink(project.link_folder_desain ?? '');
      setTenggat(project.tenggat ?? '');
    }
  }, [open, project]);

  return (
    <Modal
      open={open}
      title="Ubah project"
      onClose={onClose}
      footer={
        <>
          {isAdmin && (
            <Button
              variant="danger"
              className="mr-auto"
              onClick={async () => {
                const alasan = prompt(`Hapus ${projectLabel(project)} beserta SEMUA itemnya?
Project dan item disimpan di Arsip dan bisa dipulihkan.

Tulis alasan penghapusan:`);
                if (alasan === null) return;
                if (!alasan.trim()) {
                  toast('Alasan penghapusan wajib diisi', 'error');
                  return;
                }
                try {
                  await deleteProject(project.id, alasan.trim());
                  toast('Project dihapus. Bisa dipulihkan dari menu Arsip.');
                  nav('/');
                } catch (e) {
                  toast(errMsg(e), 'error');
                }
              }}
            >
              Hapus project
            </Button>
          )}
          <Button onClick={onClose}>Batal</Button>
          <Button
            variant="primary"
            onClick={async () => {
              await onSave({ nama: norm(nama) || project.nama, link_folder_desain: link.trim() || null, tenggat: tenggat || null });
              onClose();
            }}
          >
            Simpan
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Brand" hint="Brand project tidak bisa diganti setelah project berisi item.">
          <input className={`${inputCls} bg-slate-50`} value={project.brand} readOnly aria-readonly />
        </Field>
        <Field label="Nama project">
          <input className={inputCls} value={nama} onChange={(e) => setNama(e.target.value)} />
        </Field>
        <Field label="Link folder desain">
          <input className={inputCls} value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://drive.google.com/…" />
        </Field>
        <Field label="Tenggat" hint="Notifikasi muncul 7 hari sebelum tenggat dan setelah lewat.">
          <input type="date" className={inputCls} value={tenggat} onChange={(e) => setTenggat(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}
