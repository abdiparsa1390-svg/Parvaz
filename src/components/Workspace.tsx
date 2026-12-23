import { useEffect, useMemo, useRef, useState } from 'react';
import { ProviderView, RouterState } from '../api';
import { VoiceDictation } from '../voice';

type ToolEvent = { name: string; args?: string; result?: string; done: boolean };
type RouteInfo = { providerId: string; provider: string; model: string; score: number; attempt: number };
type Notice = { text: string; kind: 'warn' | 'error' };
type Lang = 'fa' | 'en' | 'both';
type WorkspaceFile = { path: string; name: string; size: number; mtime: number; kind: string; url: string };

type ChatMsg = {
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  notices?: Notice[];
  tools?: ToolEvent[];
  route?: RouteInfo;
  stats?: { ms: number; chars: number; tokPerSec: number };
  streaming?: boolean;
};

type Props = {
  providers: ProviderView[];
  routerState: RouterState | null;
  onOpenApi: () => void;
  onRefresh: () => Promise<void>;
};

const SUGGESTIONS = [
  { icon: '🎙️', text: 'از صفحه کامپیوتر عکس بگیر و ذخیره کن' },
  { icon: '🖱️', text: 'موس را وسط صفحه ببر و موقعیتش را بگو' },
  { icon: '🌐', text: 'قیمت دلار را از یک سایت خبری بخوان و خلاصه کن' },
  { icon: '📝', text: 'یک فایل متنی به اسم plan.txt بساز و برنامه هفته را بنویس' },
  { icon: '📂', text: 'فایل package.json این پروژه را بخوان و خلاصه کن' },
  { icon: '🧮', text: '۲۴۷ ضربدر ۳۸ چند می‌شود؟' },
];

const HISTORY_KEY = 'parvaz.history.v1';

function loadHistory(): ChatMsg[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((m: any) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      .slice(-60)
      .map((m: any) => ({ ...m, streaming: false })) as ChatMsg[];
  } catch {
    return [];
  }
}

const LANG_OPTIONS: { id: Lang; label: string; title: string }[] = [
  { id: 'fa', label: 'فارسی', title: 'پاسخ فقط فارسی' },
  { id: 'en', label: 'English', title: 'Answer in English only' },
  { id: 'both', label: 'فارسی + EN', title: 'پاسخ دوزبانه: فارسی و انگلیسی کنار هم' },
];

function loadLang(): Lang {
  try {
    const v = window.localStorage.getItem('parvaz.lang');
    if (v === 'fa' || v === 'en' || v === 'both') return v;
  } catch {}
  return 'fa';
}

function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function renderInline(text: string) {
  let html = escapeHtml(text);
  html = html.replace(/`([^`\n]+)`/g, '<code class="inline-code">$1</code>');
  html = html.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/^###\s+(.+)$/gm, '<strong>$1</strong>');
  html = html.replace(/^##\s+(.+)$/gm, '<strong>$1</strong>');
  html = html.replace(/^#\s+(.+)$/gm, '<strong>$1</strong>');
  html = html.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noreferrer">$1</a>');
  html = html.replace(/\n/g, '<br/>');
  return html;
}

function RichText({ text }: { text: string }) {
  const parts = text.split(/```/);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <pre className="code" key={i}>
            <code>{part.replace(/^[a-zA-Z0-9_+-]*\n/, '')}</code>
          </pre>
        ) : (
          <div className="text" key={i} dangerouslySetInnerHTML={{ __html: renderInline(part) }} />
        )
      )}
    </>
  );
}

function parsePlan(args?: string): { title: string; steps: string[] } | null {
  try {
    const o = JSON.parse(args || '{}');
    if (!Array.isArray(o.steps)) return null;
    return { title: String(o.title || ''), steps: o.steps.map((s: any) => String(s)) };
  } catch {
    return null;
  }
}

function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function toolLabel(name: string) {
  const map: Record<string, string> = {
    plan: 'برنامه',
    get_time: 'زمان',
    calculator: 'محاسبه',
    web_search: 'جستجوی وب',
    web_fetch: 'خواندن صفحه',
    open_url: 'باز کردن لینک',
    list_files: 'دیدن فایل‌ها',
    read_file: 'خواندن فایل',
    write_file: 'نوشتن فایل',
    run_command: 'اجرای فرمان',
    draw_image: 'کشیدن تصویر',
    screenshot: 'عکس صفحه',
    mouse_position: 'موقعیت موس',
    mouse_move: 'حرکت موس',
    mouse_click: 'کلیک موس',
    mouse_scroll: 'اسکرول',
    type_text: 'تایپ متن',
    key_press: 'زدن کلید',
    open_app: 'اجرای برنامه',
    computer_sequence: 'دنباله کارها',
  };
  return map[name] || name;
}

const PLAN_TOOLS = new Set(['plan']);

export default function Workspace({ providers, routerState, onOpenApi, onRefresh }: Props) {
  const [messages, setMessages] = useState<ChatMsg[]>(loadHistory);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [agent, setAgent] = useState(true);
  const [selectedModel, setSelectedModel] = useState('auto');
  const [currentRoute, setCurrentRoute] = useState<RouteInfo | null>(null);
  const [lang, setLangState] = useState<Lang>(loadLang);

  const setLang = (next: Lang) => {
    setLangState(next);
    try {
      window.localStorage.setItem('parvaz.lang', next);
    } catch {}
  };

  // voice state (continuous dictation, Persian + English together)
  const [voiceOn, setVoiceOn] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState('');
  const [voiceError, setVoiceError] = useState('');
  const [level, setLevel] = useState(0);
  const dictationRef = useRef<VoiceDictation | null>(null);

  // files panel
  const [filesOpen, setFilesOpen] = useState(false);
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [preview, setPreview] = useState<{ file: WorkspaceFile; text: string } | null>(null);

  // elapsed timer while working
  const [elapsed, setElapsed] = useState(0);

  const listRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const configuredProviders = useMemo(() => providers.filter((p) => p.configured), [providers]);
  const hasProvider = configuredProviders.length > 0;

  const lastMsg = messages.length ? messages[messages.length - 1] : null;
  const workingMsg = streaming && lastMsg?.role === 'assistant' ? lastMsg : null;

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, streaming]);

  useEffect(() => {
    if (streaming) return;
    try {
      const clean = messages.slice(-60).map((m) => {
        const copy: any = { ...m };
        delete copy.streaming;
        return copy;
      });
      window.localStorage.setItem(HISTORY_KEY, JSON.stringify(clean));
    } catch {}
  }, [messages, streaming]);

  useEffect(() => {
    if (!streaming) {
      setElapsed(0);
      return;
    }
    const t = window.setInterval(() => setElapsed((e) => e + 0.1), 100);
    return () => window.clearInterval(t);
  }, [streaming]);

  // Ctrl+K focuses input; double Esc stops the running task (like Skydive).
  useEffect(() => {
    let lastEsc = 0;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        textareaRef.current?.focus();
      }
      if (e.key === 'Escape') {
        const t = Date.now();
        if (t - lastEsc < 600) abortRef.current?.abort();
        lastEsc = t;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      dictationRef.current?.stop();
    };
  }, []);

  const refreshFiles = async () => {
    setFilesLoading(true);
    try {
      const res = await fetch('/api/workspace/list');
      const j = await res.json();
      if (j.ok && Array.isArray(j.files)) setFiles(j.files);
    } catch {
    } finally {
      setFilesLoading(false);
    }
  };

  const toggleFiles = () => {
    const next = !filesOpen;
    setFilesOpen(next);
    if (next) refreshFiles();
  };

  const openPreview = async (f: WorkspaceFile) => {
    if (f.kind === 'image') {
      setPreview({ file: f, text: '' });
      return;
    }
    try {
      const res = await fetch(f.url);
      const text = await res.text();
      setPreview({ file: f, text: text.slice(0, 4000) });
    } catch {
      setPreview({ file: f, text: 'خواندن فایل ممکن نشد.' });
    }
  };

  const autoGrow = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(190, Math.max(46, ta.scrollHeight)) + 'px';
  };

  const insertText = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    setInput((prev) => (prev.trim() ? prev.trimEnd() + ' ' + clean : clean));
    window.setTimeout(() => {
      autoGrow();
      textareaRef.current?.focus();
    }, 30);
  };

  const patchLast = (fn: (m: ChatMsg) => ChatMsg) => {
    setMessages((prev) => {
      if (!prev.length) return prev;
      const idx = prev.length - 1;
      const last = prev[idx];
      if (last.role !== 'assistant') return prev;
      const copy = [...prev];
      copy[idx] = fn(last);
      return copy;
    });
  };

  const stopStream = () => {
    abortRef.current?.abort();
  };

  const newChat = () => {
    abortRef.current?.abort();
    setMessages([]);
    setInput('');
    setCurrentRoute(null);
    setCopiedIdx(null);
    try {
      window.localStorage.removeItem(HISTORY_KEY);
    } catch {}
    window.setTimeout(() => textareaRef.current?.focus(), 30);
  };

  const copyMsg = async (text: string, idx: number) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
      } catch {}
      ta.remove();
    }
    setCopiedIdx(idx);
    window.setTimeout(() => setCopiedIdx((c) => (c === idx ? null : c)), 1500);
  };

  const send = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || streaming) return;
    if (!hasProvider) {
      onOpenApi();
      return;
    }
    const userMsg: ChatMsg = { role: 'user', content: text };
    const history = [...messages, userMsg]
      .filter((m) => m.role === 'user' || m.content.trim())
      .map((m) => ({ role: m.role, content: m.content }));
    const assistantPlaceholder: ChatMsg = {
      role: 'assistant',
      content: '',
      notices: [],
      tools: [],
      streaming: true,
    };
    setMessages((prev) => [...prev, userMsg, assistantPlaceholder]);
    setInput('');
    setStreaming(true);
    setCurrentRoute(null);
    setVoiceError('');
    window.setTimeout(autoGrow, 0);

    const started = performance.now();
    const ac = new AbortController();
    abortRef.current = ac;

    const handleEvent = (e: any) => {
      if (!e || !e.type) return;
      switch (e.type) {
        case 'route': {
          const route: RouteInfo = {
            providerId: e.providerId,
            provider: e.provider,
            model: e.model,
            score: e.score,
            attempt: e.attempt,
          };
          setCurrentRoute(route);
          patchLast((m) => ({ ...m, route }));
          break;
        }
        case 'delta':
          patchLast((m) => ({ ...m, content: m.content + e.text }));
          break;
        case 'reasoning':
          patchLast((m) => ({ ...m, reasoning: (m.reasoning || '') + e.text }));
          break;
        case 'reset':
          patchLast((m) => ({ ...m, content: '', reasoning: '', tools: [] }));
          break;
        case 'fallback':
          patchLast((m) => ({
            ...m,
            notices: [
              ...(m.notices || []),
              { kind: 'warn', text: `${e.provider} / ${e.model}: ${e.reason} — سوییچ سریع به مدل بعدی` },
            ],
          }));
          break;
        case 'tool_start':
          patchLast((m) => ({
            ...m,
            tools: [...(m.tools || []), { name: e.name, args: e.args, done: false }],
          }));
          break;
        case 'tool_result':
          patchLast((m) => {
            const tools = [...(m.tools || [])];
            for (let i = tools.length - 1; i >= 0; i--) {
              if (tools[i].name === e.name && !tools[i].done) {
                tools[i] = { ...tools[i], result: e.result, done: true };
                break;
              }
            }
            return { ...m, tools };
          });
          break;
        case 'open_url':
          if (typeof e.url === 'string') {
            try {
              window.open(e.url, '_blank', 'noopener');
            } catch {}
          }
          break;
        case 'error':
          patchLast((m) => ({
            ...m,
            notices: [...(m.notices || []), { kind: 'error', text: String(e.message || 'خطای نامشخص') }],
          }));
          break;
        case 'done':
          patchLast((m) => {
            const ms = Math.max(1, Math.round(performance.now() - started));
            const chars = m.content.length;
            const tokPerSec = Math.round((chars / 4 / ms) * 1000 * 10) / 10;
            return {
              ...m,
              streaming: false,
              stats: { ms, chars, tokPerSec },
              route:
                e.provider && e.model
                  ? { providerId: e.providerId, provider: e.provider, model: e.model, score: e.score, attempt: m.route?.attempt || 1 }
                  : m.route,
            };
          });
          setStreaming(false);
          break;
        case 'end':
          setStreaming(false);
          break;
      }
    };

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: history,
          model: selectedModel === 'auto' ? null : selectedModel,
          agent,
          lang,
        }),
        signal: ac.signal,
      });
      if (!res.ok || !res.body) throw new Error(`خطای سرور (${res.status})`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          for (const line of chunk.split('\n')) {
            if (line.startsWith('data:')) {
              try {
                handleEvent(JSON.parse(line.slice(5).trim()));
              } catch {}
            }
          }
        }
      }
    } catch (err: any) {
      const aborted = err?.name === 'AbortError';
      patchLast((m) => ({
        ...m,
        streaming: false,
        notices: [
          ...(m.notices || []),
          { kind: aborted ? 'warn' : 'error', text: aborted ? 'کار توسط شما متوقف شد.' : String(err?.message || err) },
        ],
      }));
    } finally {
      setStreaming(false);
      setCurrentRoute(null);
      abortRef.current = null;
      onRefresh();
      if (filesOpen) refreshFiles();
    }
  };

  // ------------------------------- Voice dictation -------------------------------
  const startVoice = async () => {
    setVoiceError('');
    if (!dictationRef.current) dictationRef.current = new VoiceDictation();
    await dictationRef.current.start({
      onLevel: (v) => setLevel(v),
      onStatus: (s) => setVoiceStatus(s),
      onText: (t) => {
        insertText(t);
        setVoiceError('');
      },
      onError: (msg) => setVoiceError(msg),
    });
    if (dictationRef.current.running) {
      setVoiceOn(true);
    } else {
      setVoiceOn(false);
    }
  };

  const stopVoice = async () => {
    setVoiceOn(false);
    setLevel(0);
    setVoiceStatus('');
    await dictationRef.current?.stop();
  };

  const toggleVoice = () => {
    if (voiceOn) stopVoice();
    else startVoice();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!streaming) send();
    }
  };

  const activeCooldowns = routerState?.cooldowns || [];

  // Progress data for the pinned plan card.
  const plan = useMemo(() => {
    if (!workingMsg) return null;
    const planTool = (workingMsg.tools || []).find((t) => t.name === 'plan');
    const parsed = planTool ? parsePlan(planTool.args) : null;
    const steps = (workingMsg.tools || []).filter((t) => !PLAN_TOOLS.has(t.name));
    return { parsed, steps };
  }, [workingMsg]);

  return (
    <div className="ws">
      <div className="ws-top">
        <div className="ws-title">
          <span className="ws-title-main">پرواز</span>
          <span className="ws-title-sub">دستیار سریع کامپیوتر — تایپ کن یا حرف بزن</span>
        </div>

        <div className="ws-controls">
          <select
            className="model-select"
            value={selectedModel}
            onChange={(e) => setSelectedModel(e.target.value)}
            title="مدل پاسخ‌دهنده"
          >
            <option value="auto">⚡ خودکار (قوی‌ترین مدل سالم)</option>
            {configuredProviders.map((p) => (
              <optgroup key={p.id} label={`${p.fa} — ${p.category === 'free' ? 'رایگان' : 'پولی'}`}>
                {p.models
                  .filter((m) => m.chat)
                  .slice(0, 80)
                  .map((m) => (
                    <option key={m.id} value={`${p.id}::${m.id}`}>
                      {m.recommended ? '★ ' : ''}
                      {m.id} ({m.score})
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>

          <div className="lang-seg" role="group" aria-label="زبان پاسخ" title="زبان پاسخ: فارسی، انگلیسی یا هر دو کنار هم">
            {LANG_OPTIONS.map((o) => (
              <button
                key={o.id}
                type="button"
                title={o.title}
                className={`lang-seg-btn ${lang === o.id ? 'active' : ''}`}
                onClick={() => setLang(o.id)}
              >
                {o.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className={`mini-btn files-btn ${filesOpen ? 'on' : ''}`}
            onClick={toggleFiles}
            title="فایل‌هایی که عامل می‌سازد یا ویرایش می‌کند"
          >
            🗂 فایل‌ها
          </button>

          {messages.length > 0 && (
            <button type="button" className="mini-btn" onClick={newChat} title="شروع یک گفتگوی جدید">
              گفتگوی جدید
            </button>
          )}

          <label className="switch" title="اجازه اجرای ابزارها: وب، فایل، شل، موس و کیبورد">
            <input type="checkbox" checked={agent} onChange={(e) => setAgent(e.target.checked)} />
            <span className="slider" />
            <span className="switch-label">حالت انجام کار</span>
          </label>

          {streaming && currentRoute ? (
            <span className="route-pill live">
              <span className="pulse-dot" /> {currentRoute.provider} / {currentRoute.model}
            </span>
          ) : (
            <span className="route-pill">
              {hasProvider ? `${configuredProviders.length} ارائه‌دهنده فعال` : 'کلیدی اضافه نشده'}
            </span>
          )}
          {activeCooldowns.length > 0 && (
            <span className="route-pill warn" title="مدل‌هایی که فعلاً در محدودیت یا خطا هستند">
              ⏳ {activeCooldowns.length} مدل در صف انتظار
            </span>
          )}
        </div>
      </div>

      <div className="ws-body">
        <div className="messages" ref={listRef}>
          {messages.length === 0 ? (
            <div className="hero">
              <div className="orb-wrap">
                <div className="orb-ring" />
                <div className="orb-ring r2" />
                <div className="orb-logo">
                  <svg viewBox="0 0 24 24" width="48" height="48" fill="none">
                    <path
                      d="M21.5 3.2 2.8 10.6c-.9.4-.8 1.6.1 1.9l6.6 2.1 2.3 6.5c.3.9 1.5.9 1.9.1l8-17.1c.4-.8-.4-1.5-1.2-1.1Z"
                      fill="currentColor"
                    />
                    <path d="m9.5 14.6 9-9.4" stroke="#1a0d02" strokeWidth="1.3" strokeLinecap="round" />
                  </svg>
                </div>
              </div>
              <h1>چه کاری انجام بدم؟</h1>
              <p>
                فقط بگو یا تایپ کن؛ پرواز سریع‌ترین و قوی‌ترین مدل سالم را انتخاب می‌کند، کار را مرحله‌به‌مرحله
                انجام می‌دهد و اگر مدلی جواب ندهد یا محدود شود، فوری سراغ مدل بعدی می‌رود.
              </p>
              {!hasProvider ? (
                <div className="hero-cta">
                  <button className="btn primary big" onClick={onOpenApi}>
                    ابتدا کلید API اضافه کن
                  </button>
                  <div className="hero-cta-note">
                    ۱۰۰+ ارائه‌دهنده رایگان و ۲۲ پولی (شامل ایرانی و Ollama Cloud) آماده است.
                  </div>
                </div>
              ) : (
                <div className="suggestions">
                  {SUGGESTIONS.map((s) => (
                    <button key={s.text} className="sugg" onClick={() => send(s.text)}>
                      <span className="sugg-icon">{s.icon}</span>
                      <span>{s.text}</span>
                    </button>
                  ))}
                </div>
              )}
              <div className="voice-teaser">
                <button type="button" className="voice-cta" onClick={toggleVoice}>
                  <MicIcon active={voiceOn} /> {voiceOn ? 'قطع میکروفون' : 'با صدا حرف بزن (فارسی و انگلیسی)'}
                </button>
              </div>
            </div>
          ) : (
            messages.map((m, i) =>
              m.role === 'user' ? (
                <div className="msg user" key={i}>
                  {m.content}
                </div>
              ) : (
                <div className="msg assistant" key={i}>
                  <div className="avatar">
                    <svg viewBox="0 0 24 24" width="17" height="17" fill="none">
                      <path
                        d="M21.5 3.2 2.8 10.6c-.9.4-.8 1.6.1 1.9l6.6 2.1 2.3 6.5c.3.9 1.5.9 1.9.1l8-17.1c.4-.8-.4-1.5-1.2-1.1Z"
                        fill="currentColor"
                      />
                    </svg>
                  </div>
                  <div className="bubble">
                    {m.route && (
                      <div className="msg-route">
                        <span
                          className={`tier t-${
                            m.route.score >= 90 ? 'S' : m.route.score >= 82 ? 'A' : m.route.score >= 72 ? 'B' : m.route.score >= 60 ? 'C' : 'D'
                          }`}
                        >
                          {m.route.score}
                        </span>
                        <span>
                          {m.route.provider} / <b>{m.route.model}</b>
                        </span>
                        {m.route.attempt > 1 && <span className="reroute">سوییچ خودکار #{m.route.attempt}</span>}
                      </div>
                    )}

                    {(m.notices || []).map((n, ni) => (
                      <div className={`notice ${n.kind}`} key={ni}>
                        <span>{n.kind === 'warn' ? '⚠️' : '⛔'}</span>
                        <span>{n.text}</span>
                      </div>
                    ))}

                    {(m.tools || [])
                      .filter((t) => !PLAN_TOOLS.has(t.name))
                      .map((t, ti) => (
                        <div className={`tool-card ${t.done ? 'done' : 'running'}`} key={ti}>
                          <div className="tool-head">
                            <span className="tool-dot" />
                            <span>{toolLabel(t.name)}</span>
                            <b>{t.name}</b>
                            <span className="tool-state">{t.done ? '✓' : '…'}</span>
                          </div>
                          {t.args && t.args !== '{}' && <div className="tool-args">{t.args}</div>}
                          {t.result && (
                            <>
                              <div className="tool-result">{t.result.replace(/\nVIEW: \S+/, '')}</div>
                              {(() => {
                                const view = /\/api\/workspace\/file\?path=[^\s"]+/.exec(t.result || '');
                                return view ? <img className="tool-img" src={view[0]} alt={t.name === 'draw_image' ? 'تصویر ساخته‌شده' : 'عکس صفحه'} /> : null;
                              })()}
                            </>
                          )}
                        </div>
                      ))}

                    {m.reasoning && (
                      <details className="reasoning">
                        <summary>مسیر فکر مدل</summary>
                        <div>{m.reasoning}</div>
                      </details>
                    )}

                    {m.content ? (
                      <RichText text={m.content} />
                    ) : m.streaming ? (
                      <div className="thinking">
                        {(m.tools || []).some((t) => t.done) ? 'در حال جمع‌بندی پاسخ' : 'در حال فکر کردن'}{' '}
                        <span className="dots">…</span>
                      </div>
                    ) : null}
                    {m.streaming && <span className="caret" />}

                    {m.content && !m.streaming && (
                      <div className="msg-actions">
                        <button type="button" className="mini-btn" onClick={() => copyMsg(m.content, i)}>
                          {copiedIdx === i ? 'کپی شد ✓' : 'کپی پاسخ'}
                        </button>
                      </div>
                    )}

                    {m.stats && (
                      <div className="msg-stats">
                        <span>⏱ {(m.stats.ms / 1000).toFixed(2)} ثانیه</span>
                        <span>⚡ {m.stats.tokPerSec} توکن/ثانیه</span>
                        <span>📝 {m.stats.chars} کاراکتر</span>
                      </div>
                    )}
                  </div>
                </div>
              )
            )
          )}
        </div>

        {filesOpen && (
          <aside className="files-panel">
            <div className="files-head">
              <b>فایل‌های کار</b>
              <div className="files-head-actions">
                <button type="button" className="mini-btn" onClick={refreshFiles} title="به‌روزرسانی">
                  ↻
                </button>
                <button type="button" className="mini-btn" onClick={() => setFilesOpen(false)} title="بستن">
                  ✕
                </button>
              </div>
            </div>
            <div className="files-note">فایل‌هایی که عامل در پوشه کاری می‌سازد یا تغییر می‌دهد.</div>
            {filesLoading && <div className="files-empty">در حال خواندن…</div>}
            {!filesLoading && !files.length && <div className="files-empty">هنوز فایلی ساخته نشده است.</div>}
            <div className="files-list">
              {files.map((f) => (
                <button type="button" className="file-row" key={f.path} onClick={() => openPreview(f)} title={f.path}>
                  <span className="file-icon">{f.kind === 'image' ? '🖼' : f.kind === 'audio' ? '🎧' : '📄'}</span>
                  <span className="file-meta">
                    <span className="file-name">{f.name}</span>
                    <span className="file-sub">{fmtBytes(f.size)}</span>
                  </span>
                </button>
              ))}
            </div>
          </aside>
        )}
      </div>

      {preview && (
        <div className="preview-overlay" onClick={() => setPreview(null)}>
          <div className="preview-box" onClick={(e) => e.stopPropagation()}>
            <div className="preview-head">
              <b>{preview.file.name}</b>
              <div className="files-head-actions">
                <a className="mini-btn" href={preview.file.url} target="_blank" rel="noreferrer">
                  باز کردن
                </a>
                <button type="button" className="mini-btn" onClick={() => setPreview(null)}>
                  ✕
                </button>
              </div>
            </div>
            {preview.file.kind === 'image' ? (
              <img className="preview-img" src={preview.file.url} alt={preview.file.name} />
            ) : (
              <pre className="preview-text">{preview.text}</pre>
            )}
          </div>
        </div>
      )}

      <div className="composer-wrap">
        {workingMsg && plan && (
          <div className="plan-card">
            <div className="plan-head">
              <span className="plan-spinner" />
              <b>در حال انجام کار</b>
              {currentRoute && (
                <span className="plan-route">
                  {currentRoute.provider} / {currentRoute.model}
                </span>
              )}
              <span className="plan-time">{elapsed.toFixed(1)} ثانیه</span>
              <button type="button" className="plan-stop" onClick={stopStream}>
                توقف
              </button>
            </div>
            {plan.parsed && (
              <div className="plan-steps">
                {plan.parsed.title && <div className="plan-title">{plan.parsed.title}</div>}
                {plan.parsed.steps.map((s, si) => {
                  const doneSteps = plan.steps.filter((t) => t.done).length;
                  const state = si < doneSteps ? 'done' : si === doneSteps ? 'active' : 'wait';
                  return (
                    <div className={`plan-step ${state}`} key={si}>
                      <span className="plan-mark">{state === 'done' ? '✓' : state === 'active' ? '●' : '○'}</span>
                      <span>{s}</span>
                    </div>
                  );
                })}
              </div>
            )}
            {plan.steps.length > 0 && (
              <div className="plan-now">
                {plan.steps
                  .slice(-3)
                  .map((t, ti) => (
                    <span className={`plan-chip ${t.done ? 'done' : 'running'}`} key={ti}>
                      {t.done ? '✓' : '…'} {toolLabel(t.name)}
                    </span>
                  ))}
              </div>
            )}
            {!plan.parsed && plan.steps.length === 0 && (
              <div className="plan-now">
                <span className="plan-chip running">… در حال برنامه‌ریزی و انتخاب مدل</span>
              </div>
            )}
          </div>
        )}

        <div className={`composer ${voiceOn ? 'rec' : ''}`}>
          {(voiceOn || voiceError) && (
            <div className="voice-bar">
              {voiceOn && (
                <>
                  <span className="rec-dot" />
                  <span className="wave" aria-hidden="true">
                    {[0, 1, 2, 3, 4].map((i) => (
                      <i key={i} style={{ height: `${4 + Math.round((level * 18 * (1 - Math.abs(2 - i) / 4)) + i * 1.5)}px` }} />
                    ))}
                  </span>
                  <span>{voiceStatus || 'گوش می‌دهم…'}</span>
                </>
              )}
              {voiceError && <span className="voice-err">{voiceError}</span>}
            </div>
          )}
          <textarea
            ref={textareaRef}
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              autoGrow();
            }}
            onKeyDown={handleKeyDown}
            placeholder="بگو چه کاری انجام بدم… (Enter ارسال، Shift+Enter خط جدید، Esc دوبار = توقف)"
            rows={1}
            dir="auto"
          />
          <div className="composer-row">
            <div className="composer-left">
              <button
                className={`icon-btn mic-btn ${voiceOn ? 'recording' : ''}`}
                onClick={toggleVoice}
                title={voiceOn ? 'قطع میکروفون' : 'حرف زدن: فارسی و انگلیسی همزمان'}
                type="button"
              >
                <MicIcon active={voiceOn} />
              </button>
              <span className="composer-note">
                {agent ? 'ابزارها فعال: وب، فایل، شل، موس و کیبورد' : 'فقط پاسخ متنی'} ·{' '}
                {lang === 'both' ? 'پاسخ دوزبانه' : lang === 'en' ? 'English answers' : 'پاسخ فارسی'}
              </span>
            </div>
            {streaming ? (
              <button className="icon-btn send-btn stop" onClick={stopStream} title="توقف" type="button">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                  <rect x="6" y="6" width="12" height="12" rx="2" />
                </svg>
              </button>
            ) : (
              <button
                className="icon-btn send-btn"
                onClick={() => send()}
                disabled={!input.trim()}
                title="ارسال"
                type="button"
              >
                <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
                  <path d="M3 20.5 22 12 3 3.5l3.2 7.2L14 12l-7.8 1.3L3 20.5Z" transform="scale(-1,1) translate(-24,0)" />
                </svg>
              </button>
            )}
          </div>
        </div>
        <div className="composer-hint">
          <span>پاسخ‌ها از مدل‌های واقعی API می‌آیند؛ مدل‌های بی‌جواب به انتهای صف می‌روند.</span>
          <span>پرواز • نسخه ۲.۰ • دسکتاپ</span>
        </div>
      </div>
    </div>
  );
}

function MicIcon({ active }: { active: boolean }) {
  return active ? (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" strokeLinecap="round" />
    </svg>
  );
}
