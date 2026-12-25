import fs from 'node:fs';
import path from 'node:path';
import { PROVIDERS } from './providers.mjs';
import { TOOLS, AGENT_SYSTEM_PROMPT, executeTool, releaseControl } from './agent.mjs';
import { DATA_DIR } from './store.mjs';

const STATS_FILE = path.join(DATA_DIR, 'model-stats.json');

// ----------------------------- Model reliability memory -----------------------------
// Models that do not answer are remembered and moved to the end of the queue.
let modelStats = null;
function loadStats() {
  if (modelStats) return modelStats;
  try {
    if (fs.existsSync(STATS_FILE)) {
      const data = JSON.parse(fs.readFileSync(STATS_FILE, 'utf8'));
      modelStats = data && typeof data === 'object' ? data : {};
    } else {
      modelStats = {};
    }
  } catch {
    modelStats = {};
  }
  return modelStats;
}
function saveStats() {
  try {
    fs.mkdirSync(path.dirname(STATS_FILE), { recursive: true });
    fs.writeFileSync(STATS_FILE, JSON.stringify(modelStats || {}, null, 2), 'utf8');
  } catch {}
}
const statKey = (providerId, model) => `${providerId}::${model}`;
const DEMOTE_WINDOW_MS = 24 * 60 * 60 * 1000;

export function recordModelSuccess(providerId, model, ms = 0) {
  const stats = loadStats();
  const k = statKey(providerId, model);
  const prev = stats[k] || {};
  const newAvg = ms > 0 ? Math.round((prev.avgMs ? prev.avgMs * (prev.ok || 0) + ms : ms) / ((prev.ok || 0) + 1)) : prev.avgMs || 0;
  stats[k] = {
    ok: (prev.ok || 0) + 1,
    fail: prev.fail || 0,
    streak: 0,
    lastOk: now(),
    lastFail: prev.lastFail || 0,
    lastError: prev.lastError || '',
    avgMs: newAvg,
  };
  saveStats();
}

export function recordModelFailure(providerId, model, fail) {
  const stats = loadStats();
  const k = statKey(providerId, model);
  const prev = stats[k] || {};
  stats[k] = {
    ok: prev.ok || 0,
    fail: (prev.fail || 0) + 1,
    streak: (prev.streak || 0) + 1,
    lastOk: prev.lastOk || 0,
    lastFail: now(),
    lastError: fail?.label || fail?.type || 'خطا',
  };
  saveStats();
}

// A model goes to the end of the queue only when it keeps failing (2 fails in a row),
// or it never answered. One bad call after good answers must not demote a strong model.
export function modelDemotion(providerId, model) {
  const stats = loadStats();
  const s = stats[statKey(providerId, model)];
  if (!s) return { demoted: false, reason: '', streak: 0, fail: 0, ok: 0 };
  const recentFail = s.lastFail && now() - s.lastFail < DEMOTE_WINDOW_MS;
  const demoted = !!(((s.streak || 0) >= 2 && recentFail) || ((s.fail || 0) >= 2 && (s.ok || 0) === 0 && recentFail));
  return {
    demoted,
    reason: demoted ? s.lastError || 'پاسخ نداد' : '',
    streak: s.streak || 0,
    fail: s.fail || 0,
    ok: s.ok || 0,
  };
}

export function modelStatsView() {
  const stats = loadStats();
  const items = Object.entries(stats).map(([key, s]) => {
    const [providerId, ...rest] = key.split('::');
    const model = rest.join('::');
    const d = modelDemotion(providerId, model);
    return { providerId, model, ...s, demoted: d.demoted, reason: d.reason };
  });
  items.sort((a, b) => (b.lastFail || 0) - (a.lastFail || 0));
  return items;
}

// ----------------------------- Cooldown / health state -----------------------------
export const cooldowns = new Map(); // `${providerId}::${model|*}` -> state
const modelsCache = new Map(); // providerId -> { at, models, error }
const providerHealth = new Map(); // providerId -> { ok, error, at }

const now = () => Date.now();

export function resolveBase(provider, store, override, accountIdOverride) {
  let raw = (override || store?.baseUrls?.[provider.id] || provider.baseUrl || '').trim();
  if (raw.includes('{account_id}')) {
    const acc = String(accountIdOverride ?? store?.accountIds?.[provider.id] ?? '').trim();
    if (acc) raw = raw.replace(/\{account_id\}/g, encodeURIComponent(acc));
  }
  return raw.replace(/\/+$/, '');
}

export function needsAccountId(provider) {
  return /\{account_id\}/.test(provider.baseUrl || '');
}

export function isCooling(providerId, model) {
  const key = `${providerId}::${model}`;
  const st = cooldowns.get(key);
  if (!st) return null;
  if (st.until <= now()) {
    cooldowns.delete(key);
    return null;
  }
  return st;
}

export function isProviderCooling(providerId) {
  return !!isCooling(providerId, '*');
}

export function setCooldown(providerId, model, fail) {
  const key = `${providerId}::${model || '*'}`;
  const prev = cooldowns.get(key);
  const ms = Math.max(5000, Number(fail.ms) || 30000);
  cooldowns.set(key, {
    providerId,
    model: model || '*',
    until: now() + ms,
    type: fail.type || 'unknown',
    label: fail.label || 'خطا',
    status: fail.status ?? null,
    count: (prev && prev.until > now() ? prev.count : 0) + 1,
  });
}

export function routeState() {
  const active = [];
  for (const st of cooldowns.values()) {
    if (st.until > now()) active.push({ ...st, remainingMs: st.until - now() });
  }
  active.sort((a, b) => b.until - a.until);
  return { cooldowns: active };
}

// ----------------------------- Model classification & ranking -----------------------------
export function isChatModel(id) {
  if (!id) return false;
  const s = String(id).toLowerCase();
  if (/(embed|rerank|moderation|whisper|transcri|tts|speech|dall-?e|imagen|image|midjourney|flux|stable-?diffusion|video|veo|sora|music|suno|audio-preview|realtime)/i.test(s)) {
    return false;
  }
  return true;
}

const SCORE_RULES = [
  [/gpt.?6[._-]?3.*astra/i, 101],
  [/gpt.?6[._-]?2.*sol/i, 99],
  [/(gpt.?6[._-]?1.*sol|gpt.?6.*astra)/i, 97],
  [/(glm.?5[._-]?[34]|deepseek.*v4[._-]?1.*flash|ergo)/i, 88],
  [/claude.*(fable|opus).?5[._-]?[2-9]/i, 96],
  [/(claude.*opus.?5|gpt.?6[._-]?1.*terra)/i, 94],
  [/(gpt.?6.*terra|claude.*fable)/i, 93],
  [/claude.*sonnet.?5/i, 92],
  [/gemini.?4.*(neon|carbon|argon|pro)/i, 92],
  [/(gpt.?6.*sol|gpt.?5[._-]?6.*sol)/i, 91],
  [/gemini.?4/i, 90],
  [/(gpt.?5[._-]?6.*terra|grok.?4[._-]?7)/i, 89],
  [/(gpt.?6.*luna|gemini.?3[._-]?8.*pro)/i, 88],
  [/(gpt.?5[._-]?5|gpt.?5.?pro|deepseek.*v4(\.\d+)?.?pro|claude.*opus.?4)/i, 87],
  [/grok.?4/i, 86],
  [/(gemini.?3[._-]?8.*flash|claude.*haiku.?5|claude.*sonnet.?4)/i, 84],
  [/(gpt.?5[._-]?6.*luna|deepseek.*v4[._-]?1.*flash|kimi.*k2.?6|glm.?5.?3)/i, 83],
  [/(gpt.?5(?!\d)|o3\b|o4\b|gemini.?3[._-]?\d.*pro|mistral.*large)/i, 81],
  [/(qwen4|qwen.*(4|3[._-]?8).*(max|235b|72b|35b)|command.?a.?plus)/i, 80],
  [/(gemini.*pro|sonar.*pro)/i, 79],
  [/gpt.?oss.?120b/i, 79],
  [/(gemma.?4|minimax.?m2)/i, 74],
  [/gemini.*flash(?!.*lite)/i, 78],
  [/(llama.*(4|3[._-]?3).*70b|llama.?4|qwen.*(max|235b|72b)|command.?a|kimi)/i, 75],
  [/grok/i, 74],
  [/(gpt.?oss.?20b|qwen.*(27b|32b)|gemma.*(27b|31b|4)|glm.?4[._-]?[6-9]|glm.?4[._-]?5|qwen.?3|glm.*air)/i, 72],
  [/(deepseek.*(v4|r2|r3))/i, 80],
  [/(gemma|mistral.?medium|phi.?4|inkling|aya|sonar)/i, 66],
  [/(gpt.?4[._-]?1|gpt.?4o|deepseek.*(chat|r1)|llama.*(3[._-]?[13]).*(8b|70b)|mistral.?small|ministral|qwen.*(7b|8b|14b)|glm.*flash|gemini.*(flash|lite))/i, 64],
  [/gpt.?3[._-]?5/i, 45],
];

export function scoreModel(id) {
  const s = String(id || '');
  if (/^(openrouter|orcarouter|llm7)\/free$/i.test(s) || s.toLowerCase() === 'default') return 60;
  let base = 50;
  for (const [re, val] of SCORE_RULES) {
    if (re.test(s)) {
      base = val;
      break;
    }
  }
  if (/thinking|reasoning|reasoner/i.test(s)) base += 2;
  if (/coder|codex/i.test(s)) base += 1;
  if (/lite\b/i.test(s)) base -= 4;
  if (/nano\b/i.test(s)) base -= 6;
  if (/mini\b/i.test(s)) base -= 4;
  if (/micro\b/i.test(s)) base -= 6;
  if (/tiny\b/i.test(s)) base -= 6;
  if (/small\b/i.test(s)) base -= 3;
  if (/preview\b/i.test(s)) base -= 1;
  return Math.max(20, Math.min(101, Math.round(base)));
}

export function tierOf(score) {
  if (score >= 90) return 'S';
  if (score >= 82) return 'A';
  if (score >= 72) return 'B';
  if (score >= 60) return 'C';
  return 'D';
}

export function capsOf(id) {
  const s = String(id || '');
  const caps = [];
  if (isChatModel(s)) caps.push('chat');
  if (/vision|-vl|gpt-4o|gpt-4\.1|gpt-5|gpt-6|claude-[3-9]|gemini|grok|pixtral|llava|qwen.*vl|llama-4/i.test(s)) caps.push('vision');
  if (/think|reason|r1\b|r2\b|(^|[-_/])o[134]\b|gpt-6|gpt-5|claude|deepseek-v4|gemini.*pro|grok/i.test(s)) caps.push('reasoning');
  if (/whisper|transcribe/i.test(s)) caps.push('stt');
  if (/tts|speech/i.test(s)) caps.push('tts');
  if (/embed/i.test(s)) caps.push('embedding');
  if (/image|dall-?e|imagen|flux|midjourney/i.test(s)) caps.push('image');
  return caps;
}

export function isFreeModel(provider, id) {
  if (provider.freeModelPattern) {
    try {
      return new RegExp(provider.freeModelPattern, 'i').test(id);
    } catch {
      return false;
    }
  }
  return /:free$/i.test(id) || /(^|\/)free$/i.test(id);
}

function describeModel(provider, id, opts = {}) {
  const score = scoreModel(id);
  return {
    id,
    score,
    tier: tierOf(score),
    caps: capsOf(id),
    chat: !provider.noChat && isChatModel(id),
    recommended: id === provider.recommended || id === opts.recommendedId,
    free: provider.category === 'free' && (provider.freeOnlyModels ? isFreeModel(provider, id) : true),
  };
}

// ----------------------------- Live model fetching -----------------------------
function modelListUrl(provider, base) {
  if (provider.api === 'anthropic') return `${base}/v1/models?limit=1000`;
  // Some providers (e.g. Ollama Cloud) list models on a separate endpoint.
  if (provider.modelsUrl) return provider.modelsUrl;
  // Workers AI has no GET /ai/v1/models; model discovery uses the account search endpoint.
  if (provider.id === 'cloudflare') {
    return `${base.replace(/\/ai\/v1$/, '')}/ai/models/search?per_page=1000`;
  }
  return `${base}/models`;
}

function authHeadersFor(provider, key) {
  if (key) key = checkHeaderKey(key);
  if (provider.api === 'anthropic') {
    return { 'x-api-key': key, 'anthropic-version': '2023-06-01' };
  }
  const h = {};
  if (key) h.Authorization = `Bearer ${key}`;
  return h;
}

// Fetch rejects header values with non-ASCII characters (for example Persian text).
// Catch this early and show a clear message instead of a raw ByteString error.
function isValidKey(key) {
  return /^[\x21-\x7E]+$/.test(String(key || ''));
}

function checkHeaderKey(key) {
  const k = String(key || '');
  if (!isValidKey(k)) {
    throw new Error(
      'کلید API نامعتبر است. کلید باید فقط حروف و اعداد انگلیسی باشد و فاصله یا حرف فارسی نداشته باشد. کلید را دوباره کپی و وارد کنید.'
    );
  }
  return k;
}

async function fetchModelIds(provider, key, base) {
  const res = await fetch(modelListUrl(provider, base), {
    headers: authHeadersFor(provider, key),
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    let detail = text.slice(0, 300);
    try {
      const j = JSON.parse(text);
      detail = j.error?.message || j.message || detail;
    } catch {}
    const err = new Error(`خطای ${res.status}: ${detail || res.statusText}`);
    err.status = res.status;
    err.body = text;
    err.headers = res.headers;
    throw err;
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('پاسخ فهرست مدل‌ها قابل خواندن نبود.');
  }
  const arr = Array.isArray(json)
    ? json
    : Array.isArray(json.data)
    ? json.data
    : Array.isArray(json.models)
    ? json.models
    : Array.isArray(json.result)
    ? json.result
    : [];
  const ids = [];
  for (const item of arr) {
    let id;
    if (typeof item === 'string') {
      id = item;
    } else if (provider.id === 'cloudflare') {
      // Search results use "name" for the model id (e.g. @cf/meta/llama-3.3-70b-instruct-fp8-fast).
      const cands = [item?.name, item?.id, item?.model];
      id = cands.find((v) => typeof v === 'string' && v.trim().startsWith('@')) || item?.name || item?.id;
    } else {
      id = item?.id || item?.name || item?.model;
    }
    if (typeof id === 'string' && id.trim()) {
      let clean = id.trim();
      // Google lists models as "models/gemini-..."; the chat endpoint expects the bare id.
      if (provider.id === 'google-ai-studio') clean = clean.replace(/^models\//, '');
      ids.push(clean);
    }
  }
  return [...new Set(ids)];
}

export async function refreshModels(provider, key, base, force = true) {
  if (!base || base.includes('{')) {
    throw new Error('آدرس پایه کامل نیست؛ بخش داخل { } را با مقدار واقعی حساب خود جایگزین کنید (مثلاً account_id یا resource).');
  }
  const cached = modelsCache.get(provider.id);
  if (!force && cached && now() - cached.at < 10 * 60 * 1000 && cached.models?.length) {
    return cached;
  }
  try {
    const ids = await fetchModelIds(provider, key, base);
    const entry = { at: now(), models: ids.length ? ids : provider.models, error: null };
    modelsCache.set(provider.id, entry);
    providerHealth.set(provider.id, { ok: true, error: null, at: now() });
    return entry;
  } catch (e) {
    providerHealth.set(provider.id, { ok: false, error: String(e.message || e), at: now() });
    throw e;
  }
}

function getModelIds(provider) {
  const cached = modelsCache.get(provider.id);
  if (cached && cached.models?.length) return { ids: cached.models, live: true, fetchedAt: cached.at };
  return { ids: provider.models || [], live: false, fetchedAt: null };
}

// ----------------------------- Provider view for the UI -----------------------------
export function getProviderView(provider, store) {
  const rawKey = (store.keys?.[provider.id] || '').trim();
  const key = isValidKey(rawKey) ? rawKey : '';
  const accountId = (store.accountIds?.[provider.id] || '').trim();
  const needsAccount = needsAccountId(provider);
  const base = resolveBase(provider, store);
  const configured = provider.noKey
    ? !!modelsCache.get(provider.id)?.models?.length
    : !!key && (!needsAccount || !!accountId);
  const { ids, live, fetchedAt } = getModelIds(provider);
  const raw = provider.models || [];
  const models = ids
    .map((id) => describeModel(provider, id))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const chatModels = models.filter((m) => m.chat);
  const curatedRecommendedPresent = provider.recommended && ids.includes(provider.recommended);
  const recommendedId = curatedRecommendedPresent ? provider.recommended : chatModels[0]?.id || provider.recommended || null;
  // re-mark recommended flag after computing
  for (const m of models) m.recommended = m.id === recommendedId;
  const health = providerHealth.get(provider.id) || null;
  const activeCool = routeState().cooldowns.filter((c) => c.providerId === provider.id);
  return {
    id: provider.id,
    name: provider.name,
    fa: provider.fa,
    category: provider.category,
    iranian: !!provider.iranian,
    baseUrl: base,
    defaultBaseUrl: provider.baseUrl,
    altBaseUrls: provider.altBaseUrls || [],
    keyUrl: provider.keyUrl,
    docsUrl: provider.docsUrl,
    limits: provider.limits,
    api: provider.api || 'openai',
    noKey: !!provider.noKey,
    freeOnlyModels: !!provider.freeOnlyModels,
    recommended: recommendedId,
    recommendReason: provider.recommendReason || (recommendedId ? 'بهترین مدل این ارائه‌دهنده بر اساس قدرت و محدودیت آن.' : ''),
    sttModels: provider.sttModels || [],
    configured,
    hasKey: !!key,
    keyMasked: key ? `${key.slice(0, 4)}••••${key.slice(-4)}` : '',
    needsAccountId: needsAccount,
    hasAccountId: !!accountId,
    accountIdMasked: accountId
      ? `${accountId.slice(0, 4)}••••${accountId.slice(-4)}`
      : '',
    models,
    modelCount: models.length,
    chatModelCount: chatModels.length,
    modelsLive: live,
    fetchedAt,
    starredFallbackCount: raw.filter((id) => !ids.includes(id)).length,
    health,
    cooldowns: activeCool,
  };
}

// ----------------------------- Candidate building (fallback chain) -----------------------------
export function buildCandidates(store, preferred = null) {
  const list = [];
  for (const p of PROVIDERS) {
    if (p.noChat) continue;
    const key = (store.keys?.[p.id] || '').trim();
    if (!p.noKey && (!key || !isValidKey(key))) continue;
    // Local providers (no key) take part only after a successful connection test.
    if (p.noKey && !modelsCache.get(p.id)?.models?.length) continue;
    const base = resolveBase(p, store);
    if (!base || base.includes('{')) continue;
    if (isProviderCooling(p.id)) continue;
    const { ids } = getModelIds(p);
    for (const id of ids) {
      if (!isChatModel(id)) continue;
      if (p.freeOnlyModels && !isFreeModel(p, id)) continue;
      if (isCooling(p.id, id)) continue;
      const demotion = modelDemotion(p.id, id);
      const st = loadStats()[statKey(p.id, id)];
      const avgMs = st?.avgMs || 0;
      const baseScore = scoreModel(id);
      // Slow models lose a few points so a fast model with similar power goes first.
      const latencyPenalty = avgMs > 0 ? Math.min(10, Math.max(0, (avgMs - 2500) / 1500)) : 0;
      list.push({
        provider: p,
        providerId: p.id,
        model: id,
        score: baseScore,
        rank: baseScore - latencyPenalty,
        avgMs,
        free: p.category === 'free',
        demoted: demotion.demoted,
        lastError: demotion.reason,
      });
    }
  }
  // Healthy models stay in front, ordered by capability (with a small bonus for speed).
  // Models that did not answer are moved to the end of the queue (still available if nothing else works).
  list.sort(
    (a, b) =>
      Number(a.demoted) - Number(b.demoted) ||
      b.rank - a.rank ||
      b.score - a.score ||
      (a.avgMs || 999999) - (b.avgMs || 999999) ||
      Number(b.free) - Number(a.free) ||
      a.providerId.localeCompare(b.providerId) ||
      a.model.localeCompare(b.model)
  );
  // Manual order mode: user-picked models go first, in the exact order they set.
  // Any remaining available models stay after them as fallback.
  const orderPref = getModelOrder(store);
  if (orderPref.mode === 'manual' && orderPref.order.length) {
    const ordered = [];
    for (const key of orderPref.order) {
      const idx = list.findIndex((c) => `${c.providerId}::${c.model}` === key);
      if (idx >= 0) {
        const [item] = list.splice(idx, 1);
        item.manual = true;
        ordered.push(item);
      }
    }
    list.unshift(...ordered);
  }
  if (preferred) {
    const idx = list.findIndex((c) => `${c.providerId}::${c.model}` === preferred);
    if (idx > 0) {
      const [item] = list.splice(idx, 1);
      item.demoted = false;
      list.unshift(item);
    }
  }
  return list;
}

// ----------------------------- Model use order preference -----------------------------
export function getModelOrder(store) {
  const mo = store?.modelOrder;
  const mode = mo?.mode === 'manual' ? 'manual' : 'auto';
  const order = Array.isArray(mo?.order) ? mo.order.filter((x) => typeof x === 'string' && x.includes('::')).slice(0, 200) : [];
  return { mode, order };
}

// How long (in seconds) one model may take before the next model is tried.
export function getModelWaitSec(store) {
  const n = Number(store?.modelWaitSec);
  return Number.isFinite(n) && n > 0 ? Math.min(120, Math.max(2, Math.round(n))) : 7;
}

// ----------------------------- Upstream errors & classification -----------------------------
class UpstreamError extends Error {
  constructor(status, body = '', headers = null) {
    super(`upstream ${status}: ${String(body).slice(0, 300)}`);
    this.status = status;
    this.body = String(body || '');
    this.headers = headers;
  }
}

function classifyFailure(status, body = '', headers = null) {
  const s = String(body || '').toLowerCase();
  let retryAfterMs = 0;
  const ra = headers?.get?.('retry-after');
  if (ra) {
    const n = Number(ra);
    if (!Number.isNaN(n)) retryAfterMs = n * 1000;
    else {
      const d = Date.parse(ra);
      if (!Number.isNaN(d)) retryAfterMs = Math.max(1000, d - now());
    }
  }
  if (status === 429 || /rate.?limit|too many requests|requests per|quota.*exceed|tokens per (minute|day)/.test(s)) {
    return { type: 'rate', label: 'محدودیت نرخ', ms: retryAfterMs || 60000, status };
  }
  if (status === 402 || /insufficient|balance|credit|billing|payment|charge|top.?up/.test(s)) {
    return { type: 'credit', label: 'اعتبار تمام شده', ms: retryAfterMs || 600000, status };
  }
  if (status === 401) return { type: 'auth', label: 'کلید نامعتبر', ms: 300000, status, providerWide: true };
  if (status === 403) {
    if (/quota|billing|credit|balance|limit/.test(s)) return { type: 'credit', label: 'سهمیه یا اعتبار تمام شده', ms: 600000, status };
    // A model-level permission error must not block the whole provider (other models may work).
    if (/invalid.*(key|token)|api.?key|unauthor|authentication|expired|revoked/i.test(s)) {
      return { type: 'auth', label: 'کلید نامعتبر', ms: 300000, status, providerWide: true };
    }
    return { type: 'blocked', label: 'دسترسی به این مدل رد شد', ms: 600000, status };
  }
  if (status === 404) return { type: 'missing', label: 'مدل یافت نشد', ms: 3600000, status };
  if (status === 400 || status === 422) return { type: 'bad', label: 'درخواست نامعتبر', ms: 30000, status };
  if (status === 499) return { type: 'broken', label: 'قطع جریان پاسخ', ms: 20000, status };
  if (/first-token timeout/.test(s)) return { type: 'slow', label: 'پاسخ دیرهنگام', ms: 60000, status: 0 };
  if (status === 204 || /empty response|empty content/.test(s)) return { type: 'empty', label: 'پاسخ خالی یا بدون جواب', ms: 60000, status: status || 204 };
  if (status >= 500) return { type: 'server', label: 'خطای سرور', ms: 20000, status };
  if (status === 0) return { type: 'network', label: 'خطای شبکه یا تایم‌اوت', ms: 15000, status };
  return { type: 'unknown', label: 'خطای ناشناخته', ms: 30000, status };
}

// ----------------------------- Streaming adapters -----------------------------
function normalizeText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part?.text || part?.content || ''))
      .join('');
  }
  return '';
}

async function* sseLines(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).replace(/\r$/, '');
      buf = buf.slice(idx + 1);
      yield line;
    }
  }
  if (buf.trim()) yield buf.trim();
}

async function openAiStream({ base, key, model, messages, tools, onDelta, onReasoning, waitMs = 7000 }) {
  const headers = { 'Content-Type': 'application/json' };
  if (key) {
    key = checkHeaderKey(key);
    headers.Authorization = `Bearer ${key}`;
  }
  const body = { model, messages, stream: true };
  if (tools?.length) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }
  const controller = new AbortController();
  // If no response headers arrive quickly, move to the next model instead of waiting.
  const timer = setTimeout(() => controller.abort(new Error('first-token timeout')), waitMs);
  let res;
  try {
    res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    if (
      controller.signal.reason?.message === 'first-token timeout' ||
      /first-token timeout/i.test(String(e?.message || ''))
    ) {
      throw new UpstreamError(0, 'first-token timeout');
    }
    throw new UpstreamError(0, String(e?.message || e));
  }
  clearTimeout(timer);
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new UpstreamError(res.status, t, res.headers);
  }
  const ctype = res.headers.get('content-type') || '';
  if (ctype.includes('application/json')) {
    const j = await res.json().catch(() => null);
    if (!j) throw new UpstreamError(0, 'پاسخ نامعتبر');
    if (j.error) throw new UpstreamError(400, JSON.stringify(j.error));
    const msg = j.choices?.[0]?.message || {};
    const content = normalizeText(msg.content);
    if (content) onDelta(content);
    return {
      text: content,
      toolCalls: (msg.tool_calls || []).map((t) => ({
        id: t.id || 'call_' + Math.random().toString(36).slice(2),
        name: t.function?.name,
        args: t.function?.arguments || '{}',
      })),
      usage: j.usage || null,
    };
  }
  let text = '';
  const tcAcc = [];
  let usage = null;
  // If a model does not start answering within a few seconds, move on to the next model.
  let firstTimer = setTimeout(() => {
    try {
      controller.abort(new Error('first-token timeout'));
    } catch {}
  }, waitMs);
  const clearFirst = () => {
    if (firstTimer) {
      clearTimeout(firstTimer);
      firstTimer = null;
    }
  };
  try {
    for await (const line of sseLines(res)) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload) continue;
      if (payload === '[DONE]') break;
      let json;
      try {
        json = JSON.parse(payload);
      } catch {
        continue;
      }
      if (json.error) throw new UpstreamError(400, JSON.stringify(json.error));
      if (json.usage) usage = json.usage;
      const choice = json.choices?.[0] || {};
      const delta = choice.delta || choice.message || {};
      const content = normalizeText(delta.content);
      if (content) {
        clearFirst();
        text += content;
        onDelta(content);
      }
      const reasoning = normalizeText(delta.reasoning_content ?? delta.reasoning);
      if (reasoning) {
        clearFirst();
        if (onReasoning) onReasoning(reasoning);
      }
      for (const tc of delta.tool_calls || []) {
        clearFirst();
        const i = tc.index ?? tcAcc.length;
        tcAcc[i] = tcAcc[i] || { id: '', name: '', args: '' };
        if (tc.id) tcAcc[i].id = tc.id;
        if (tc.function?.name && !tcAcc[i].name) tcAcc[i].name = tc.function.name;
        if (tc.function?.arguments) tcAcc[i].args += tc.function.arguments;
      }
    }
  } catch (e) {
    clearFirst();
    if (e instanceof UpstreamError) throw e;
    if (
      controller.signal.reason?.message === 'first-token timeout' ||
      /first-token timeout/i.test(String(e?.message || ''))
    ) {
      throw new UpstreamError(0, 'first-token timeout');
    }
    throw new UpstreamError(text ? 499 : 0, String(e?.message || e));
  } finally {
    clearFirst();
  }
  return {
    text,
    toolCalls: tcAcc
      .filter((t) => t && t.name)
      .map((t) => ({ id: t.id || 'call_' + Math.random().toString(36).slice(2), name: t.name, args: t.args || '{}' })),
    usage,
  };
}

async function anthropicStream({ base, key, model, messages, tools, onDelta, waitMs = 7000 }) {
  const headers = {
    'Content-Type': 'application/json',
    'x-api-key': key,
    'anthropic-version': '2023-06-01',
  };
  const systemParts = [];
  const converted = [];
  const push = (role, blocks) => {
    if (converted.length && converted[converted.length - 1].role === role) {
      converted[converted.length - 1].content.push(...blocks);
    } else {
      converted.push({ role, content: blocks });
    }
  };
  for (const m of messages) {
    if (m.role === 'system') {
      systemParts.push(typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
    } else if (m.role === 'tool') {
      push('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: String(m.content || '') }]);
    } else if (m.role === 'assistant') {
      const parts = [];
      const txt = normalizeText(m.content);
      if (txt) parts.push({ type: 'text', text: txt });
      for (const tc of m.tool_calls || []) {
        let input = {};
        try {
          input = JSON.parse(tc.function?.arguments || '{}');
        } catch {}
        parts.push({ type: 'tool_use', id: tc.id, name: tc.function?.name, input });
      }
      if (parts.length) {
        if (converted.length && converted[converted.length - 1].role === 'assistant') {
          converted[converted.length - 1].content.push(...parts);
        } else {
          converted.push({ role: 'assistant', content: parts });
        }
      }
    } else {
      const txt = normalizeText(m.content);
      push('user', [{ type: 'text', text: txt }]);
    }
  }
  const body = { model, max_tokens: 4096, stream: true, messages: converted };
  if (systemParts.length) body.system = systemParts.join('\n\n');
  if (tools?.length) {
    body.tools = tools.map((t) => ({
      name: t.function.name,
      description: t.function.description,
      input_schema: t.function.parameters,
    }));
  }
  let res;
  try {
    res = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(Math.max(90000, waitMs * 6)),
    });
  } catch (e) {
    throw new UpstreamError(0, String(e?.message || e));
  }
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new UpstreamError(res.status, t, res.headers);
  }
  const ctype = res.headers.get('content-type') || '';
  const tcAcc = [];
  if (ctype.includes('application/json')) {
    const j = await res.json();
    let text = '';
    for (const block of j.content || []) {
      if (block.type === 'text') {
        text += block.text || '';
        onDelta(block.text || '');
      } else if (block.type === 'tool_use') {
        tcAcc.push({ id: block.id, name: block.name, args: JSON.stringify(block.input || {}) });
      }
    }
    return { text, toolCalls: tcAcc, usage: j.usage || null };
  }
  let text = '';
  let usage = null;
  try {
    for await (const line of sseLines(res)) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload) continue;
      let json;
      try {
        json = JSON.parse(payload);
      } catch {
        continue;
      }
      if (json.type === 'error') throw new UpstreamError(400, JSON.stringify(json.error || json));
      if (json.type === 'content_block_start' && json.content_block?.type === 'tool_use') {
        tcAcc[json.index] = { id: json.content_block.id, name: json.content_block.name, input: '' };
      } else if (json.type === 'content_block_delta') {
        const d = json.delta || {};
        if (d.type === 'text_delta' && d.text) {
          text += d.text;
          onDelta(d.text);
        } else if (d.type === 'input_json_delta' && tcAcc[json.index]) {
          tcAcc[json.index].input += d.partial_json || '';
        }
      } else if (json.type === 'message_delta') {
        if (json.usage) usage = json.usage;
      } else if (json.type === 'message_stop') {
        break;
      }
    }
  } catch (e) {
    if (e instanceof UpstreamError) throw e;
    throw new UpstreamError(text ? 499 : 0, String(e?.message || e));
  }
  return {
    text,
    toolCalls: tcAcc
      .filter(Boolean)
      .map((t) => ({ id: t.id, name: t.name, args: t.input || '{}' })),
    usage,
  };
}

async function callUpstreamChat({ provider, base, key, model, messages, tools, onDelta, onReasoning, waitMs }) {
  if (provider.api === 'anthropic') {
    return anthropicStream({ base, key, model, messages, tools, onDelta, waitMs });
  }
  return openAiStream({ base, key, model, messages, tools, onDelta, onReasoning, waitMs });
}

// ----------------------------- Chat orchestration with automatic fast fallback -----------------------------
// Answer language modes: fa (Persian), en (English), both (Persian + English side by side), auto.
const LANG_PROMPTS = {
  fa: 'زبان پاسخ: فارسی. همیشه به فارسی روان و طبیعی پاسخ بده.',
  en: 'Response language: English. Always answer in clear, natural English.',
  both: 'زبان پاسخ: فارسی و انگلیسی کنار هم (دوزبانه). هر بخش پاسخ را اول به فارسی و بلافاصله بعد از آن به انگلیسی بنویس؛ عنوان‌ها را دوزبانه کن (مثل «نتیجه / Result») و هر بند را در دو خط جدا بنویس: خط اول فارسی، خط دوم English. پاسخ را خلاصه نگه دار و از تکرار غیرضروری پرهیز کن.',
  auto: 'به همان زبانی پاسخ بده که کاربر پیام داده است (فارسی یا انگلیسی).',
};

export function normalizeLang(lang) {
  return ['fa', 'en', 'both', 'auto'].includes(lang) ? lang : 'fa';
}

export async function handleChat({ messages, preferred, agent, lang, store, emit }) {
  const tools = agent ? TOOLS : undefined;
  const langPrompt = LANG_PROMPTS[normalizeLang(lang)];
  const convo = [];
  for (const m of messages) {
    if (!m || !m.role) continue;
    convo.push({ role: m.role, content: typeof m.content === 'string' ? m.content : normalizeText(m.content) });
  }
  if (!convo.some((m) => m.role === 'system')) {
    convo.unshift({ role: 'system', content: [agent ? AGENT_SYSTEM_PROMPT : '', langPrompt].filter(Boolean).join('\n\n') });
  } else {
    convo.unshift({ role: 'system', content: langPrompt });
  }
  let toolsDisabled = false;
  // Guard: a model must not repeat the exact same tool call over and over.
  const executedCalls = new Set();
  let toolCallsRun = 0;
  let actionNudged = false;
  const lastUserText = [...convo].reverse().find((m) => m.role === 'user')?.content || '';
  const wantsAction =
    /(بکش|بساز|باز کن|بازکن|بگیر|بنویس|پیدا کن|جستجو|جست و جو|ذخیره|اجرا|حذف|بخوان|ببر|کلیک|تایپ|کنترل|عکس|فایل|پینت|draw|paint|open|search|create|write|screenshot|click|type|delete|run)/i.test(
      lastUserText
    );
  const ACTION_NUDGE =
    'این پاسخ بدون اجرای هیچ ابزاری بود و هنوز کاری انجام نشده است. خواسته کاربر را همین حالا با ابزارهای موجود واقعاً انجام بده ' +
    '(مثلاً برای نقاشی در Paint از paint_draw استفاده کن) و بعد پاسخ نهایی کوتاه بده. اگر واقعاً نیازی به ابزار نیست، فقط پاسخ درست را بده.';
  const maxIterations = agent ? 12 : 1;
  const waitMs = getModelWaitSec(store) * 1000;

  for (let iter = 0; iter < maxIterations; iter++) {
    const candidates = buildCandidates(store, iter === 0 ? preferred : null);
    if (!candidates.length) {
      emit({
        type: 'error',
        message:
          'هیچ مدل قابل استفاده‌ای پیدا نشد. یک کلید API در «مرکز API» اضافه کنید، یا کمی صبر کنید تا محدودیت نرخ تمام شود.',
      });
      await releaseControl();
      return;
    }
    let chosen = null;
    let result = null;
    let attemptNo = 0;
    const lastFailure = [];

    for (const cand of candidates.slice(0, 25)) {
      attemptNo++;
      const providerLabel = cand.provider.fa || cand.provider.name;
      emit({
        type: 'route',
        attempt: attemptNo,
        providerId: cand.providerId,
        provider: providerLabel,
        model: cand.model,
        score: cand.score,
      });
      let gotAny = false;
      const attemptStarted = now();
      const base = resolveBase(cand.provider, store);
      const key = (store.keys?.[cand.providerId] || '').trim();
      const useTools = tools && !toolsDisabled ? tools : undefined;
      const onDelta = (t) => {
        gotAny = true;
        emit({ type: 'delta', text: t });
      };
      const onReasoning = undefined;
      try {
        try {
          result = await callUpstreamChat({
            provider: cand.provider,
            base,
            key,
            model: cand.model,
            messages: convo,
            tools: useTools,
            onDelta,
            onReasoning,
            waitMs,
          });
        } catch (err) {
          // Some providers reject the tools field: retry the same model without tools.
          if (useTools && (err.status === 400 || err.status === 422) && /tool|function/i.test(err.body || '')) {
            result = await callUpstreamChat({
              provider: cand.provider,
              base,
              key,
              model: cand.model,
              messages: convo,
              tools: undefined,
              onDelta,
              onReasoning,
              waitMs,
            });
            toolsDisabled = true;
          } else {
            throw err;
          }
        }
        // Some models finish with no text and no tool call: treat them as a failed model
        // so they go to the end of the queue and the next model is tried.
        if (!String(result?.text || '').trim() && !(result?.toolCalls || []).length) {
          throw new UpstreamError(204, 'empty response', null);
        }
        chosen = cand;
        recordModelSuccess(cand.providerId, cand.model, now() - attemptStarted);
        break;
      } catch (err) {
        const fail = classifyFailure(err?.status ?? 0, err?.body || '', err?.headers || null);
        if (fail.providerWide) setCooldown(cand.providerId, '*', fail);
        else setCooldown(cand.providerId, cand.model, fail);
        recordModelFailure(cand.providerId, cand.model, fail);
        lastFailure.push({ provider: providerLabel, model: cand.model, reason: fail.label });
        emit({
          type: 'fallback',
          attempt: attemptNo,
          providerId: cand.providerId,
          provider: providerLabel,
          model: cand.model,
          reason: fail.label,
          status: err?.status ?? 0,
          cooldownMs: fail.ms,
          partial: gotAny,
        });
        if (gotAny) emit({ type: 'reset' });
      }
    }

    if (!chosen || !result) {
      const detail = lastFailure
        .slice(0, 4)
        .map((f) => `${f.provider}/${f.model} (${f.reason})`)
        .join('، ');
      emit({
        type: 'error',
        message: `همه مدل‌های در دسترس ناموفق بودند یا به محدودیت خوردند. ${detail ? 'آخرین تلاش‌ها: ' + detail : ''}`,
      });
      await releaseControl();
      return;
    }

    const providerLabel = chosen.provider.fa || chosen.provider.name;
    if (result.toolCalls?.length && tools && !toolsDisabled) {
      convo.push({
        role: 'assistant',
        content: result.text || '',
        tool_calls: result.toolCalls.map((t) => ({
          id: t.id,
          type: 'function',
          function: { name: t.name, arguments: t.args || '{}' },
        })),
      });
      for (const tc of result.toolCalls) {
        emit({ type: 'tool_start', name: tc.name, args: tc.args });
        let args = {};
        try {
          args = JSON.parse(tc.args || '{}');
        } catch {}
        let out = '';
        const callKey = tc.name + ':' + (tc.args || '');
        if (executedCalls.has(callKey)) {
          out = 'این ابزار قبلاً با همین ورودی اجرا شد و نتیجه‌اش بالاست. دوباره اجرا نکن؛ همین حالا پاسخ نهایی را به کاربر بده.';
        } else {
          executedCalls.add(callKey);
          try {
            out = await executeTool(tc.name, args);
          } catch (e) {
            out = 'خطای ابزار: ' + String(e?.message || e);
          }
        }
        if (tc.name === 'open_url' && args.url) emit({ type: 'open_url', url: String(args.url) });
        emit({ type: 'tool_result', name: tc.name, result: String(out).slice(0, 3000) });
        convo.push({ role: 'tool', tool_call_id: tc.id, name: tc.name, content: String(out) });
        toolCallsRun++;
      }
      continue;
    }

    // The model answered without using any tool for an action request: ask it once to act.
    if (agent && tools && !toolsDisabled && toolCallsRun === 0 && wantsAction && !actionNudged) {
      actionNudged = true;
      convo.push({ role: 'assistant', content: result.text || '' });
      convo.push({ role: 'user', content: ACTION_NUDGE });
      emit({ type: 'reset' });
      continue;
    }

    emit({
      type: 'done',
      providerId: chosen.providerId,
      provider: providerLabel,
      model: chosen.model,
      score: chosen.score,
      usage: result.usage || null,
    });
    await releaseControl();
    return;
  }

  emit({ type: 'done', note: 'حداکثر تعداد مراحل اجرا شد.' });
  await releaseControl();
}

// ----------------------------- Speech to text -----------------------------
function extFromMime(mime = '') {
  if (/ogg/i.test(mime)) return 'voice.ogg';
  if (/mp4|m4a|aac/i.test(mime)) return 'voice.m4a';
  if (/mpeg|mp3/i.test(mime)) return 'voice.mp3';
  if (/wav/i.test(mime)) return 'voice.wav';
  return 'voice.webm';
}

export async function transcribe({ audioBase64, mime, language, store }) {
  if (!audioBase64) throw new Error('فایل صوتی ارسال نشده است.');
  const buf = Buffer.from(audioBase64, 'base64');
  if (!buf.length) throw new Error('فایل صوتی خالی است.');
  const sttProviders = PROVIDERS.filter(
    (p) => p.sttModels?.length && (p.noKey || (store.keys?.[p.id] || '').trim()) && !isProviderCooling(p.id)
  ).sort((a, b) => (a.category === 'free' ? 0 : 1) - (b.category === 'free' ? 0 : 1));
  if (!sttProviders.length) {
    throw new Error(
      'هیچ ارائه‌دهنده‌ای با قابلیت تبدیل ویس به متن پیکربندی نشده است. کلید Groq (رایگان)، OpenAI، GapGPT یا AvalAI را در «مرکز API» اضافه کنید.'
    );
  }
  const errors = [];
  for (const p of sttProviders) {
    const base = resolveBase(p, store);
    if (base.includes('{')) continue;
    const key = (store.keys?.[p.id] || '').trim();
    // Fastest models first (turbo / flash / mini) so voice typing stays snappy.
    const sttModels = [...p.sttModels].sort((a, b) => {
      const rank = (m) => (/turbo|flash|instant|mini/i.test(m) ? 0 : 1);
      return rank(a) - rank(b);
    });
    for (const model of sttModels) {
      const form = new FormData();
      form.append('file', new Blob([buf], { type: mime || 'audio/webm' }), extFromMime(mime));
      form.append('model', model);
      form.append('response_format', 'json');
      if (language === 'fa' || language === 'en') form.append('language', language);
      try {
        const headers = {};
        if (key) {
          if (!isValidKey(key)) continue;
          headers.Authorization = `Bearer ${key}`;
        }
        const res = await fetch(`${base}/audio/transcriptions`, {
          method: 'POST',
          headers,
          body: form,
          signal: AbortSignal.timeout(45000),
        });
        if (!res.ok) {
          const t = await res.text().catch(() => '');
          errors.push(`${p.id}/${model}: ${res.status}`);
          const fail = classifyFailure(res.status, t, res.headers);
          if (fail.type === 'auth' || fail.type === 'rate' || fail.type === 'credit') {
            if (fail.type !== 'rate') setCooldown(p.id, '*', fail);
            break;
          }
          continue;
        }
        const j = await res.json();
        const text = String(j.text || '').trim();
        // Whisper can echo a prompt or return junk for silence. Send it only when it looks like real speech.
        if (text && !/^(thank you\.?|thanks for watching\.?|you\.?|bye\.?|the end\.?|\.+|\\s*)$/i.test(text)) {
          return { text, providerId: p.id, provider: p.fa || p.name, model };
        }
      } catch (e) {
        errors.push(`${p.id}/${model}: ${e?.message || e}`);
      }
    }
  }
  throw new Error('تبدیل ویس به متن ناموفق بود. ' + errors.slice(0, 3).join(' | '));
}
