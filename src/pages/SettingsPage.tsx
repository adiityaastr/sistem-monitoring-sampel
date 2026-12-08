import { useCallback, useEffect, useState } from 'react';
import { createMemberAccount, deleteMember, deleteOption, fetchMembers, setMemberPassword, upsertMember, upsertOption } from '../lib/data';
import { norm } from '../lib/rules';
import { BRANDS, type Brand, type MasterOption, type OptionKategori, type TeamMember } from '../lib/types';
import { PageHeader } from '../components/Layout';
import { KATEGORI_LABEL, SYSTEM_VALUES, useOptions } from '../components/OptionsProvider';
import { memberBrands, memberCan, useAuth } from '../components/AuthProvider';
import { McpAccessSection } from '../components/McpAccess';
import { ProductsSection } from '../components/ProductsSection';
import { Badge, Button, ErrorBox, Field, inputCls, Modal, Spinner, errMsg, useToast } from '../components/ui';
import { IconKey, IconX } from '../components/icons';

export function SettingsPage() {
  const { isAdmin } = useAuth();
  return (
    <>
      <PageHeader title="Pengaturan" subtitle={isAdmin ? 'Kelola pilihan dropdown, anggota tim, dan akses AI.' : 'Pilihan dropdown dan anggota tim hanya bisa diubah admin. Akses AI bisa diatur sendiri.'} />
      <div className="grid gap-6 xl:grid-cols-[3fr_2fr]">
        <OptionsSection />
        <MembersSection />
        <McpAccessSection />
        <div className="xl:col-span-2">
          <ProductsSection />
        </div>
      </div>
    </>
  );
}

// ------------------------------------------------------- master options

function OptionsSection() {
  const { raw, reload } = useOptions();
  const { isAdmin } = useAuth();
  const toast = useToast();
  const kategori = Object.keys(KATEGORI_LABEL) as OptionKategori[];

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      await reload();
      if (ok) toast(ok);
    } catch (e) {
      toast(errMsg(e).includes('duplicate') ? 'Nilai itu sudah ada' : errMsg(e), 'error');
    }
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white">
      <header className="border-b border-slate-100 px-4 py-3">
        <h2 className="font-bold text-slate-900">Pilihan dropdown</h2>
        <p className="text-xs text-slate-500">
          Nilai bergembok dipakai aturan otomatis sehingga tidak bisa diubah atau dihapus. Mengganti nama pilihan tidak mengubah data lama.
        </p>
      </header>
      <div className="grid gap-px bg-slate-100 sm:grid-cols-2">
        {kategori.map((k) => {
          const list = raw.filter((o) => o.kategori === k).sort((a, b) => a.urutan - b.urutan);
          return (
            <div key={k} className="bg-white p-4">
              <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">{KATEGORI_LABEL[k]}</h3>
              <ul className="space-y-1">
                {list.map((o, idx) => (
                  <OptionRow
                    key={o.id}
                    option={o}
                    locked={(SYSTEM_VALUES[k] ?? []).includes(o.nilai)}
                    canEdit={isAdmin}
                    onMove={(dir) => {
                      const other = list[idx + dir];
                      if (!other) return;
                      run(async () => {
                        await upsertOption({ ...o, urutan: other.urutan });
                        await upsertOption({ ...other, urutan: o.urutan === other.urutan ? o.urutan + dir : o.urutan });
                      });
                    }}
                    onSave={(patch) => run(() => upsertOption({ ...o, ...patch }))}
                    onDelete={() => confirm(`Hapus pilihan "${o.nilai}"?`) && run(() => deleteOption(o.id), 'Pilihan dihapus')}
                  />
                ))}
              </ul>
              {isAdmin && <AddOption onAdd={(nilai) => run(() => upsertOption({ kategori: k, nilai, urutan: (list[list.length - 1]?.urutan ?? 0) + 1, aktif: true }), 'Pilihan ditambahkan')} />}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function OptionRow({
  option,
  locked,
  canEdit,
  onMove,
  onSave,
  onDelete,
}: {
  option: MasterOption;
  locked: boolean;
  canEdit: boolean;
  onMove: (dir: -1 | 1) => void;
  onSave: (p: Partial<MasterOption>) => void;
  onDelete: () => void;
}) {
  const [draft, setDraft] = useState(option.nilai);
  useEffect(() => setDraft(option.nilai), [option.nilai]);
  const editable = canEdit && !locked;
  return (
    <li className={`flex items-center gap-1.5 ${option.aktif ? '' : 'opacity-50'}`}>
      {editable ? (
        <input
          aria-label={`Nama pilihan ${option.nilai}`}
          className="h-8 min-w-0 flex-1 rounded-md border border-slate-200 px-2 text-xs font-semibold uppercase focus:border-sky-400 focus:outline-none"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => norm(draft) && norm(draft) !== option.nilai && onSave({ nilai: norm(draft) })}
        />
      ) : (
        <span className="flex flex-1 items-center gap-1.5 py-1">
          <Badge value={option.nilai} />
          {locked && <span title="Dipakai aturan otomatis">🔒</span>}
        </span>
      )}
      {canEdit && (
        <>
          <button className="rounded p-1 text-xs text-slate-400 hover:bg-slate-100" aria-label="Naikkan" onClick={() => onMove(-1)}>
            ↑
          </button>
          <button className="rounded p-1 text-xs text-slate-400 hover:bg-slate-100" aria-label="Turunkan" onClick={() => onMove(1)}>
            ↓
          </button>
          {!locked && (
            <>
              <button className="rounded px-1.5 py-1 text-[11px] font-semibold text-slate-500 hover:bg-slate-100" onClick={() => onSave({ aktif: !option.aktif })}>
                {option.aktif ? 'Nonaktifkan' : 'Aktifkan'}
              </button>
              <button className="inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-600" aria-label={`Hapus ${option.nilai}`} onClick={onDelete}>
                <IconX className="h-4 w-4" />
              </button>
            </>
          )}
        </>
      )}
    </li>
  );
}

function AddOption({ onAdd }: { onAdd: (v: string) => void }) {
  const [v, setV] = useState('');
  return (
    <form
      className="mt-2 flex gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (norm(v)) onAdd(norm(v));
        setV('');
      }}
    >
      <input className="h-8 min-w-0 flex-1 rounded-md border border-dashed border-slate-300 px-2 text-xs uppercase focus:border-sky-400 focus:outline-none" placeholder="Pilihan baru" value={v} onChange={(e) => setV(e.target.value)} />
      <Button size="sm" type="submit" disabled={!norm(v)}>
        Tambah
      </Button>
    </form>
  );
}

// -------------------------------------------------------------- members

function MembersSection() {
  const { isAdmin, member: me } = useAuth();
  const toast = useToast();
  const [members, setMembers] = useState<TeamMember[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [nama, setNama] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>('member');
  const [adding, setAdding] = useState(false);
  const [pwFor, setPwFor] = useState<TeamMember | null>(null);
  const [accessFor, setAccessFor] = useState<TeamMember | null>(null);

  const load = useCallback(() => fetchMembers().then(setMembers, (e) => setError(errMsg(e))), []);
  useEffect(() => {
    load();
  }, [load]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      await load();
      toast(ok);
      return true;
    } catch (e) {
      toast(errMsg(e).includes('duplicate') ? 'Email sudah terdaftar' : errMsg(e), 'error');
      return false;
    }
  };

  const addMember = async () => {
    const em = email.trim().toLowerCase();
    if (!em) return;
    if (password && password.length < MIN_PASSWORD) {
      toast(`Kata sandi minimal ${MIN_PASSWORD} karakter`, 'error');
      return;
    }
    setAdding(true);
    const ok = password
      ? await run(
          () => createMemberAccount({ email: em, password, nama: nama.trim() || null, role }),
          `Akun ${em} dibuat. Sampaikan email & kata sandinya ke anggota.`,
        )
      : await run(() => upsertMember({ email: em, nama: nama.trim() || null, role, aktif: true }), 'Anggota ditambahkan (masuk lewat Link email)');
    setAdding(false);
    if (ok) {
      setEmail('');
      setNama('');
      setPassword('');
      setRole('member');
    }
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white">
      <header className="border-b border-slate-100 px-4 py-3">
        <h2 className="font-bold text-slate-900">Anggota tim</h2>
        <p className="text-xs text-slate-600">
          Hanya email terdaftar & aktif yang bisa melihat data. Admin bisa langsung membuatkan akun dengan kata sandi, atau mengosongkan kata sandi agar
          anggota masuk lewat “Link email”.
        </p>
      </header>

      {error ? (
        <div className="p-4">
          <ErrorBox message={error} onRetry={load} />
        </div>
      ) : !members ? (
        <Spinner />
      ) : (
        <ul className="divide-y divide-slate-100">
          {members.map((m) => {
            const self = m.id === me.id;
            return (
              <li key={m.id} className={`flex flex-wrap items-center gap-2 px-4 py-2.5 ${m.aktif ? '' : 'opacity-50'}`}>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold text-slate-800">
                    {m.nama || m.email} {self && <span className="text-xs font-normal text-slate-500">(Anda)</span>}
                  </div>
                  <div className="truncate text-xs text-slate-500">{m.email}</div>
                  <div className="mt-0.5 text-xs text-slate-600">{accessSummary(m)}</div>
                </div>
                {isAdmin && m.role !== 'admin' && (
                  <Button size="sm" variant="ghost" onClick={() => setAccessFor(m)} title="Atur brand dan izin anggota">
                    Hak akses
                  </Button>
                )}
                {isAdmin && (
                  <Button size="sm" variant="ghost" onClick={() => setPwFor(m)} title="Buat atau ganti kata sandi login">
                    <IconKey className="h-3.5 w-3.5" />
                    Atur kata sandi
                  </Button>
                )}
                {isAdmin && !self ? (
                  <>
                    <select
                      aria-label={`Peran ${m.email}`}
                      className="h-9 rounded-md border border-slate-300 px-2 text-xs"
                      value={m.role}
                      onChange={(e) => run(() => upsertMember({ ...m, role: e.target.value as TeamMember['role'] }), 'Peran diperbarui')}
                    >
                      <option value="member">Anggota</option>
                      <option value="admin">Admin</option>
                    </select>
                    <Button size="sm" variant="ghost" onClick={() => run(() => upsertMember({ ...m, aktif: !m.aktif }), m.aktif ? 'Dinonaktifkan' : 'Diaktifkan')}>
                      {m.aktif ? 'Nonaktifkan' : 'Aktifkan'}
                    </Button>
                    <button
                      className="inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-600"
                      aria-label={`Hapus ${m.email}`}
                      onClick={() => confirm(`Hapus ${m.email} dari tim?`) && run(() => deleteMember(m.id), 'Anggota dihapus')}
                    >
                      <IconX className="h-4 w-4" />
                    </button>
                  </>
                ) : (
                  <Badge value={m.role === 'admin' ? 'ADMIN' : 'ANGGOTA'} tone={m.role === 'admin' ? 'violet' : 'gray'} />
                )}
              </li>
            );
          })}
        </ul>
      )}

      {isAdmin && (
        <form
          className="space-y-3 border-t border-slate-100 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            addMember();
          }}
        >
          <h3 className="text-sm font-bold text-slate-900">Tambah anggota</h3>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Email">
              <input type="email" required autoComplete="off" className={inputCls} placeholder="email@perusahaan.com" value={email} onChange={(e) => setEmail(e.target.value)} />
            </Field>
            <Field label="Nama">
              <input autoComplete="off" className={inputCls} placeholder="Nama" value={nama} onChange={(e) => setNama(e.target.value)} />
            </Field>
            <Field label="Kata sandi" hint={`Minimal ${MIN_PASSWORD} karakter. Kosongkan bila anggota masuk lewat Link email.`}>
              <PasswordInput value={password} onChange={setPassword} />
            </Field>
            <Field label="Peran">
              <select className={inputCls} value={role} onChange={(e) => setRole(e.target.value as 'member' | 'admin')}>
                <option value="member">Anggota</option>
                <option value="admin">Admin</option>
              </select>
            </Field>
          </div>
          <Button type="submit" variant="primary" disabled={adding || !email.trim()}>
            {adding ? 'Menyimpan…' : password ? 'Buat akun' : 'Tambah anggota'}
          </Button>
        </form>
      )}

      <AccessModal
        member={accessFor}
        onClose={() => setAccessFor(null)}
        onSave={async (patch) => {
          if (accessFor && (await run(() => upsertMember({ ...accessFor, ...patch }), `Hak akses ${accessFor.nama || accessFor.email} diperbarui`))) setAccessFor(null);
        }}
      />
      <SetPasswordModal member={pwFor} onClose={() => setPwFor(null)} onDone={load} />
    </section>
  );
}

const MIN_PASSWORD = 8;

/** Kolom kata sandi dengan tombol tampil/sembunyi (admin perlu melihatnya untuk disampaikan). */
function PasswordInput({ value, onChange, autoFocus }: { value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <input
        type={show ? 'text' : 'password'}
        autoComplete="new-password"
        autoFocus={autoFocus}
        className={`${inputCls} pr-24`}
        placeholder="••••••••"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <button
        type="button"
        onClick={() => setShow((s) => !s)}
        className="absolute right-1 top-1/2 h-8 -translate-y-1/2 rounded-md px-2 text-xs font-semibold text-slate-600 hover:bg-slate-100"
        aria-label={show ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'}
      >
        {show ? 'Sembunyikan' : 'Tampilkan'}
      </button>
    </div>
  );
}

function SetPasswordModal({ member, onClose, onDone }: { member: TeamMember | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (member) setPw('');
  }, [member]);

  const save = async () => {
    if (!member || pw.length < MIN_PASSWORD) return;
    setBusy(true);
    try {
      const r = await setMemberPassword(member.email, pw);
      toast(r.created ? `Akun ${member.email} dibuat dengan kata sandi baru` : `Kata sandi ${member.email} diganti`);
      onDone();
      onClose();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={member !== null}
      title="Atur kata sandi"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Batal</Button>
          <Button variant="primary" disabled={busy || pw.length < MIN_PASSWORD} onClick={save}>
            {busy ? 'Menyimpan…' : 'Simpan kata sandi'}
          </Button>
        </>
      }
    >
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <p className="text-sm text-slate-600">
          Kata sandi baru untuk <b className="text-slate-900">{member?.nama || member?.email}</b> ({member?.email}). Bila anggota ini belum punya akun, akunnya
          dibuat sekalian.
        </p>
        <Field label="Kata sandi baru" hint={`Minimal ${MIN_PASSWORD} karakter. Sampaikan ke anggota secara pribadi.`}>
          <PasswordInput value={pw} onChange={setPw} autoFocus />
        </Field>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------ hak akses

const IZIN_LABEL: { key: 'boleh_impor' | 'boleh_hapus' | 'boleh_pulihkan' | 'boleh_rollback'; label: string; hint: string }[] = [
  { key: 'boleh_impor', label: 'Impor & tambah massal', hint: 'Impor CSV/tempel/Excel dan tambah banyak item sekaligus.' },
  { key: 'boleh_hapus', label: 'Hapus data', hint: 'Hapus item (masuk Arsip, bisa dipulihkan).' },
  { key: 'boleh_pulihkan', label: 'Pulihkan dari Arsip', hint: 'Mengembalikan data yang sudah dihapus.' },
  { key: 'boleh_rollback', label: 'Rollback transaksi', hint: 'Membatalkan satu transaksi massal (impor, ubah massal, hapus) sekaligus.' },
];

function accessSummary(m: TeamMember): string {
  if (m.role === 'admin') return 'Admin: semua brand & semua izin';
  const izin = IZIN_LABEL.filter((x) => memberCan(m, x.key.replace('boleh_', '') as 'impor')).map((x) => x.label.toLowerCase());
  return `Brand ${memberBrands(m).join(' & ')} · ${izin.length ? izin.join(', ') : 'tanpa izin tambahan'}`;
}

/** Atur brand yang boleh dikelola dan izin tambahan seorang anggota (rencana §19). */
function AccessModal({ member, onClose, onSave }: { member: TeamMember | null; onClose: () => void; onSave: (p: Partial<TeamMember>) => Promise<void> }) {
  const [brands, setBrands] = useState<Brand[]>([]);
  const [flags, setFlags] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!member) return;
    setBrands(memberBrands(member));
    setFlags(Object.fromEntries(IZIN_LABEL.map((x) => [x.key, memberCan(member, x.key.replace('boleh_', '') as 'impor')])));
  }, [member]);

  if (!member) return null;
  const toggleBrand = (b: Brand) => setBrands((cur) => (cur.includes(b) ? cur.filter((x) => x !== b) : BRANDS.filter((x) => x === b || cur.includes(x))));

  return (
    <Modal
      open
      title={`Hak akses — ${member.nama || member.email}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Batal</Button>
          <Button
            variant="primary"
            disabled={busy || brands.length === 0}
            onClick={async () => {
              setBusy(true);
              try {
                await onSave({ brands, ...flags });
              } finally {
                setBusy(false);
              }
            }}
          >
            Simpan
          </Button>
        </>
      }
    >
      <fieldset className="mb-4">
        <legend className="mb-1.5 text-sm font-semibold text-slate-800">Brand yang boleh dilihat & dikelola</legend>
        <div className="flex gap-2">
          {BRANDS.map((b) => (
            <label key={b} className={`flex h-10 flex-1 cursor-pointer items-center justify-center gap-2 rounded-lg text-sm font-bold ring-1 ${brands.includes(b) ? 'bg-slate-900 text-white ring-slate-900' : 'bg-white text-slate-700 ring-slate-300'}`}>
              <input type="checkbox" className="sr-only" checked={brands.includes(b)} onChange={() => toggleBrand(b)} />
              {b}
            </label>
          ))}
        </div>
        {brands.length === 0 && <p className="mt-1 text-xs text-rose-700">Pilih minimal satu brand.</p>}
        <p className="mt-1 text-xs text-slate-500">Project, item, master produk, riwayat, dan arsip brand lain tidak akan terlihat oleh anggota ini.</p>
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="mb-1.5 text-sm font-semibold text-slate-800">Izin tambahan</legend>
        {IZIN_LABEL.map((x) => (
          <label key={x.key} className="flex cursor-pointer items-start gap-2.5 text-sm">
            <input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-slate-400" checked={Boolean(flags[x.key])} onChange={(e) => setFlags((f) => ({ ...f, [x.key]: e.target.checked }))} />
            <span>
              <span className="font-medium text-slate-900">{x.label}</span>
              <span className="block text-xs text-slate-500">{x.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
    </Modal>
  );
}
