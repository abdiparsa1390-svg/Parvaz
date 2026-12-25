import { useEffect, useMemo, useRef, useState } from 'react';
import { ProviderView, RouterState } from '../api';
import { VoiceDictation } from '../voice';

type ToolEvent = { name: string; args?: string; result?: string; done: boolean };
type RouteInfo = { providerId: string; model: string };
type Notice = { text: string; kind: 'warn' | 'error' };
type Lang = 'fa' | 'en' | 'both';
type WorkspaceFile = { path: string; name: string; size: number; mtime: number; kind: string; url: string };

type ChatMsg = {
  role: 'user' | 'assistant';
  content: string;
  notices?: Notice[];
  tools?: ToolEvent[];
  route?: RouteInfo;
  streaming?: boolean;
};

type Chat = {
  id: string;
  title: string;
  updatedAt: number;
  messages: ChatMsg[];
};

type Props = {
  providers: ProviderView[];
  routerState: RouterState | null;
  configuredCount: number;
  onOpenApi: () => void;
  onRefresh: () => Promise<void>;
};

const SUGGESTIONS = [
  'پینت رو باز کن و یک اسب بکش',
  'از صفحه عکس بگیر',
  'یه فایل plan.txt بساز و برنامه هفته رو بنویس',
  '۲۴۷ ضربدر ۳۸ چند می‌شه؟',
];

const CHATS_KEY = 'parvaz.chats.v2';
const OLD_HISTORY_KEY = 'parvaz.history.v1';
const CHANNEL = 'parvaz-pill.v1';

const CONTROL_TOOLS = new Set([
  'mouse_move',
  'mouse_click',
  'mouse_scroll',
  'mouse_down',
  'mouse_up',
  'draw_path',
  'type_text',
  'key_press',
  'open_app',
  'computer_sequence',
  'draw_image',
]);

const LANG_OPTIONS: { id: Lang; label: string; title: string }[] = [
  { id: 'fa', label: 'فا', title: 'پاسخ فارسی' },
  { id: 'en', label: 'EN', title: 'English answers' },
  { id: 'both', label: 'فا+EN', title: 'پاسخ دوزبانه' },
];

const TOOL_LABELS: Record<string, string> = {
  plan: 'برنامه‌ریزی',
  get_time: 'گرفتن زمان',
  calculator: 'محاسبه',
  web_search: 'جستجوی وب',
  web_fetch: 'خواندن صفحه',
  open_url: 'باز کردن لینک',
  list_files: 'دیدن فایل‌ها',
  read_file: 'خواندن فایل',
  write_file: 'نوشتن فایل',
  run_command: 'اجرای فرمان',
  draw_image: 'ساخت تصویر',
  screenshot: 'گرفتن عکس صفحه',
  mouse_position: 'گرفتن موقعیت موس',
  mouse_move: 'حرکت موس',
  mouse_click: 'کلیک موس',
  mouse_scroll: 'اسکرول',
  mouse_down: 'فشردن موس',
  mouse_up: 'رها کردن موس',
  draw_path: 'نقاشی با موس',
  type_text: 'تایپ متن',
  key_press: 'زدن کلید',
  open_app: 'اجرای برنامه',
  computer_sequence: 'کنترل کامپیوتر',
  delay: 'مکث',
};

function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function cleanMessages(arr: any): ChatMsg[] {
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((m: any) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-80)
    .map((m: any) => {
      const out: ChatMsg = { role: m.role, content: m.content, streaming: false };
      if (m.route && m.route.model) out.route = { providerId: String(m.route.providerId || ''), model: String(m.route.model) };
      if (Array.isArray(m.tools)) out.tools = m.tools.map((t: any) => ({ name: String(t.name || ''), args: t.args, result: t.result, done: !!t.done }));
      if (Array.isArray(m.notices)) out.notices = m.notices.filter((n: any) => n && n.kind === 'error').map((n: any) => ({ text: String(n.text || ''), kind: 'error' as const }));
      return out;
    });
}

function titleFrom(text: string) {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 34 ? t.slice(0, 34) + '…' : t || 'گفتگوی جدید';
}

function loadChats(): Chat[] {
  try {
    const raw = window.localStorage.getItem(CHATS_KEY);
    if (raw) {
      const j = JSON.parse(raw);
      if (j && Array.isArray(j.chats) && j.chats.length) {
        const chats: Chat[] = j.chats.slice(0, 40).map((c: any) => ({
          id: String(c.id || newId()),
          title: String(c.title || 'گفتگو'),
          updatedAt: Number(c.updatedAt) || Date.now(),
          messages: cleanMessages(c.messages),
        }));
        return chats;
      }
    }
    const old = window.localStorage.getItem(OLD_HISTORY_KEY);
    if (old) {
      const arr = JSON.parse(old);
      const msgs = cleanMessages(arr);
      if (msgs.length) {
        const firstUser = msgs.find((m) => m.role === 'user');
        return [{ id: newId(), title: firstUser ? titleFrom(firstUser.content) : 'گفتگو', updatedAt: Date.now(), messages: msgs }];
      }
    }
  } catch {}
  return [{ id: newId(), title: 'گفتگوی جدید', updatedAt: Date.now(), messages: [] }];
}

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
          <pre className="code2" key={i}>
            <code>{part.replace(/^[a-zA-Z0-9_+-]*\n/, '')}</code>
          </pre>
        ) : (
          <div className="text2" key={i} dangerouslySetInnerHTML={{ __html: renderInline(part) }} />
        )
      )}
    </>
  );
}

function toolLabel(name: string) {
  return TOOL_LABELS[name] || name;
}

function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function msgImages(m: ChatMsg): string[] {
  const out: string[] = [];
  for (const t of m.tools || []) {
    const view = /\/api\/workspace\/file\?path=[^\s"]+/.exec(t.result || '');
    if (view && !out.includes(view[0])) out.push(view[0]);
  }
  return out;
}

function MicIcon({ active, size = 16 }: { active: boolean; size?: number }) {
  return active ? (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor">
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.9">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" strokeLinecap="round" />
    </svg>
  );
}

export default function Workspace({ providers, routerState, configuredCount, onOpenApi, onRefresh }: Props) {
  const initialChats = useMemo(() => loadChats(), []);
  const [chats, setChats] = useState<Chat[]>(initialChats);
  const [activeId, setActiveId] = useState<string>(initialChats[0].id);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [agent, setAgent] = useState(true);
  const [selectedModel, setSelectedModel] = useState('auto');
  const [currentRoute, setCurrentRoute] = useState<RouteInfo | null>(null);
  const [lang, setLangState] = useState<Lang>(loadLang);

  const [voiceOn, setVoiceOn] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState('');
  const [voiceError, setVoiceError] = useState('');
  const [level, setLevel] = useState(0);
  const dictationRef = useRef<VoiceDictation | null>(null);

  const [filesOpen, setFilesOpen] = useState(false);
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [preview, setPreview] = useState<{ file: WorkspaceFile; text: string } | null>(null);

  const listRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const streamingRef = useRef(false);
  const sendRef = useRef<(text?: string, fromVoice?: boolean) => void>(() => {});
  const toggleVoiceRef = useRef<() => void>(() => {});
  const channelRef = useRef<BroadcastChannel | null>(null);
  const runningToolRef = useRef<string>('');

  const activeChat = chats.find((c) => c.id === activeId) || chats[0];
  const messages = activeChat?.messages || [];
  const configuredProviders = useMemo(() => providers.filter((p) => p.configured), [providers]);
  const hasProvider = configuredCount > 0 || configuredProviders.length > 0;

  const lastMsg = messages.length ? messages[messages.length - 1] : null;
  const workingMsg = streaming && lastMsg?.role === 'assistant' ? lastMsg : null;
  const runningTool = workingMsg ? (workingMsg.tools || []).slice().reverse().find((t) => !t.done) : null;

  const statusText = useMemo(() => {
    if (streaming) {
      const rt = runningTool?.name || runningToolRef.current;
      if (rt) return `${toolLabel(rt)}…`;
      if (currentRoute) return `در حال فکر کردن با ${currentRoute.model}…`;
      return 'در حال آماده‌سازی…';
    }
    if (voiceOn) return voiceError || voiceStatus || 'گوش می‌دهم…';
    return voiceError || 'آماده‌ام';
  }, [streaming, runningTool, currentRoute, voiceOn, voiceStatus, voiceError]);

  const controlActive = !!runningTool && CONTROL_TOOLS.has(runningTool.name);

  useEffect(() => {
    streamingRef.current = streaming;
  }, [streaming]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, streaming]);

  // Persist chats after streaming ends.
  useEffect(() => {
    if (streaming) return;
    try {
      const clean = chats.slice(0, 40).map((c) => ({
        ...c,
        messages: c.messages.slice(-80).map((m) => {
          const copy: any = { ...m };
          delete copy.streaming;
          return copy;
        }),
      }));
      window.localStorage.setItem(CHATS_KEY, JSON.stringify({ chats: clean }));
    } catch {}
  }, [chats, streaming]);

  useEffect(() => {
    const t = window.setInterval(() => {
      if (dictationRef.current?.running) return;
      onRefresh();
    }, 30000);
    return () => window.clearInterval(t);
  }, [onRefresh]);

  // Double Esc stops the running task; Ctrl+K focuses the input.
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

  // ---------------- Pill window status channel ----------------
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(CHANNEL);
    channelRef.current = ch;
    ch.onmessage = (ev) => {
      const d = ev.data;
      if (d?.type === 'toggle-voice') toggleVoiceRef.current();
    };
    return () => {
      ch.close();
      channelRef.current = null;
    };
  }, []);

  useEffect(() => {
    const ch = channelRef.current;
    if (!ch) return;
    ch.postMessage({
      type: 'state',
      state: { listening: voiceOn, busy: streaming, status: statusText, control: controlActive, level },
    });
  }, [voiceOn, streaming, statusText, controlActive, level]);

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
    ta.style.height = Math.min(170, Math.max(44, ta.scrollHeight)) + 'px';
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

  const stopStream = () => {
    abortRef.current?.abort();
  };

  const setLang = (next: Lang) => {
    setLangState(next);
    try {
      window.localStorage.setItem('parvaz.lang', next);
    } catch {}
  };

  const newChat = () => {
    if (streaming) abortRef.current?.abort();
    setInput('');
    setCurrentRoute(null);
    if (activeChat && activeChat.messages.length === 0) {
      window.setTimeout(() => textareaRef.current?.focus(), 30);
      return;
    }
    const c: Chat = { id: newId(), title: 'گفتگوی جدید', updatedAt: Date.now(), messages: [] };
    setChats((prev) => [c, ...prev.filter((x) => x.messages.length > 0)].slice(0, 40));
    setActiveId(c.id);
    window.setTimeout(() => textareaRef.current?.focus(), 30);
  };

  const selectChat = (id: string) => {
    if (id === activeId) return;
    if (streaming) abortRef.current?.abort();
    setActiveId(id);
    setCurrentRoute(null);
  };

  const deleteChat = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (streaming && id === activeId) abortRef.current?.abort();
    setChats((prev) => {
      const rest = prev.filter((c) => c.id !== id);
      if (!rest.length) {
        const fresh: Chat = { id: newId(), title: 'گفتگوی جدید', updatedAt: Date.now(), messages: [] };
        setActiveId(fresh.id);
        return [fresh];
      }
      if (id === activeId) setActiveId(rest[0].id);
      return rest;
    });
  };

  const patchChat = (chatId: string, fn: (m: ChatMsg) => ChatMsg) => {
    setChats((prev) =>
      prev.map((c) => {
        if (c.id !== chatId) return c;
        const msgs = c.messages;
        if (!msgs.length) return c;
        const idx = msgs.length - 1;
        if (msgs[idx].role !== 'assistant') return c;
        const copy = [...msgs];
        copy[idx] = fn(msgs[idx]);
        return { ...c, messages: copy };
      })
    );
  };

  const send = async (overrideText?: string, fromVoice = false) => {
    const text = (overrideText ?? input).trim();
    if (!text || streamingRef.current) return;
    if (!hasProvider) {
      onOpenApi();
      return;
    }
    const chatId = activeChat.id;
    const baseMessages = activeChat.messages;
    const history = [...baseMessages, { role: 'user' as const, content: text }]
      .filter((m) => m.role === 'user' || m.content.trim())
      .map((m) => ({ role: m.role, content: m.content }));

    const userMsg: ChatMsg = { role: 'user', content: text };
    const placeholder: ChatMsg = { role: 'assistant', content: '', notices: [], tools: [], streaming: true };
    setChats((prev) =>
      prev.map((c) =>
        c.id === chatId
          ? {
              ...c,
              title: c.messages.some((m) => m.role === 'user') ? c.title : titleFrom(text),
              updatedAt: Date.now(),
              messages: [...c.messages, userMsg, placeholder],
            }
          : c
      )
    );
    if (!fromVoice) setInput('');
    setStreaming(true);
    streamingRef.current = true;
    setCurrentRoute(null);
    runningToolRef.current = '';
    if (fromVoice) setVoiceError('');
    window.setTimeout(autoGrow, 0);

    const started = performance.now();
    const ac = new AbortController();
    abortRef.current = ac;

    const handleEvent = (e: any) => {
      if (!e || !e.type) return;
      switch (e.type) {
        case 'route': {
          const route: RouteInfo = { providerId: e.providerId, model: e.model };
          setCurrentRoute(route);
          patchChat(chatId, (m) => ({
            ...m,
            route,
            // New model step: drop intermediate narration; only the final answer stays.
            content: (m.tools || []).length ? '' : m.content,
          }));
          break;
        }
        case 'delta':
          patchChat(chatId, (m) => ({ ...m, content: m.content + e.text }));
          break;
        case 'reset':
          patchChat(chatId, (m) => ({ ...m, content: '' }));
          break;
        case 'tool_start':
          runningToolRef.current = String(e.name || '');
          patchChat(chatId, (m) => ({
            ...m,
            content: '',
            tools: [...(m.tools || []), { name: String(e.name || ''), args: e.args, done: false }],
          }));
          break;
        case 'tool_result':
          runningToolRef.current = '';
          patchChat(chatId, (m) => {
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
          runningToolRef.current = '';
          patchChat(chatId, (m) => ({
            ...m,
            notices: [...(m.notices || []), { kind: 'error', text: String(e.message || 'خطای نامشخص') }],
          }));
          break;
        case 'done':
          runningToolRef.current = '';
          patchChat(chatId, (m) => ({
            ...m,
            streaming: false,
            route:
              e.model
                ? { providerId: e.providerId || '', model: e.model }
                : m.route,
          }));
          setStreaming(false);
          streamingRef.current = false;
          break;
        case 'end':
          setStreaming(false);
          streamingRef.current = false;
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
      void started;
    } catch (err: any) {
      const aborted = err?.name === 'AbortError';
      patchChat(chatId, (m) => ({
        ...m,
        streaming: false,
        notices: [
          ...(m.notices || []),
          { kind: 'error', text: aborted ? 'متوقف شد.' : String(err?.message || err) },
        ],
      }));
    } finally {
      setStreaming(false);
      streamingRef.current = false;
      setCurrentRoute(null);
      runningToolRef.current = '';
      abortRef.current = null;
      onRefresh();
      if (filesOpen) refreshFiles();
    }
  };
  sendRef.current = send;

  // ---------------- Voice dictation: instant command execution ----------------
  const startVoice = async () => {
    setVoiceError('');
    if (!dictationRef.current) dictationRef.current = new VoiceDictation();
    await dictationRef.current.start({
      onLevel: (v) => setLevel(v),
      onStatus: (s) => setVoiceStatus(s),
      onText: (t) => {
        const clean = String(t || '').trim();
        if (!clean) return;
        setVoiceError('');
        if (streamingRef.current) {
          insertText(clean);
        } else {
          sendRef.current(clean, true);
        }
      },
      onError: (msg) => setVoiceError(msg),
    });
    setVoiceOn(!!dictationRef.current.running);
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
  toggleVoiceRef.current = toggleVoice;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!streaming) send();
    }
  };

  const cooldownCount = routerState?.cooldowns?.length || 0;

  return (
    <div className="shell">
      <aside className="rail2">
        <div className="brand2">
          <div className="logo2">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none">
              <path
                d="M21.5 3.2 2.8 10.6c-.9.4-.8 1.6.1 1.9l6.6 2.1 2.3 6.5c.3.9 1.5.9 1.9.1l8-17.1c.4-.8-.4-1.5-1.2-1.1Z"
                fill="currentColor"
              />
            </svg>
          </div>
          <div className="brand2-name">پرواز</div>
        </div>

        <button type="button" className="newchat" onClick={newChat}>
          <span>+</span> گفتگوی جدید
        </button>

        <div className="chatlist">
          {chats.map((c) => (
            <div
              key={c.id}
              className={`chatrow ${c.id === activeId ? 'active' : ''}`}
              onClick={() => selectChat(c.id)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter') selectChat(c.id);
              }}
            >
              <span className="chatrow-title">{c.title}</span>
              <button
                type="button"
                className="chatrow-del"
                title="حذف گفتگو"
                onClick={(e) => deleteChat(c.id, e)}
              >
                ×
              </button>
            </div>
          ))}
        </div>

        <div className="rail2-foot">
          <button type="button" className="rail2-btn" onClick={onOpenApi}>
            مرکز API
          </button>
          <div className="rail2-meta">
            <span className={`dot2 ${hasProvider ? 'on' : ''}`} />
            {hasProvider ? `${configuredProviders.length || configuredCount} سرویس فعال` : 'کلیدی اضافه نشده'}
            {cooldownCount > 0 && <span className="muted2"> · {cooldownCount} در محدودیت</span>}
          </div>
        </div>
      </aside>

      <main className="stage">
        <header className="topbar">
          <select
            className="model-select2"
            value={selectedModel}
            onChange={(e) => setSelectedModel(e.target.value)}
            title="مدل پاسخ‌دهنده"
          >
            <option value="auto">خودکار</option>
            {configuredProviders.map((p) => (
              <optgroup key={p.id} label={p.fa}>
                {[...p.models]
                  .filter((m) => m.chat)
                  .sort((a, b) => Number(b.recommended) - Number(a.recommended) || b.score - a.score)
                  .slice(0, 60)
                  .map((m) => (
                    <option key={m.id} value={`${p.id}::${m.id}`}>
                      {m.recommended ? '★ ' : ''}
                      {m.id}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>

          <div className="seg2" role="group" aria-label="زبان پاسخ">
            {LANG_OPTIONS.map((o) => (
              <button
                key={o.id}
                type="button"
                title={o.title}
                className={`seg2-btn ${lang === o.id ? 'active' : ''}`}
                onClick={() => setLang(o.id)}
              >
                {o.label}
              </button>
            ))}
          </div>

          <button type="button" className={`ghost2 ${filesOpen ? 'on' : ''}`} onClick={toggleFiles} title="فایل‌های کار">
            فایل‌ها
          </button>

          <label className="switch2" title="اجازه اجرای ابزارها: موس، کیبورد، فایل، وب">
            <input type="checkbox" checked={agent} onChange={(e) => setAgent(e.target.checked)} />
            <span className="slider2" />
            <span>عامل</span>
          </label>
        </header>

        <div className="stage-body">
          <div className="chatarea" ref={listRef}>
            {messages.length === 0 ? (
              <div className="hero2">
                <div className="hero2-logo">
                  <svg viewBox="0 0 24 24" width="28" height="28" fill="none">
                    <path
                      d="M21.5 3.2 2.8 10.6c-.9.4-.8 1.6.1 1.9l6.6 2.1 2.3 6.5c.3.9 1.5.9 1.9.1l8-17.1c.4-.8-.4-1.5-1.2-1.1Z"
                      fill="currentColor"
                    />
                  </svg>
                </div>
                <h1>چه کاری انجام بدم؟</h1>
                {!hasProvider ? (
                  <button type="button" className="primary2" onClick={onOpenApi}>
                    افزودن کلید API
                  </button>
                ) : (
                  <div className="sugg2">
                    {SUGGESTIONS.map((s) => (
                      <button key={s} type="button" className="sugg2-chip" onClick={() => send(s)}>
                        {s}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              messages.map((m, i) =>
                m.role === 'user' ? (
                  <div className="row2 user" key={i}>
                    <div className="bubble2 user">{m.content}</div>
                  </div>
                ) : (
                  <div className="row2 assistant" key={i}>
                    <div className="bubble2 assistant">
                      {m.route?.model && <div className="m-model">{m.route.model}</div>}
                      {(m.notices || []).map((n, ni) => (
                        <div className="notice2" key={ni}>
                          {n.text}
                        </div>
                      ))}
                      {msgImages(m).length > 0 && (
                        <div className="m-images">
                          {msgImages(m).map((src) => (
                            <a key={src} href={src} target="_blank" rel="noreferrer">
                              <img className="m-img" src={src} alt="نتیجه" />
                            </a>
                          ))}
                        </div>
                      )}
                      {m.content ? (
                        <RichText text={m.content} />
                      ) : m.streaming ? (
                        <span className="dots2">…</span>
                      ) : null}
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
              <div className="files-note">فایل‌هایی که عامل می‌سازد یا تغییر می‌دهد.</div>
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

        <div className="composer2-wrap">
          <div className="composer2">
            <textarea
              ref={textareaRef}
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                autoGrow();
              }}
              onKeyDown={handleKeyDown}
              placeholder="بگو یا تایپ کن…"
              rows={1}
              dir={input ? 'auto' : 'rtl'}
            />
            {streaming ? (
              <button type="button" className="send2 stop" onClick={stopStream} title="توقف">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
                  <rect x="6" y="6" width="12" height="12" rx="2" />
                </svg>
              </button>
            ) : (
              <button type="button" className="send2" onClick={() => send()} disabled={!input.trim()} title="ارسال">
                <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor">
                  <path d="M3 20.5 22 12 3 3.5l3.2 7.2L14 12l-7.8 1.3L3 20.5Z" transform="scale(-1,1) translate(-24,0)" />
                </svg>
              </button>
            )}
          </div>

          <div className={`statusbar2 ${streaming || voiceOn ? 'active' : ''}`}>
            <span className={`sdot ${streaming || voiceOn ? 'live' : ''}`} />
            <span className="stext">{statusText}</span>
            {voiceOn && (
              <span className="swave" aria-hidden="true">
                {[0, 1, 2, 3, 4].map((i) => (
                  <i key={i} style={{ height: `${4 + Math.round(level * 16 * (1 - Math.abs(2 - i) / 4) + i * 1.2)}px` }} />
                ))}
              </span>
            )}
            <span className="sgrow" />
            {streaming && (
              <button type="button" className="mini-link" onClick={stopStream}>
                توقف
              </button>
            )}
            <button
              type="button"
              className={`smic ${voiceOn ? 'rec' : ''}`}
              onClick={toggleVoice}
              title={voiceOn ? 'قطع میکروفون' : 'گوش دادن: فارسی و انگلیسی، اجرای فوری'}
            >
              <MicIcon active={voiceOn} size={15} />
              <span>{voiceOn ? 'گوش می‌دهم' : 'گوش بده'}</span>
            </button>
          </div>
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
      </main>
    </div>
  );
}
