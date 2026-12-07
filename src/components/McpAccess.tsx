import { useCallback, useEffect, useState } from 'react';
import { API_URL, createMcpToken, deleteMcpToken, fetchMcpTokens, MCP_URL } from '../lib/data';
import type { McpToken } from '../lib/types';
import { useAuth } from './AuthProvider';
import { Button, ErrorBox, Field, inputCls, Modal, Spinner, errMsg, useToast } from './ui';
import { IconKey, IconX } from './icons';

const SERVER_NAME = 'monitoring-sisipan';

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // cadangan untuk browser tanpa izin clipboard
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

function fmt(iso: string | null): string {
  if (!iso) return 'belum pernah';
  return new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}

/** Kotak kode dengan tombol salin. */
function CopyBlock({ label, text, note }: { label: string; text: string; note?: string }) {
  const toast = useToast();
  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-slate-700">{label}</span>
        <Button
          size="sm"
          onClick={async () => {
            const ok = await copy(text);
            toast(ok ? 'Disalin' : 'Gagal menyalin, salin manual', ok ? 'ok' : 'error');
          }}
        >
          Salin
        </Button>
      </div>
      <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-slate-900 p-3 text-xs leading-relaxed text-slate-100">{text}</pre>
      {note && <p className="mt-1 text-xs text-slate-500">{note}</p>}
    </div>
  );
}

/**
 * Pengaturan akses AI lewat MCP: buat/cabut token dan petunjuk pemasangan.
 * Akses MCP baca-saja; token mengikuti status anggota (nonaktif = token mati).
 */
export function McpAccessSection() {
  const { session, isAdmin } = useAuth();
  const toast = useToast();
  const myEmail = (session.user.email ?? '').toLowerCase();
  const [tokens, setTokens] = useState<McpToken[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [canWrite, setCanWrite] = useState(false);
  const [canDelete, setCanDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<string | null>(null);

  const load = useCallback(() => fetchMcpTokens().then(setTokens, (e) => setError(errMsg(e))), []);
  useEffect(() => {
    load();
  }, [load]);

  const create = async () => {
    setBusy(true);
    try {
      const token = await createMcpToken(myEmail, label.trim() || null, canWrite, canDelete);
      setCreated(token);
      setLabel('');
      setCanWrite(false);
      setCanDelete(false);
      load();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (t: McpToken) => {
    const owner = t.member_email === myEmail ? '' : ` milik ${t.member_email}`;
    if (!confirm(`Cabut API key "${t.label || t.token_prefix}"${owner}? Aplikasi yang memakainya tidak bisa membaca data lagi.`)) return;
    try {
      await deleteMcpToken(t.id);
      toast('API key dicabut');
      load();
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white xl:col-span-2">
      <header className="border-b border-slate-100 px-4 py-3">
        <h2 className="font-bold text-slate-900">Akses AI & API</h2>
        <p className="mt-0.5 text-xs text-slate-600">
          Satu API key bisa dipakai untuk dua hal: menghubungkan <b>asisten AI</b> lewat MCP (Claude, ChatGPT, Cursor, VS Code, dll.) dan membaca data lewat{' '}
          <b>REST API</b> (Excel/Power BI, Google Sheets, skrip, aplikasi lain). Kunci bawaannya <b>baca saja</b>. Centang izin tulis bila AI boleh
          menambah & mengubah data lewat MCP (setiap perubahan tercatat atas nama Anda &quot;(via AI)&quot;). Centang izin hapus bila AI/aplikasi lain boleh
          menghapus item & sampel lewat MCP atau REST API; data yang dihapus disalin ke arsip, dan hapus project hanya bisa oleh kunci milik admin.
          Kunci mengikuti akun Anda; bila akun dinonaktifkan, kuncinya ikut tidak berlaku.
        </p>
      </header>

      <div className="space-y-4 p-4">
        <div className="grid gap-3 lg:grid-cols-2">
          <CopyBlock label="Alamat server MCP (untuk asisten AI)" text={MCP_URL} />
          <CopyBlock label="Alamat REST API" text={API_URL} note="Buka alamat ini di browser untuk melihat daftar endpoint. Spesifikasi OpenAPI: /openapi.json" />
        </div>

        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            create();
          }}
        >
          <div className="min-w-[200px] flex-1">
            <Field label="Nama kunci (opsional)" hint="Mis. 'Claude di laptop' atau 'Power BI' agar mudah dikenali saat mencabut.">
              <input className={inputCls} value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} placeholder="Claude di laptop" />
            </Field>
          </div>
          <div className="mb-6 flex flex-col gap-1">
            <label className="flex cursor-pointer items-center gap-2 rounded-lg px-1 text-sm text-slate-700" title="Hanya berlaku untuk MCP.">
              <input type="checkbox" className="h-4 w-4 cursor-pointer rounded border-slate-400" checked={canWrite} onChange={(e) => setCanWrite(e.target.checked)} />
              Izinkan <b className="font-semibold">menambah & mengubah</b> data (MCP)
            </label>
            <label
              className="flex cursor-pointer items-center gap-2 rounded-lg px-1 text-sm text-rose-800"
              title="MCP selalu minta pratinjau & konfirmasi; REST API langsung menghapus. Data yang dihapus diarsipkan. Hapus project hanya untuk admin."
            >
              <input type="checkbox" className="h-4 w-4 cursor-pointer rounded border-rose-400 accent-rose-600" checked={canDelete} onChange={(e) => setCanDelete(e.target.checked)} />
              Izinkan <b className="font-semibold">menghapus</b> data (MCP & API)
            </label>
          </div>
          <Button type="submit" variant="primary" disabled={busy} className="mb-6">
            <IconKey className="h-4 w-4" />
            {busy ? 'Membuat…' : 'Buat API key'}
          </Button>
        </form>

        {error ? (
          <ErrorBox message={error} onRetry={load} />
        ) : !tokens ? (
          <Spinner />
        ) : tokens.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-500">Belum ada API key.</p>
        ) : (
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
            {tokens.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold text-slate-800">{t.label || 'Tanpa nama'}</div>
                  <div className="text-xs text-slate-500">
                    <code className="rounded bg-slate-100 px-1">{t.token_prefix}…</code>
                    <span
                      className={`ml-2 rounded px-1.5 py-0.5 text-[11px] font-semibold ${t.can_write ? 'bg-amber-100 text-amber-900' : 'bg-slate-100 text-slate-700'}`}
                    >
                      {t.can_write ? 'Baca & tulis' : 'Baca saja'}
                    </span>
                    {t.can_delete && <span className="ml-1 rounded bg-rose-100 px-1.5 py-0.5 text-[11px] font-semibold text-rose-800">+ Hapus</span>}
                    {isAdmin && t.member_email !== myEmail && <span className="ml-2">milik {t.member_email}</span>}
                  </div>
                </div>
                <div className="text-xs text-slate-500">
                  Dibuat {fmt(t.created_at)} · Terakhir dipakai {fmt(t.last_used_at)}
                </div>
                <Button size="sm" variant="ghost" className="!text-rose-700 hover:!bg-rose-50" onClick={() => revoke(t)}>
                  <IconX className="h-3.5 w-3.5" />
                  Cabut
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <NewTokenModal token={created} onClose={() => setCreated(null)} />
    </section>
  );
}

function NewTokenModal({ token, onClose }: { token: string | null; onClose: () => void }) {
  const [tab, setTab] = useState<'url' | 'claude' | 'json' | 'rest'>('url');
  if (!token) return null;
  const urlWithKey = `${MCP_URL}?key=${token}`;
  const claudeCmd = `claude mcp add --transport http ${SERVER_NAME} ${MCP_URL} --header "Authorization: Bearer ${token}"`;
  const curl = `curl -H "Authorization: Bearer ${token}" "${API_URL}/projects"`;
  const sheetUrl = `${API_URL}/items?project=13&key=${token}`;
  const json = JSON.stringify({ mcpServers: { [SERVER_NAME]: { type: 'http', url: MCP_URL, headers: { Authorization: `Bearer ${token}` } } } }, null, 2);

  const tabs: { key: typeof tab; label: string }[] = [
    { key: 'url', label: 'claude.ai / ChatGPT / lainnya' },
    { key: 'claude', label: 'Claude Code' },
    { key: 'json', label: 'Cursor / VS Code / file JSON' },
    { key: 'rest', label: 'REST API' },
  ];

  return (
    <Modal
      open
      title="API key baru"
      onClose={onClose}
      footer={
        <Button variant="primary" onClick={onClose}>
          Sudah saya simpan
        </Button>
      }
    >
      <div className="space-y-4">
        <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">
          <b>Simpan sekarang.</b> Kunci ini hanya ditampilkan sekali dan tidak bisa dilihat lagi. Jangan dibagikan; siapa pun yang memegangnya bisa membaca
          data monitoring atas nama Anda.
        </p>
        <CopyBlock label="API key" text={token} />

        <div>
          <div className="mb-2 flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1 text-xs font-semibold" role="tablist">
            {tabs.map((t) => (
              <button
                key={t.key}
                role="tab"
                aria-selected={tab === t.key}
                onClick={() => setTab(t.key)}
                className={`rounded-md px-2.5 py-1.5 ${tab === t.key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
              >
                {t.label}
              </button>
            ))}
          </div>
          {tab === 'url' && (
            <CopyBlock
              label="URL lengkap (token sudah di dalamnya)"
              text={urlWithKey}
              note="Untuk aplikasi yang hanya meminta URL, mis. claude.ai → Settings → Connectors → Add custom connector, atau connector MCP di ChatGPT. Perlakukan URL ini serahasia kunci."
            />
          )}
          {tab === 'rest' && (
            <div className="space-y-3">
              <CopyBlock label="Contoh (terminal)" text={curl} note="Kunci bisa dikirim lewat header 'Authorization: Bearer', header 'X-API-Key', atau parameter ?key= di URL." />
              <CopyBlock
                label="URL siap pakai (Excel/Power BI → Get Data → From Web, Google Sheets, dll.)"
                text={sheetUrl}
                note={`Ganti 'project=13' sesuai kebutuhan. Daftar endpoint & filter: ${API_URL}`}
              />
            </div>
          )}
          {tab === 'claude' && <CopyBlock label="Jalankan di terminal" text={claudeCmd} note="Setelah itu buka Claude Code dan ketik /mcp untuk memastikan server terhubung." />}
          {tab === 'json' && (
            <CopyBlock
              label="Tambahkan ke konfigurasi MCP"
              text={json}
              note="Cursor: ~/.cursor/mcp.json · VS Code: .vscode/mcp.json (ganti kunci 'mcpServers' menjadi 'servers') · Windsurf, Cline, dll.: menu MCP masing-masing."
            />
          )}
        </div>
      </div>
    </Modal>
  );
}
