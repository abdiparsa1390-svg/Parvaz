import { useMemo, useState } from 'react';
import {
  deleteProviderKey,
  ProviderView,
  RouterState,
  saveModelOrder,
  saveModelWait,
  saveProviderKey,
  testProvider,
} from '../api';

type Props = {
  providers: ProviderView[];
  routerState: RouterState | null;
  onRefresh: () => Promise<void>;
};

const CAP_LABELS: Record<string, string> = {
  chat: 'چت',
  vision: 'بینایی',
  reasoning: 'استدلال',
  stt: 'ویس→متن',
  tts: 'متن→ویس',
  embedding: 'امبدینگ',
  image: 'تصویر',
};

function fmtRemaining(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} ثانیه`;
  const m = Math.round(s / 60);
  return `${m} دقیقه`;
}

function ProviderCard({
  p,
  onRefresh,
  initialOpen,
}: {
  p: ProviderView;
  onRefresh: () => Promise<void>;
  initialOpen?: boolean;
}) {
  const [open, setOpen] = useState(!!initialOpen);
  const [keyDraft, setKeyDraft] = useState('');
  const [accountDraft, setAccountDraft] = useState('');
  const [baseDraft, setBaseDraft] = useState(p.baseUrl);
  const [showKey, setShowKey] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [showModels, setShowModels] = useState(false);
  const [modelQuery, setModelQuery] = useState('');

  // Tidy order: recommended first, then chat models, then stronger models first.
  const sortedModels = useMemo(() => {
    const rank = (m: ProviderView['models'][number]) => (m.recommended ? 0 : m.chat ? 1 : 2);
    return [...p.models].sort((a, b) => rank(a) - rank(b) || b.score - a.score || a.id.localeCompare(b.id));
  }, [p.models]);

  const filteredModels = useMemo(() => {
    const q = modelQuery.trim().toLowerCase();
    if (!q) return sortedModels;
    return sortedModels.filter((m) => m.id.toLowerCase().includes(q));
  }, [sortedModels, modelQuery]);

  const previewModels = useMemo(() => sortedModels.slice(0, 6), [sortedModels]);
  const manyModels = p.models.length > 6;

  const draftBody = () => {
    const body: { key?: string; baseUrl?: string; accountId?: string } = {};
    if (keyDraft.trim()) body.key = keyDraft.trim();
    if (accountDraft.trim()) body.accountId = accountDraft.trim();
    const b = baseDraft.trim();
    if (b && b !== p.baseUrl && b !== p.defaultBaseUrl) body.baseUrl = b;
    return body;
  };

  const save = async () => {
    const body = draftBody();
    if (!Object.keys(body).length) {
      setMsg({ kind: 'err', text: 'کلید، شناسه حساب یا آدرس پایه جدیدی وارد نشده است.' });
      return;
    }
    setBusy('save');
    setMsg(null);
    try {
      await saveProviderKey(p.id, body);
      setKeyDraft('');
      setAccountDraft('');
      setMsg({ kind: 'ok', text: 'ذخیره شد. حالا «تست اتصال» را بزن تا همه مدل‌های این ارائه‌دهنده دریافت شوند.' });
      await onRefresh();
    } catch (e: any) {
      setMsg({ kind: 'err', text: String(e?.message || e) });
    } finally {
      setBusy('');
    }
  };

  const test = async () => {
    setBusy('test');
    setMsg(null);
    try {
      const res = await testProvider(p.id, draftBody());
      if (!res.ok) throw new Error(res.error || 'اتصال ناموفق بود');
      setMsg({
        kind: 'ok',
        text: `اتصال موفق ✓ — ${res.provider.modelCount} مدل دریافت شد (${res.provider.chatModelCount} مدل گفتگو).`,
      });
      setShowModels(true);
      await onRefresh();
    } catch (e: any) {
      setMsg({ kind: 'err', text: String(e?.message || e) });
      await onRefresh();
    } finally {
      setBusy('');
    }
  };

  const remove = async () => {
    setBusy('delete');
    setMsg(null);
    try {
      await deleteProviderKey(p.id);
      setKeyDraft('');
      setAccountDraft('');
      setBaseDraft(p.defaultBaseUrl);
      setMsg({ kind: 'ok', text: 'کلید حذف شد.' });
      await onRefresh();
    } catch (e: any) {
      setMsg({ kind: 'err', text: String(e?.message || e) });
    } finally {
      setBusy('');
    }
  };

  const healthErr = p.health && !p.health.ok ? p.health.error : null;

  return (
    <div className={`pcard ${p.configured ? 'configured' : ''}`}>
      <div className="pcard-head" onClick={() => setOpen((o) => !o)}>
        <div className="pc-logo">{p.fa.slice(0, 1)}</div>
        <div className="pc-titles">
          <div className="pc-name">
            {p.fa}
            <span className="pc-en">{p.name}</span>
            {p.iranian && <span className="badge ir">ایرانی</span>}
            <span className={`badge ${p.category}`}>{p.category === 'free' ? 'رایگان' : 'پولی'}</span>
            {p.modelsLive && <span className="badge live">مدل‌ها زنده</span>}
          </div>
          <div className="pc-sub">{p.limits}</div>
        </div>
        <div className="pc-right">
          {p.recommended && (
            <span className="rec-chip" title={p.recommendReason}>
              ★ {p.recommended}
            </span>
          )}
          <span className="pc-meta">
            <span className={`dot ${p.configured ? 'on' : ''}`} />
            {p.configured ? `${p.chatModelCount || p.modelCount} مدل گفتگو` : 'پیکربندی نشده'}
          </span>
        </div>
        <span className={`chev ${open ? 'open' : ''}`}>▾</span>
      </div>

      {open && (
        <div className="pcard-body">
          {p.recommended && (
            <div className="rec-box">
              <span className="star">★</span>
              <div>
                <b>پیشنهاد ما برای {p.fa}:</b> <span className="mono">{p.recommended}</span>
                <div className="rec-reason">{p.recommendReason}</div>
              </div>
            </div>
          )}

          {((p.hasKey && !p.noKey) || (p.needsAccountId && p.hasAccountId)) && (
            <div className="saved-line">
              {p.hasKey && !p.noKey && (
                <span>
                  کلید ذخیره‌شده: <span className="mono" dir="ltr">{p.keyMasked}</span>
                </span>
              )}
              {p.needsAccountId && p.hasAccountId && (
                <span>
                  شناسه حساب: <span className="mono" dir="ltr">{p.accountIdMasked}</span>
                </span>
              )}
            </div>
          )}

          {p.needsAccountId && (
            <div className="adv-box">
              <label>شناسه حساب (Account ID)</label>
              <div className="key-row">
                <input
                  className="input"
                  dir="ltr"
                  value={accountDraft}
                  onChange={(e) => setAccountDraft(e.target.value)}
                  placeholder={p.hasAccountId ? 'برای تغییر، شناسه حساب جدید را وارد کنید…' : 'Account ID را اینجا بگذارید…'}
                  autoComplete="off"
                  spellCheck={false}
                />
                <a className="btn link" href="https://dash.cloudflare.com/" target="_blank" rel="noreferrer">
                  دریافت از داشبورد ↗
                </a>
              </div>
              <div className="adv-note">
                Account ID را از بخش Workers AI ← Use REST API در داشبورد کلادفلر کپی کنید. API key و Account ID جدا ذخیره می‌شوند.
              </div>
            </div>
          )}

          <div className="key-row">
            <input
              className="input"
              type={showKey ? 'text' : 'password'}
              value={keyDraft}
              onChange={(e) => setKeyDraft(e.target.value)}
              placeholder={
                p.hasKey
                  ? 'برای تغییر، کلید جدید را وارد کنید…'
                  : p.noKey
                  ? 'این ارائه‌دهنده به کلید نیاز ندارد (لوکال)'
                  : 'کلید API را اینجا بگذارید…'
              }
              disabled={p.noKey}
              autoComplete="off"
              spellCheck={false}
            />
            {!p.noKey && (
              <button className="btn" type="button" onClick={() => setShowKey((s) => !s)}>
                {showKey ? 'پنهان' : 'نمایش'}
              </button>
            )}
            <button className="btn primary" onClick={save} disabled={!!busy} type="button">
              {busy === 'save' ? 'در حال ذخیره…' : 'ذخیره'}
            </button>
            <button className="btn" onClick={test} disabled={!!busy} type="button">
              {busy === 'test' ? 'در حال تست…' : 'تست اتصال'}
            </button>
            <a className="btn link" href={p.keyUrl} target="_blank" rel="noreferrer">
              دریافت کلید ↗
            </a>
            <a className="btn link subtle" href={p.docsUrl} target="_blank" rel="noreferrer">
              مستندات ↗
            </a>
            {p.hasKey && !p.noKey && (
              <button className="btn danger" onClick={remove} disabled={!!busy} type="button">
                {busy === 'delete' ? '…' : 'حذف کلید'}
              </button>
            )}
          </div>

          <div className="adv-toggle">
            <button className="link-btn" onClick={() => setAdvanced((a) => !a)} type="button">
              {advanced ? 'بستن تنظیمات پیشرفته' : 'تنظیمات پیشرفته (آدرس پایه و جایگزین‌ها)'}
            </button>
          </div>
          {advanced && (
            <div className="adv-box">
              <label>آدرس پایه (Base URL)</label>
              <div className="key-row">
                <input
                  className="input"
                  dir="ltr"
                  value={baseDraft}
                  onChange={(e) => setBaseDraft(e.target.value)}
                  spellCheck={false}
                />
                <button
                  className="btn"
                  type="button"
                  onClick={() => setBaseDraft(p.defaultBaseUrl)}
                  title="بازگشت به آدرس پیش‌فرض"
                >
                  پیش‌فرض
                </button>
              </div>
              {p.altBaseUrls.length > 0 && (
                <div className="alt-urls">
                  آدرس‌های جایگزین:{' '}
                  {p.altBaseUrls.map((u) => (
                    <button key={u} className="url-chip" type="button" onClick={() => setBaseDraft(u)}>
                      {u}
                    </button>
                  ))}
                </div>
              )}
              {p.defaultBaseUrl.includes('{account_id}') && (
                <div className="adv-note">
                  لازم نیست <span className="mono">{'{account_id}'}</span> را دستی در آدرس عوض کنید؛ شناسه حساب (Account ID) را در فیلد بالا وارد کنید تا خودکار جایگزین شود.
                </div>
              )}
            </div>
          )}

          {msg && <div className={`pmsg ${msg.kind}`}>{msg.text}</div>}
          {!msg && healthErr && <div className="pmsg err">آخرین خطای تست: {healthErr}</div>}

          {p.cooldowns.length > 0 && (
            <div className="cool-list">
              {p.cooldowns.map((c) => (
                <span className="cool" key={c.model}>
                  ⏳ {c.model === '*' ? 'همه مدل‌ها' : c.model}: {c.label}
                  {c.remainingMs ? ` (${fmtRemaining(c.remainingMs)})` : ''}
                </span>
              ))}
            </div>
          )}

          <div>
            <div className="models-head">
              <div>
                <b>همه مدل‌های {p.fa}</b>{' '}
                <span className="count-badge">{p.modelCount} مدل</span>{' '}
                <span className="models-src">
                  {p.modelsLive
                    ? 'دریافت زنده از /models ارائه‌دهنده'
                    : 'فهرست پیش‌فرض — برای دریافت همه مدل‌ها کلید را ذخیره و تست اتصال را بزنید'}
                </span>
              </div>
              {manyModels && (
                <button className="btn" type="button" onClick={() => setShowModels((s) => !s)}>
                  {showModels ? 'بستن فهرست' : `نمایش همه ${p.modelCount} مدل`}
                </button>
              )}
            </div>

            {showModels && (
              <>
                {p.models.length > 8 && (
                  <input
                    className="input models-search"
                    value={modelQuery}
                    onChange={(e) => setModelQuery(e.target.value)}
                    placeholder="جستجوی مدل…"
                  />
                )}
                <div className="models-list">
                  {filteredModels.length === 0 && <div className="empty-row">مدلی با این نام پیدا نشد.</div>}
                  {filteredModels.map((m) => {
                    const cool = p.cooldowns.find((c) => c.model === m.id || c.model === '*');
                    return (
                      <div className={`model-row ${m.recommended ? 'rec-row' : ''}`} key={m.id}>
                        <span className={`tier t-${m.tier}`}>{m.tier}</span>
                        <span className="m-id">
                          {m.id}
                          {m.recommended && <span className="star"> ★ پیشنهادی</span>}
                        </span>
                        <span className="m-caps">
                          {m.caps
                            .filter((c) => c !== 'chat')
                            .map((c) => (
                              <span className="cap" key={c}>
                                {CAP_LABELS[c] || c}
                              </span>
                            ))}
                          {!m.chat && <span className="cap off">غیرگفتگو</span>}
                        </span>
                        {cool && <span className="cool">⏳ {cool.label}</span>}
                        <span className="m-score" title="امتیاز قدرت مدل">
                          {m.score}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
            {!showModels && (
              <div className="models-list compact">
                {previewModels.map((m) => {
                  const cool = p.cooldowns.find((c) => c.model === m.id || c.model === '*');
                  return (
                    <div className={`model-row ${m.recommended ? 'rec-row' : ''}`} key={m.id}>
                      <span className={`tier t-${m.tier}`}>{m.tier}</span>
                      <span className="m-id">
                        {m.id}
                        {m.recommended && <span className="star"> ★ پیشنهادی</span>}
                      </span>
                      <span className="m-caps">
                        {m.caps
                          .filter((c) => c !== 'chat')
                          .map((c) => (
                            <span className="cap" key={c}>
                              {CAP_LABELS[c] || c}
                            </span>
                          ))}
                      </span>
                      {cool && <span className="cool">⏳ {cool.label}</span>}
                      <span className="m-score">{m.score}</span>
                    </div>
                  );
                })}
                {manyModels && (
                  <button type="button" className="models-more" onClick={() => setShowModels(true)}>
                    + {p.models.length - previewModels.length} مدل دیگر — نمایش همه
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

type OrderItem = { key: string; providerId: string; provider: string; model: string; score: number };

function OrderPanel({
  providers,
  routerState,
  onRefresh,
}: {
  providers: ProviderView[];
  routerState: RouterState | null;
  onRefresh: () => Promise<void>;
}) {
  const savedMode = routerState?.orderMode === 'manual' ? 'manual' : 'auto';
  const [mode, setMode] = useState<'auto' | 'manual'>(savedMode);
  const [draft, setDraft] = useState<string[]>(() => routerState?.order || []);
  const [addQuery, setAddQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [synced, setSynced] = useState('');

  const savedOrder = routerState?.order || [];
  const savedSig = `${savedMode}|${savedOrder.join(',')}`;
  // Keep the editor in sync when the saved preference changes on the server.
  if (synced !== savedSig) {
    setSynced(savedSig);
    setMode(savedMode);
    setDraft(savedOrder);
  }

  const available = useMemo(() => {
    const out: OrderItem[] = [];
    for (const p of providers) {
      if (!p.configured || p.noKey) {
        continue;
      }
      for (const m of p.models) {
        if (!m.chat) continue;
        out.push({ key: `${p.id}::${m.id}`, providerId: p.id, provider: p.fa || p.name, model: m.id, score: m.score });
      }
    }
    out.sort((a, b) => b.score - a.score || a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model));
    return out;
  }, [providers]);

  const byKey = useMemo(() => new Map(available.map((a) => [a.key, a])), [available]);
  const activeOrder = draft.filter((k) => byKey.has(k));
  const remaining = available.filter((a) => !activeOrder.includes(a.key));
  const q = addQuery.trim().toLowerCase();
  const filteredRemaining = (q
    ? remaining.filter((a) => `${a.provider} ${a.providerId} ${a.model}`.toLowerCase().includes(q))
    : remaining
  ).slice(0, 40);

  const changeMode = async (next: 'auto' | 'manual') => {
    setMsg(null);
    setMode(next);
    if (next === 'auto') {
      setBusy(true);
      try {
        await saveModelOrder({ mode: 'auto', order: activeOrder });
        setMsg({ kind: 'ok', text: 'حالت پیشنهادی فعال شد؛ قوی‌ترین مدل‌ها خودکار اول استفاده می‌شوند.' });
        await onRefresh();
      } catch (e: any) {
        setMsg({ kind: 'err', text: String(e?.message || e) });
      } finally {
        setBusy(false);
      }
    } else {
      setDraft(savedOrder);
    }
  };

  const move = (key: string, dir: -1 | 1) => {
    const list = [...activeOrder];
    const i = list.indexOf(key);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    setDraft(list);
    setMsg(null);
  };

  const add = (key: string) => {
    setDraft([...activeOrder, key]);
    setMsg(null);
  };

  const remove = (key: string) => {
    setDraft(activeOrder.filter((k) => k !== key));
    setMsg(null);
  };

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await saveModelOrder({ mode: 'manual', order: activeOrder });
      setMsg({
        kind: 'ok',
        text: activeOrder.length
          ? 'ترتیب دستی ذخیره شد؛ مدل‌ها به همین ترتیب امتحان می‌شوند و مدل‌های دیگر بعد از آن‌ها هستند.'
          : 'ذخیره شد. چون مدلی انتخاب نشده، ترتیب پیشنهادی استفاده می‌شود.',
      });
      await onRefresh();
    } catch (e: any) {
      setMsg({ kind: 'err', text: String(e?.message || e) });
    } finally {
      setBusy(false);
    }
  };

  const dirty = mode === 'manual' && activeOrder.join(',') !== savedOrder.join(',');

  return (
    <div className="panel order-panel">
      <div className="panel-title">ترتیب استفاده از مدل‌ها</div>
      <div className="order-modes">
        <button
          type="button"
          className={`order-mode ${mode === 'auto' ? 'active' : ''}`}
          onClick={() => changeMode('auto')}
          disabled={busy}
        >
          <b>حالت پیشنهادی</b>
          <span>خودکار: قوی‌ترین مدل‌های آماده به ترتیب قدرت و سرعت امتحان می‌شوند.</span>
        </button>
        <button
          type="button"
          className={`order-mode ${mode === 'manual' ? 'active' : ''}`}
          onClick={() => changeMode('manual')}
          disabled={busy}
        >
          <b>حالت دستی</b>
          <span>خودت انتخاب کن کدام مدل اول امتحان شود و ترتیب بقیه را تعیین کن.</span>
        </button>
      </div>

      {mode === 'manual' && (
        <div className="order-editor">
          {activeOrder.length === 0 && (
            <div className="order-empty">
              هنوز مدلی انتخاب نشده. از فهرست پایین مدل اضافه کن؛ اگر مدلی انتخاب نکنی ترتیب پیشنهادی استفاده می‌شود.
            </div>
          )}
          {activeOrder.length > 0 && (
            <div className="order-list">
              {activeOrder.map((key, i) => {
                const item = byKey.get(key)!;
                return (
                  <div className="order-row" key={key}>
                    <span className="order-n">{i + 1}</span>
                    <span className="order-name">
                      {item.provider} / <span className="mono">{item.model}</span>
                    </span>
                    <span className="order-score" title="امتیاز قدرت مدل">
                      {item.score}
                    </span>
                    <button type="button" className="order-btn" disabled={i === 0} onClick={() => move(key, -1)} title="بالا">
                      ↑
                    </button>
                    <button
                      type="button"
                      className="order-btn"
                      disabled={i === activeOrder.length - 1}
                      onClick={() => move(key, 1)}
                      title="پایین"
                    >
                      ↓
                    </button>
                    <button type="button" className="order-btn danger" onClick={() => remove(key)} title="حذف از ترتیب">
                      ✕
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          <div className="order-add">
            <div className="order-add-title">افزودن مدل به ترتیب:</div>
            {available.length === 0 ? (
              <div className="order-empty">
                هنوز ارائه‌دهنده‌ای با کلید فعال نداری. اول در همین صفحه کلید یک ارائه‌دهنده را ذخیره و تست کن.
              </div>
            ) : (
              <>
                <input
                  className="input models-search"
                  value={addQuery}
                  onChange={(e) => setAddQuery(e.target.value)}
                  placeholder="جستجوی مدل برای افزودن…"
                />
                <div className="order-pick">
                  {filteredRemaining.length === 0 && <div className="empty-row">مدل دیگری برای افزودن نیست.</div>}
                  {filteredRemaining.map((a) => (
                    <button type="button" className="order-pick-row" key={a.key} onClick={() => add(a.key)}>
                      <span className="order-pick-plus">+</span>
                      <span className="order-name">
                        {a.provider} / <span className="mono">{a.model}</span>
                      </span>
                      <span className="order-score">{a.score}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>

          <div className="order-actions">
            <button type="button" className="btn primary" onClick={save} disabled={busy || !dirty}>
              {busy ? 'در حال ذخیره…' : 'ذخیره ترتیب دستی'}
            </button>
            {dirty && savedMode === 'manual' && (
              <button type="button" className="btn" onClick={() => setDraft(savedOrder)} disabled={busy}>
                لغو تغییرات
              </button>
            )}
          </div>
        </div>
      )}

      {msg && <div className={`pmsg ${msg.kind}`}>{msg.text}</div>}
    </div>
  );
}

const WAIT_PRESETS = [
  { sec: 4, label: 'سریع', hint: '۴ ثانیه' },
  { sec: 7, label: 'متعادل', hint: '۷ ثانیه' },
  { sec: 15, label: 'صبور', hint: '۱۵ ثانیه' },
  { sec: 30, label: 'خیلی صبور', hint: '۳۰ ثانیه' },
];

function WaitPanel({ routerState, onRefresh }: { routerState: RouterState | null; onRefresh: () => Promise<void> }) {
  const saved = routerState?.modelWaitSec ?? 7;
  const [sec, setSec] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [synced, setSynced] = useState(saved);
  if (synced !== saved) {
    setSynced(saved);
    setSec(saved);
  }

  const clamp = (n: number) => Math.min(120, Math.max(2, Math.round(n || 2)));
  const dirty = clamp(sec) !== saved;

  const save = async (value?: number) => {
    const next = clamp(value ?? sec);
    setBusy(true);
    setMsg(null);
    try {
      await saveModelWait(next);
      setSec(next);
      setMsg({ kind: 'ok', text: `ذخیره شد: هر مدل تا ${next} ثانیه صبر می‌کند تا پاسخ را شروع کند.` });
      await onRefresh();
    } catch (e: any) {
      setMsg({ kind: 'err', text: String(e?.message || e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="panel wait-panel">
      <div className="wait-head">
        <div>
          <div className="panel-title">مقدار صبر برای هر مدل</div>
          <div className="wait-desc">
            هر مدل تا این مدت صبر می‌کند تا شروع به جواب دادن کند. اگر در این مدت جوابی نیامد، پرواز خودکار مدل بعدی را
            امتحان می‌کند. عدد کمتر = پاسخ سریع‌تر و سوییچ سریع‌تر؛ عدد بیشتر = فرصت بیشتر به مدل‌های کند.
          </div>
        </div>
        <div className="wait-value">
          <b>{clamp(sec)}</b>
          <span>ثانیه</span>
        </div>
      </div>

      <div className="wait-presets">
        {WAIT_PRESETS.map((w) => (
          <button
            key={w.sec}
            type="button"
            className={`wait-preset ${clamp(sec) === w.sec ? 'active' : ''}`}
            onClick={() => setSec(w.sec)}
            disabled={busy}
          >
            <b>{w.label}</b>
            <span>{w.hint}</span>
          </button>
        ))}
      </div>

      <div className="wait-slider-row">
        <span className="wait-end">۲ ثانیه</span>
        <input
          className="wait-slider"
          type="range"
          min={2}
          max={60}
          step={1}
          value={Math.min(60, clamp(sec))}
          onChange={(e) => {
            setSec(Number(e.target.value));
            setMsg(null);
          }}
          disabled={busy}
          aria-label="مقدار صبر برای هر مدل به ثانیه"
        />
        <span className="wait-end">۶۰ ثانیه</span>
        <input
          className="input wait-number"
          type="number"
          dir="ltr"
          min={2}
          max={120}
          value={sec}
          onChange={(e) => {
            const v = Number(e.target.value);
            setSec(Number.isFinite(v) ? v : 2);
            setMsg(null);
          }}
          onBlur={() => setSec(clamp(sec))}
          disabled={busy}
          aria-label="عدد صبر به ثانیه"
        />
      </div>

      <div className="wait-actions">
        <button type="button" className="btn primary" onClick={() => save()} disabled={busy || !dirty}>
          {busy ? 'در حال ذخیره…' : 'ذخیره مقدار صبر'}
        </button>
        {saved !== 7 && (
          <button type="button" className="btn" onClick={() => save(7)} disabled={busy}>
            برگشت به پیش‌فرض (۷ ثانیه)
          </button>
        )}
      </div>

      {msg && <div className={`pmsg ${msg.kind}`}>{msg.text}</div>}
    </div>
  );
}

export default function ApiCenter({ providers, routerState, onRefresh }: Props) {
  const [tab, setTab] = useState<'free' | 'paid'>('free');
  const [query, setQuery] = useState('');
  const [iranOnly, setIranOnly] = useState(false);

  const freeCount = providers.filter((p) => p.category === 'free').length;
  const paidCount = providers.filter((p) => p.category === 'paid').length;
  const configuredCount = providers.filter((p) => p.configured).length;

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return providers
      .filter((p) => p.category === tab)
      .filter((p) => (iranOnly ? p.iranian : true))
      .filter((p) => {
        if (!q) return true;
        return (
          p.fa.toLowerCase().includes(q) ||
          p.name.toLowerCase().includes(q) ||
          p.id.toLowerCase().includes(q) ||
          (p.recommended || '').toLowerCase().includes(q) ||
          p.models.some((m) => m.id.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => Number(b.configured) - Number(a.configured) || (b.recommended ? 1 : 0) - (a.recommended ? 1 : 0));
  }, [providers, tab, query, iranOnly]);

  const cooldowns = routerState?.cooldowns || [];

  return (
    <div className="api-page">
      <div className="api-inner">
        <div className="api-head">
          <div>
            <h1>مرکز API</h1>
            <p>
              {freeCount} ارائه‌دهنده رایگان و {paidCount} ارائه‌دهنده پولی (شامل سرویس‌های ایرانی). کلید را بگذار؛ پرواز
              همه مدل‌ها را می‌گیرد، بر اساس قدرت مرتب می‌کند و در صورت رسیدن به محدودیت نرخ، بلافاصله مدل بعدی را
              امتحان می‌کند.
            </p>
          </div>
          <div className="api-stats">
            <div className="api-stat">
              <b>{configuredCount}</b>
              <span>ارائه‌دهنده فعال</span>
            </div>
            <div className="api-stat">
              <b>{freeCount}</b>
              <span>ارائه‌دهنده رایگان</span>
            </div>
            <div className="api-stat">
              <b>{providers.reduce((s, p) => s + (p.configured ? p.chatModelCount : 0), 0)}</b>
              <span>مدل آماده</span>
            </div>
            <div className="api-stat">
              <b>{providers.reduce((s, p) => s + p.modelCount, 0)}</b>
              <span>کل مدل‌ها</span>
            </div>
          </div>
        </div>

        <div className="steps">
          <div className="step">
            <span className="step-n">۱</span>
            <div>
              <b>کلید بگیر</b>
              <div>روی «دریافت کلید» هر ارائه‌دهنده بزن و در سایتش ثبت‌نام کن.</div>
            </div>
          </div>
          <div className="step">
            <span className="step-n">۲</span>
            <div>
              <b>کلید را بگذار</b>
              <div>کلید را در کادر همان ارائه‌دهنده وارد کن و «ذخیره» و «تست اتصال» را بزن.</div>
            </div>
          </div>
          <div className="step">
            <span className="step-n">۳</span>
            <div>
              <b>پرواز خودکار</b>
              <div>قوی‌ترین مدل‌ها اول می‌روند؛ با محدودیت نرخ یا دیر جواب دادن، سریع به مدل بعدی سوییچ می‌شود.</div>
            </div>
          </div>
        </div>

        <OrderPanel providers={providers} routerState={routerState} onRefresh={onRefresh} />
        <WaitPanel routerState={routerState} onRefresh={onRefresh} />

        <div className="panel chain-panel">
          <div className="panel-title">
            {routerState?.orderMode === 'manual'
              ? 'زنجیره مسیریابی فعلی (ترتیب دستی)'
              : 'زنجیره مسیریابی فعلی (بر اساس قدرت مدل‌ها)'}
            <span className="chain-wait">هر مدل تا {routerState?.modelWaitSec ?? 7} ثانیه صبر می‌کند</span>
          </div>
          {routerState?.topCandidates?.length ? (
            <div className="chain-list">
              {routerState.topCandidates.map((c, i) => (
                <div
                  key={`${c.providerId}::${c.model}`}
                  className={`chain-row ${c.free ? 'free' : ''} ${c.manual ? 'manual' : ''}`}
                >
                  <span className="chain-n">{i + 1}</span>
                  <span className="chain-provider">{c.provider}</span>
                  <span className="chain-model mono">{c.model}</span>
                  {c.manual ? <span className="chain-tag manual">دستی</span> : null}
                  {c.free ? <span className="chain-tag free">رایگان</span> : null}
                  <span className="chain-score" title="امتیاز قدرت مدل">
                    {c.score}
                  </span>
                </div>
              ))}
              {routerState.candidateCount && routerState.candidateCount > routerState.topCandidates.length ? (
                <div className="chain-more">
                  + {routerState.candidateCount - routerState.topCandidates.length} مدل دیگر در صف پشتیبان
                </div>
              ) : null}
            </div>
          ) : (
            <div className="chain-empty">
              هنوز کلیدی اضافه نشده. یکی از ۱۰۰ ارائه‌دهنده رایگان (مثل Groq، Google AI Studio یا Ollama) را اضافه کن تا زنجیره فعال شود.
            </div>
          )}
          {cooldowns.length > 0 && (
            <div className="cool-panel">
              <span className="cool-panel-title">مدل‌های در محدودیت:</span>
              {cooldowns.map((c) => (
                <span className="cool" key={`${c.providerId}::${c.model}`}>
                  ⏳ {c.providerId} / {c.model === '*' ? 'همه مدل‌ها' : c.model}: {c.label}
                  {c.remainingMs ? ` (${fmtRemaining(c.remainingMs)})` : ''}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="tabs-row">
          <div className="tabs">
            <button className={`tab ${tab === 'free' ? 'active' : ''}`} onClick={() => setTab('free')} type="button">
              رایگان <span className="tab-count">{freeCount}</span>
            </button>
            <button className={`tab ${tab === 'paid' ? 'active' : ''}`} onClick={() => setTab('paid')} type="button">
              پولی (شامل ایرانی) <span className="tab-count">{paidCount}</span>
            </button>
          </div>
          <input
            className="input search"
            placeholder="جستجوی ارائه‌دهنده یا مدل…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        {tab === 'paid' && (
          <div className="filter-row">
            <label className="check-label">
              <input type="checkbox" checked={iranOnly} onChange={(e) => setIranOnly(e.target.checked)} />
              فقط ارائه‌دهنده‌های ایرانی
            </label>
          </div>
        )}

        <div className="pcards">
          {list.map((p) => (
            <ProviderCard key={p.id} p={p} onRefresh={onRefresh} />
          ))}
          {list.length === 0 && (
            <div className="empty-row big">موردی با این فیلتر پیدا نشد.</div>
          )}
        </div>
      </div>
    </div>
  );
}
