import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PROVIDERS, providerById } from './providers.mjs';
import { getStore, saveStore, WORKSPACE_DIR } from './store.mjs';
import {
  getProviderView,
  refreshModels,
  resolveBase,
  handleChat,
  transcribe,
  routeState,
  buildCandidates,
  modelStatsView,
  getModelOrder,
  getModelWaitSec,
} from './router.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const envPort = Number(process.env.PORT);
const PORT = Number.isFinite(envPort) && envPort > 0 ? envPort : 8787;

app.use(express.json({ limit: '40mb' }));

app.get('/api/health', (req, res) => {
  res.json({ ok: true, app: 'parvaz' });
});

app.get('/api/providers', (req, res) => {
  const store = getStore();
  res.json({
    providers: PROVIDERS.map((p) => getProviderView(p, store)),
    state: routeState(),
  });
});

app.get('/api/router/state', (req, res) => {
  const store = getStore();
  const candidates = buildCandidates(store, null);
  const orderPref = getModelOrder(store);
  res.json({
    ...routeState(),
    orderMode: orderPref.mode,
    order: orderPref.order,
    modelWaitSec: getModelWaitSec(store),
    candidateCount: candidates.length,
    topCandidates: candidates.slice(0, 8).map((c) => ({
      providerId: c.providerId,
      provider: c.provider.fa || c.provider.name,
      model: c.model,
      score: Math.round(c.rank ?? c.score),
      free: c.free,
      demoted: !!c.demoted,
      manual: !!c.manual,
    })),
  });
});

app.post('/api/model-order', (req, res) => {
  const store = getStore();
  const body = req.body || {};
  const current = getModelOrder(store);
  const mode = body.mode === 'manual' ? 'manual' : body.mode === 'auto' ? 'auto' : current.mode;
  let order = current.order;
  if (Array.isArray(body.order)) {
    const seen = new Set();
    order = [];
    for (const raw of body.order) {
      const key = String(raw || '').trim();
      if (!/^[a-z0-9-]+::.+$/i.test(key) || key.length > 200 || seen.has(key)) continue;
      seen.add(key);
      order.push(key);
      if (order.length >= 200) break;
    }
  }
  store.modelOrder = { mode, order };
  saveStore(store);
  res.json({ ok: true, orderMode: mode, order });
});

app.get('/api/models/stats', (req, res) => {
  const stats = modelStatsView();
  res.json({
    total: stats.length,
    demoted: stats.filter((s) => s.demoted).length,
    models: stats.slice(0, 80),
  });
});

app.post('/api/settings/model-wait', (req, res) => {
  const store = getStore();
  const sec = Math.round(Number(req.body?.sec));
  if (!Number.isFinite(sec) || sec < 2 || sec > 120) {
    return res.status(400).json({ ok: false, error: 'مقدار صبر باید بین ۲ تا ۱۲۰ ثانیه باشد.' });
  }
  store.modelWaitSec = sec;
  saveStore(store);
  res.json({ ok: true, modelWaitSec: sec });
});

const KEY_RE = /^[\x21-\x7E]+$/;
const ACCOUNT_RE = /^[A-Za-z0-9_-]+$/;
const BAD_KEY_MSG =
  'کلید API نامعتبر است. کلید باید فقط حروف و اعداد انگلیسی باشد و فاصله یا حرف فارسی نداشته باشد. کلید را دوباره کپی و وارد کنید.';

app.post('/api/providers/:id/key', (req, res) => {
  const p = providerById.get(req.params.id);
  if (!p) return res.status(404).json({ ok: false, error: 'ارائه‌دهنده پیدا نشد.' });
  const store = getStore();
  const { key, baseUrl, accountId } = req.body || {};
  if (typeof key === 'string' && key.trim() && !KEY_RE.test(key.trim())) {
    return res.status(400).json({ ok: false, error: BAD_KEY_MSG });
  }
  if (typeof accountId === 'string' && accountId.trim() && !ACCOUNT_RE.test(accountId.trim())) {
    return res.status(400).json({
      ok: false,
      error: 'شناسه حساب نامعتبر است. فقط حروف و اعداد انگلیسی بدون فاصله مجاز است.',
    });
  }
  if (typeof key === 'string') {
    if (key.trim()) store.keys[p.id] = key.trim();
    else delete store.keys[p.id];
  }
  if (typeof accountId === 'string') {
    if (accountId.trim()) store.accountIds[p.id] = accountId.trim();
    else delete store.accountIds[p.id];
  }
  if (typeof baseUrl === 'string') {
    const b = baseUrl.trim().replace(/\/+$/, '');
    if (b && b !== p.baseUrl) store.baseUrls[p.id] = b;
    else delete store.baseUrls[p.id];
  }
  saveStore(store);
  res.json({ ok: true, provider: getProviderView(p, store) });
});

app.delete('/api/providers/:id/key', (req, res) => {
  const p = providerById.get(req.params.id);
  if (!p) return res.status(404).json({ ok: false, error: 'ارائه‌دهنده پیدا نشد.' });
  const store = getStore();
  delete store.keys[p.id];
  delete store.baseUrls[p.id];
  delete store.accountIds[p.id];
  saveStore(store);
  res.json({ ok: true, provider: getProviderView(p, store) });
});

app.post('/api/providers/:id/test', async (req, res) => {
  const p = providerById.get(req.params.id);
  if (!p) return res.status(404).json({ ok: false, error: 'ارائه‌دهنده پیدا نشد.' });
  const store = getStore();
  const body = req.body || {};
  const key = typeof body.key === 'string' && body.key.trim() ? body.key.trim() : (store.keys[p.id] || '').trim();
  if (!p.noKey && !key) {
    return res.status(400).json({ ok: false, error: 'ابتدا کلید API را وارد کنید.' });
  }
  if (key && !KEY_RE.test(key)) {
    return res.status(400).json({ ok: false, error: BAD_KEY_MSG });
  }
  if (
    typeof body.accountId === 'string' &&
    body.accountId.trim() &&
    !ACCOUNT_RE.test(body.accountId.trim())
  ) {
    return res.status(400).json({
      ok: false,
      error: 'شناسه حساب نامعتبر است. فقط حروف و اعداد انگلیسی بدون فاصله مجاز است.',
    });
  }
  const base = resolveBase(
    p,
    store,
    typeof body.baseUrl === 'string' ? body.baseUrl.trim() : undefined,
    typeof body.accountId === 'string' ? body.accountId.trim() : undefined
  );
  if (base.includes('{account_id}')) {
    return res.status(400).json({
      ok: false,
      error: 'شناسه حساب (Account ID) را وارد کنید.',
      provider: getProviderView(p, store),
    });
  }
  try {
    await refreshModels(p, key, base, true);
    res.json({ ok: true, provider: getProviderView(p, store) });
  } catch (e) {
    res.json({ ok: false, error: String(e?.message || e), provider: getProviderView(p, store) });
  }
});

app.post('/api/chat', async (req, res) => {
  const { messages, model, agent, lang } = req.body || {};
  if (!Array.isArray(messages) || !messages.length) {
    return res.status(400).json({ error: 'پیام‌ها خالی است.' });
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const emit = (obj) => {
    try {
      res.write(`data: ${JSON.stringify(obj)}\n\n`);
    } catch {}
  };
  res.write(': connected\n\n');
  const store = getStore();
  try {
    await handleChat({
      messages: messages.slice(-40).map((m) => ({ role: m.role, content: String(m.content ?? '') })),
      preferred: typeof model === 'string' && model.includes('::') ? model : null,
      agent: agent !== false,
      lang: ['fa', 'en', 'both', 'auto'].includes(lang) ? lang : 'fa',
      store,
      emit,
    });
  } catch (e) {
    emit({ type: 'error', message: String(e?.message || e) });
  }
  emit({ type: 'end' });
  res.end();
});

app.post('/api/transcribe', async (req, res) => {
  const { audioBase64, mime, language } = req.body || {};
  if (!audioBase64) return res.status(400).json({ ok: false, error: 'فایل صوتی ارسال نشده است.' });
  try {
    const store = getStore();
    const result = await transcribe({ audioBase64, mime, language, store });
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(400).json({ ok: false, error: String(e?.message || e) });
  }
});

function listWorkspaceFiles(dir, base, out, depth = 0) {
  if (depth > 3 || out.length >= 200) return;
  let items = [];
  try {
    items = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const it of items) {
    if (out.length >= 200) break;
    if (it.name.startsWith('.')) continue;
    const full = path.join(dir, it.name);
    const rel = base ? `${base}/${it.name}` : it.name;
    if (it.isDirectory()) {
      listWorkspaceFiles(full, rel, out, depth + 1);
    } else if (it.isFile()) {
      try {
        const st = fs.statSync(full);
        const ext = path.extname(it.name).toLowerCase();
        out.push({
          path: rel,
          name: it.name,
          size: st.size,
          mtime: st.mtimeMs,
          kind: /\.(png|jpe?g|gif|webp)$/i.test(ext) ? 'image' : /\.(wav|mp3|ogg|m4a)$/i.test(ext) ? 'audio' : 'file',
          url: `/api/workspace/file?path=${encodeURIComponent(rel)}`,
        });
      } catch {}
    }
  }
}

app.get('/api/workspace/list', (req, res) => {
  const files = [];
  listWorkspaceFiles(path.resolve(WORKSPACE_DIR), '', files);
  files.sort((a, b) => b.mtime - a.mtime);
  res.json({ ok: true, dir: WORKSPACE_DIR, files });
});

app.get('/api/workspace/file', (req, res) => {
  const rel = String(req.query.path || '');
  const root = path.resolve(WORKSPACE_DIR);
  const full = path.resolve(root, rel);
  if (full !== root && !full.startsWith(root + path.sep)) {
    return res.status(400).json({ ok: false, error: 'مسیر خارج از پوشه کاری مجاز نیست.' });
  }
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
    return res.status(404).json({ ok: false, error: 'فایل پیدا نشد.' });
  }
  res.sendFile(full);
});

app.get('/api/status', (req, res) => {
  const store = getStore();
  const configured = PROVIDERS.filter((p) => getProviderView(p, store).configured);
  const candidates = buildCandidates(store, null);
  res.json({
    configuredProviders: configured.length,
    totalProviders: PROVIDERS.length,
    chatCandidates: candidates.length,
    ...routeState(),
  });
});

const dist = path.join(__dirname, '..', 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.sendFile(path.join(dist, 'index.html'));
  });
}

app.listen(PORT, '127.0.0.1', () => {
  console.log(`[parvaz] server ready at http://127.0.0.1:${PORT}`);
});
