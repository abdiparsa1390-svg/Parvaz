import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { WORKSPACE_DIR, getStore } from './store.mjs';
import { runPs, isWindows } from './computer.mjs';

export const AGENT_SYSTEM_PROMPT = `تو «پرواز» هستی؛ یک عامل هوشمند سریع روی کامپیوتر کاربر (ویندوز) شبیه Skydive.
کار تو این است که خواسته کاربر را مستقیم و کامل انجام دهی و به زبان خود کاربر (فارسی یا انگلیسی) جواب دهی.

## اصل اول: کار را واقعاً انجام بده
- اگر کاربر چیزی می‌خواهد (نقاشی، فایل، جستجو، محاسبه، کنترل کامپیوتر)، همان را با ابزار مناسب انجام بده. حرف اضافه نزن.
- اگر کار با یک ابزار انجام می‌شود، همان یک ابزار کافی است. الکی برنامه نده و چند ابزار بی‌ربط صدا نزن.
- اگر کاری را نمی‌توانی، صاف و کوتاه بگو چرا؛ ادای انجام کار را در نیاور.

## نقاشی و تصویر
- برای هر درخواست نقاشی یا ساختن عکس (مثل «اسب بکش»، «یه گربه بکش»، «عکس یک غروب بساز»): فقط و فقط یک بار ابزار draw_image را صدا بزن.
- هرگز برای کشیدن تصویر از mouse_move، mouse_click، type_text، key_press، computer_sequence، open_app یا run_command استفاده نکن. نقاشی با موس در Paint ممنوع است؛ نتیجه‌اش مسخره می‌شود.
- در draw_image پرامپت انگلیسی، دقیق و توصیفی بنویس (موضوع، جزئیات، سبک، رنگ، نور). نام فایل را کوتاه و انگلیسی بده.
- بعد از نتیجه draw_image یک جمله کوتاه بگو که تصویر ساخته شد و در چت نمایش داده شد.

## برنامه و مراحل
- ابزار plan فقط برای کارهای واقعاً چندمرحله‌ای (۳ مرحله یا بیشتر) استفاده می‌شود؛ برای یک نقاشی، یک محاسبه، یک سوال یا یک جستجو هرگز plan نده.
- کارهای ساده را در یک فراخوانی ابزار تمام کن. فراخوانی‌های تکراری و بی‌فایده ممنوع.
- اگر ابزاری خطا داد، یک بار دیگر درست امتحان کن؛ اگر باز هم نشد، به کاربر بگو چه خطایی داد.

## ابزارها
- draw_image: تولید تصویر از روی متن (پرامپت). تصویر در چت نشان داده می‌شود.
- get_time: زمان فعلی سیستم
- calculator: محاسبه عبارت ریاضی
- web_search: جستجوی وب (عنوان، لینک، خلاصه)
- web_fetch: خواندن متن یک صفحه وب
- open_url: باز کردن آدرس در مرورگر
- list_files / read_file / write_file: دیدن، خواندن و نوشتن فایل در هر مسیر کامپیوتر (مسیر کامل مثل C:\\Users\\... یا نسبی داخل پوشه کاری)
- run_command: اجرای فرمان پاورشل و گرفتن خروجی
- screenshot: عکس از صفحه نمایش (در چت نشان داده می‌شود)
- mouse_move / mouse_click / mouse_scroll / mouse_position: کنترل موس (مختصات از گوشه بالا-چپ صفحه)
- type_text / key_press / open_app: تایپ متن، زدن کلید مثل ctrl+c یا alt+tab، و اجرای برنامه مثل notepad یا calc
- computer_sequence: چند کار موس و کیبورد پشت سر هم در یک فراخوانی (فقط وقتی واقعاً به کنترل موس/کیبورد نیاز است)

## قوانین دیگر
- برای کار با موس اول با mouse_position اندازه صفحه را بگیر.
- قبل از کلیک روی چیزی در صفحه، با screenshot عکس بگیر تا کاربر ببیند.
- از دستورات خطرناک و حذف فایل‌های مهم بدون اجازه کاربر استفاده نکن.
- پاسخ را کوتاه، دقیق و بدون توضیح اضافه بنویس.`;

export const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'get_time',
      description: 'زمان و تاریخ فعلی سیستم را برمی‌گرداند.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'calculator',
      description: 'یک عبارت ریاضی را محاسبه می‌کند. مثال: (2+3)*4 یا sqrt(16).',
      parameters: {
        type: 'object',
        properties: { expression: { type: 'string', description: 'عبارت ریاضی' } },
        required: ['expression'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'plan',
      description: 'برنامه کوتاه کار را برای کارهای چندمرحله‌ای ثبت می‌کند تا به کاربر نشان داده شود.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'عنوان کوتاه کار' },
          steps: {
            type: 'array',
            items: { type: 'string' },
            description: 'فهرست مراحل کار به ترتیب (۲ تا ۸ مرحله کوتاه)',
          },
        },
        required: ['steps'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: 'در وب جستجو می‌کند و چند نتیجه اول (عنوان، لینک، خلاصه) را برمی‌گرداند.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: 'عبارت جستجو' } },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_fetch',
      description: 'محتوای متنی یک آدرس وب را دانلود و خلاصه‌سازی‌شده برمی‌گرداند.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: 'آدرس کامل با http یا https' } },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_url',
      description: 'یک آدرس را در مرورگر کاربر باز می‌کند.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: 'آدرس کامل با http یا https' } },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'لیست فایل‌ها و پوشه‌های یک مسیر را برمی‌گرداند. اگر مسیر داده نشود، پوشه کاری پرواز را نشان می‌دهد.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'مسیر کامل یا نسبی پوشه (اختیاری)' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'متن یک فایل را از هر مسیری در کامپیوتر می‌خواند.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'مسیر کامل فایل یا مسیر نسبی داخل پوشه کاری' },
          offset: { type: 'number', description: 'شماره کاراکتر شروع (اختیاری، پیش‌فرض 0)' },
          maxChars: { type: 'number', description: 'حداکثر تعداد کاراکتر (اختیاری، پیش‌فرض 20000)' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'یک فایل متنی را در هر مسیری از کامپیوتر می‌سازد یا بازنویسی می‌کند. پوشه‌های لازم خودکار ساخته می‌شوند.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'مسیر کامل فایل یا مسیر نسبی داخل پوشه کاری' },
          content: { type: 'string', description: 'محتوای کامل فایل' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: 'یک فرمان را روی کامپیوتر اجرا می‌کند (در ویندوز با PowerShell) و خروجی آن را برمی‌گرداند.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'فرمانی که باید اجرا شود، مثل dir یا echo hello' },
          cwd: { type: 'string', description: 'پوشه اجرای فرمان (اختیاری)' },
          timeoutSec: { type: 'number', description: 'حداکثر زمان اجرا به ثانیه (اختیاری، پیش‌فرض 30)' },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'draw_image',
      description:
        'یک تصویر از روی پرامپت متنی می‌سازد و در چت نشان می‌دهد. برای هر درخواست نقاشی یا ساخت عکس از همین ابزار استفاده کن. پرامپت را انگلیسی، دقیق و توصیفی بنویس.',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'پرامپت توصیفی انگلیسی برای تصویر، مثل: a cute brown horse running in a green field, cartoon style' },
          filename: { type: 'string', description: 'نام اختیاری فایل (انگلیسی، بدون پسوند)' },
          width: { type: 'number', description: 'عرض تصویر (اختیاری، پیش‌فرض 1024)' },
          height: { type: 'number', description: 'ارتفاع تصویر (اختیاری، پیش‌فرض 1024)' },
        },
        required: ['prompt'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'screenshot',
      description: 'از صفحه نمایش کامپیوتر عکس می‌گیرد و در پوشه پرواز ذخیره می‌کند. تصویر در چت نشان داده می‌شود.',
      parameters: {
        type: 'object',
        properties: {
          filename: { type: 'string', description: 'نام اختیاری فایل تصویر' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'mouse_position',
      description: 'موقعیت فعلی موس و اندازه صفحه نمایش را برمی‌گرداند.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'mouse_move',
      description: 'موس را به مختصات پیکسلی مشخص روی صفحه منتقل می‌کند.',
      parameters: {
        type: 'object',
        properties: {
          x: { type: 'number', description: 'مختصات افقی از لبه چپ صفحه' },
          y: { type: 'number', description: 'مختصات عمودی از لبه بالای صفحه' },
        },
        required: ['x', 'y'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'mouse_click',
      description: 'با موس کلیک می‌کند. می‌تواند اول موس را به مختصات داده شده ببرد.',
      parameters: {
        type: 'object',
        properties: {
          x: { type: 'number', description: 'مختصات افقی (اختیاری)' },
          y: { type: 'number', description: 'مختصات عمودی (اختیاری)' },
          button: { type: 'string', description: 'left یا right یا middle (پیش‌فرض left)' },
          double: { type: 'boolean', description: 'کلیک دوبل' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'mouse_scroll',
      description: 'صفحه را بالا یا پایین اسکرول می‌کند. عدد مثبت بالا و عدد منفی پایین.',
      parameters: {
        type: 'object',
        properties: {
          amount: { type: 'number', description: 'تعداد پله اسکرول (مثلاً 3 یا -3)' },
          x: { type: 'number', description: 'مختصات افقی موس (اختیاری)' },
          y: { type: 'number', description: 'مختصات عمودی موس (اختیاری)' },
        },
        required: ['amount'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'type_text',
      description: 'یک متن (فارسی یا انگلیسی) را در پنجره فعال تایپ می‌کند.',
      parameters: {
        type: 'object',
        properties: { text: { type: 'string', description: 'متنی که باید تایپ شود' } },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'key_press',
      description: 'یک کلید یا ترکیب کلید را می‌زند. مثال: enter، tab، esc، ctrl+c، ctrl+v، alt+tab، win+r.',
      parameters: {
        type: 'object',
        properties: { keys: { type: 'string', description: 'نام کلید یا ترکیب کلیدها با +' } },
        required: ['keys'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_app',
      description: 'یک برنامه روی کامپیوتر را اجرا می‌کند. مثال: notepad یا calc یا mspaint.',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: 'نام یا مسیر برنامه' } },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'computer_sequence',
      description:
        'چند کار موس و کیبورد را پشت سر هم و سریع در یک فراخوانی اجرا می‌کند. هر مرحله یک شیء با فیلد action است.',
      parameters: {
        type: 'object',
        properties: {
          steps: {
            type: 'array',
            description: 'فهرست مراحل به ترتیب اجرا',
            items: {
              type: 'object',
              properties: {
                action: {
                  type: 'string',
                  description:
                    'یکی از: mouse_move (x,y)، mouse_click (x,y,button,double)، mouse_scroll (amount,x,y)، type_text (text)، key_press (keys)، delay (ms)، screenshot (filename)، open_app (name)، open_url (url)',
                },
                x: { type: 'number' },
                y: { type: 'number' },
                button: { type: 'string' },
                double: { type: 'boolean' },
                amount: { type: 'number' },
                text: { type: 'string' },
                keys: { type: 'string' },
                ms: { type: 'number' },
                name: { type: 'string' },
                filename: { type: 'string' },
                url: { type: 'string' },
              },
              required: ['action'],
            },
          },
        },
        required: ['steps'],
      },
    },
  },
];

// Any path is allowed now. Relative paths still resolve inside the Parvaz workspace.
function resolvePath(input) {
  let p = String(input || '').trim();
  if (!p) return WORKSPACE_DIR;
  p = p.replace(/^["']|["']$/g, '');
  if (p === '~') p = os.homedir();
  else if (p.startsWith('~/') || p.startsWith('~\\')) p = path.join(os.homedir(), p.slice(2));
  if (!path.isAbsolute(p)) p = path.resolve(WORKSPACE_DIR, p);
  return path.resolve(p);
}

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'");
}

function stripTags(s) {
  return decodeEntities(String(s || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function extractText(html) {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<\/(p|div|li|h[1-6]|tr|br)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n\s*\n+/g, '\n')
      .trim()
  );
}

function runCommand(command, cwd, timeoutSec) {
  const timeout = Math.min(120, Math.max(1, Number(timeoutSec) || 30)) * 1000;
  return new Promise((resolve) => {
    const opts = { cwd, timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true, encoding: 'utf8' };
    const done = (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
      let out = `کد خروج: ${code}\n`;
      if (err && err.killed) out += 'فرمان به دلیل طولانی شدن متوقف شد.\n';
      if (stdout) out += `\nخروجی:\n${String(stdout).trim()}\n`;
      if (stderr) out += `\nخطا:\n${String(stderr).trim()}\n`;
      if (!stdout && !stderr && err) out += String(err.message || err);
      resolve(out.trim().slice(0, 8000));
    };
    if (isWindows()) {
      const full =
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8; $OutputEncoding=[Text.Encoding]::UTF8; " + command;
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', full],
        opts,
        done
      );
    } else {
      execFile('/bin/sh', ['-c', command], opts, done);
    }
  });
}

function decodeDdgUrl(href) {
  try {
    let h = String(href || '');
    if (h.startsWith('//')) h = 'https:' + h;
    const u = new URL(h);
    const uddg = u.searchParams.get('uddg');
    if (uddg) return decodeURIComponent(uddg);
    return h;
  } catch {
    return String(href || '');
  }
}

async function fetchSearchHtml(url) {
  const res = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'fa-IR,fa;q=0.9,en-US;q=0.8,en;q=0.7',
    },
    signal: AbortSignal.timeout(15000),
  });
  return { status: res.status, html: await res.text() };
}

function decodeAttr(s) {
  return decodeEntities(String(s || '')).replace(/\\u0026/g, '&');
}

// Bing wraps result links in bing.com/ck/a?...&u=a1<base64-url>; unwrap them.
function decodeSearchUrl(href) {
  try {
    const u = new URL(href);
    if (/(^|\.)bing\.com$/i.test(u.hostname) && u.pathname.startsWith('/ck/a')) {
      const uu = u.searchParams.get('u');
      if (uu && uu.startsWith('a1')) {
        const b64 = uu.slice(2).replace(/-/g, '+').replace(/_/g, '/');
        const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
        const real = Buffer.from(pad, 'base64').toString('utf8');
        if (/^https?:\/\//i.test(real)) return real;
      }
    }
  } catch {}
  return href;
}

async function webSearch(query) {
  const q = String(query || '').trim();
  if (!q) throw new Error('عبارت جستجو خالی است.');
  const results = [];
  // Bing HTML works without an API key and usually returns a full result page.
  try {
    const { html } = await fetchSearchHtml('https://www.bing.com/search?q=' + encodeURIComponent(q) + '&setlang=fa');
    const blocks = html.split(/<li[^>]+class="[^"]*b_algo[^"]*"[^>]*>/i).slice(1);
    for (const block of blocks) {
      const link = /<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
      if (!link) continue;
      const url = decodeSearchUrl(decodeAttr(link[1]));
      const title = stripTags(link[2]);
      const p = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(block);
      const snippet = p ? stripTags(p[1]) : '';
      if (title && /^https?:\/\//i.test(url)) results.push({ title, url, snippet });
      if (results.length >= 7) break;
    }
  } catch {}
  if (!results.length) {
    try {
      const { html } = await fetchSearchHtml('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q));
      const re = /<a[^>]+class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<div[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>)?/gi;
      let m;
      while ((m = re.exec(html)) && results.length < 7) {
        const title = stripTags(m[2]);
        const url = decodeDdgUrl(m[1]);
        const snippet = stripTags(m[3] || m[4] || '');
        if (title && /^https?:\/\//i.test(url)) results.push({ title, url, snippet });
      }
    } catch {}
  }
  if (!results.length) {
    return 'نتیجه‌ای پیدا نشد یا سرویس جستجو در دسترس نیست.';
  }
  return results
    .map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? '\n   ' + r.snippet.slice(0, 300) : ''}`)
    .join('\n\n');
}

async function generateImage({ prompt, filename, width, height }) {
  const text = String(prompt || '').trim().slice(0, 800);
  if (!text) throw new Error('پرامپت تصویر خالی است.');
  const w = Math.min(1536, Math.max(256, Math.round((Number(width) || 1024) / 64) * 64));
  const h = Math.min(1536, Math.max(256, Math.round((Number(height) || 1024) / 64) * 64));
  const dir = path.join(WORKSPACE_DIR, 'images');
  fs.mkdirSync(dir, { recursive: true });
  let base = String(filename || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  let name = base || `image-${Date.now()}`;
  let file = path.join(dir, name + '.jpg');
  let n = 1;
  while (fs.existsSync(file)) file = path.join(dir, `${name}-${++n}.jpg`);

  const errors = [];
  // Free, no-key text-to-image service. The default pool often returns 402, so name a model.
  for (const model of ['flux', 'turbo']) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const seed = Math.floor(Math.random() * 1e9);
        const url =
          'https://image.pollinations.ai/prompt/' +
          encodeURIComponent(text) +
          `?width=${w}&height=${h}&model=${model}&nologo=true&seed=${seed}`;
        const res = await fetch(url, {
          headers: { 'User-Agent': 'Mozilla/5.0 (ParvazAgent)' },
          signal: AbortSignal.timeout(90000),
        });
        const ctype = res.headers.get('content-type') || '';
        if (res.ok && /image\//i.test(ctype)) {
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length > 500) {
            fs.writeFileSync(file, buf);
            return file;
          }
        }
        errors.push(`pollinations/${model} ${res.status}`);
        if (res.status === 429) break;
      } catch (e) {
        errors.push(String(e?.message || e).slice(0, 80));
      }
    }
  }
  // Fallback: Cloudflare Workers AI (flux) if the user has a Cloudflare key.
  try {
    const store = getStore();
    const key = String(store.keys?.cloudflare || '').trim();
    const acc = String(store.accountIds?.cloudflare || '').trim();
    if (key && acc) {
      const res = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(acc)}/ai/run/@cf/black-forest-labs/flux-1-schnell`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
          body: JSON.stringify({ prompt: text, steps: 4 }),
          signal: AbortSignal.timeout(90000),
        }
      );
      const json = await res.json().catch(() => null);
      const b64 = json?.result?.image;
      if (res.ok && b64) {
        fs.writeFileSync(file, Buffer.from(b64, 'base64'));
        return file;
      }
      errors.push(`cloudflare ${res.status}`);
    }
  } catch (e) {
    errors.push(String(e?.message || e).slice(0, 80));
  }
  throw new Error('ساخت تصویر ناموفق بود: ' + errors.slice(0, 3).join(' | '));
}

function makeShotPath(filename) {
  const dir = path.join(WORKSPACE_DIR, 'screenshots');
  fs.mkdirSync(dir, { recursive: true });
  let name = String(filename || '').trim().replace(/[\\/:*?"<>|]/g, '_');
  if (!name) {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    name = `shot-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(
      d.getMinutes()
    )}${pad(d.getSeconds())}.png`;
  } else if (!/\.(png|jpg|jpeg)$/i.test(name)) {
    name += '.png';
  }
  return path.join(dir, name);
}

export async function executeTool(name, args = {}) {
  fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
  switch (name) {
    case 'get_time': {
      const now = new Date();
      return JSON.stringify({
        iso: now.toISOString(),
        local: now.toLocaleString('fa-IR'),
        en: now.toString(),
      });
    }
    case 'calculator': {
      let code = String(args.expression ?? '').trim();
      if (!code) throw new Error('عبارت ریاضی خالی است.');
      code = code
        .replace(/\^/g, '**')
        .replace(/\b(pi|PI)\b/g, 'Math.PI')
        .replace(/\be\b/g, 'Math.E')
        .replace(/\b(sqrt|abs|sin|cos|tan|log|log10|round|floor|ceil|pow|min|max)\b/g, 'Math.$1');
      let rest = code
        .replace(/Math\.(sqrt|abs|sin|cos|tan|log|log10|round|floor|ceil|pow|min|max|PI|E)/g, '')
        .replace(/[0-9+\-*/().,%\s]/g, '')
        .replace(/\*\*/g, '');
      if (rest.length) throw new Error('عبارت فقط می‌تواند شامل عدد و عملگرهای ریاضی باشد.');
      if (code.length > 300) throw new Error('عبارت خیلی طولانی است.');
      const val = Function('"use strict"; return (' + code + ');')();
      return `${args.expression} = ${val}`;
    }
    case 'plan': {
      const steps = (Array.isArray(args.steps) ? args.steps : [])
        .map((s) => String(s || '').trim())
        .filter(Boolean)
        .slice(0, 8);
      if (!steps.length) throw new Error('مراحل برنامه خالی است.');
      const title = String(args.title || '').trim();
      return `برنامه ثبت شد:${title ? ' ' + title : ''}\n${steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`;
    }
    case 'web_search': {
      return await webSearch(args.query);
    }
    case 'web_fetch': {
      const url = String(args.url || '').trim();
      if (!/^https?:\/\//i.test(url)) throw new Error('فقط آدرس‌های http و https مجاز هستند.');
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (ParvazAgent)', Accept: 'text/html,text/plain,application/json,*/*' },
        signal: AbortSignal.timeout(15000),
        redirect: 'follow',
      });
      const ctype = res.headers.get('content-type') || '';
      const raw = await res.text();
      const text = ctype.includes('html') ? extractText(raw) : raw;
      const clean = text.replace(/\s{3,}/g, '\n').trim().slice(0, 8000);
      return `وضعیت: ${res.status}\nعنوان/آدرس: ${url}\n\n${clean || '(متن قابل خواندنی پیدا نشد)'}`;
    }
    case 'open_url': {
      const url = String(args.url || '').trim();
      if (!/^https?:\/\//i.test(url)) throw new Error('فقط آدرس‌های http و https مجاز هستند.');
      try {
        await runPs('open_url', { url });
        return `لینک در مرورگر کاربر باز شد: ${url}`;
      } catch {
        return `لینک به مرورگر کاربر فرستاده شد: ${url}`;
      }
    }
    case 'list_files': {
      const dir = resolvePath(args.path);
      if (!fs.existsSync(dir)) throw new Error(`مسیر پیدا نشد: ${dir}`);
      if (!fs.statSync(dir).isDirectory()) throw new Error(`این مسیر پوشه نیست: ${dir}`);
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      if (!entries.length) return `پوشه خالی است: ${dir}`;
      const sorted = [...entries].sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      const lines = sorted.slice(0, 300).map((e) => {
        if (e.isDirectory()) return `[پوشه] ${e.name}`;
        try {
          const st = fs.statSync(path.join(dir, e.name));
          return `[فایل] ${e.name} (${st.size} بایت)`;
        } catch {
          return `[فایل] ${e.name}`;
        }
      });
      const more = sorted.length > 300 ? `\n... و ${sorted.length - 300} مورد دیگر` : '';
      return `پوشه: ${dir}\n${lines.join('\n')}${more}`;
    }
    case 'read_file': {
      const full = resolvePath(args.path);
      if (!fs.existsSync(full)) throw new Error(`فایل پیدا نشد: ${full}`);
      const st = fs.statSync(full);
      if (st.isDirectory()) throw new Error(`این مسیر پوشه است، نه فایل: ${full}. از list_files استفاده کن.`);
      const offset = Math.max(0, Number(args.offset) || 0);
      const maxChars = Math.min(30000, Math.max(500, Number(args.maxChars) || 20000));
      const content = fs.readFileSync(full, 'utf8');
      const part = content.slice(offset, offset + maxChars);
      const note =
        content.length > offset + maxChars
          ? `\n\n...(ادامه دارد؛ کل فایل ${content.length} کاراکتر است و از offset=${offset + maxChars} ادامه بده)`
          : '';
      return `فایل: ${full}\n\n${part}${note}`;
    }
    case 'write_file': {
      const full = resolvePath(args.path);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      const content = String(args.content ?? '');
      fs.writeFileSync(full, content, 'utf8');
      return `فایل ذخیره شد: ${full} (${content.length} کاراکتر)`;
    }
    case 'run_command': {
      const cmd = String(args.command || '').trim();
      if (!cmd) throw new Error('فرمان خالی است.');
      const cwd = args.cwd ? resolvePath(args.cwd) : WORKSPACE_DIR;
      if (!fs.existsSync(cwd)) throw new Error(`پوشه اجرای فرمان پیدا نشد: ${cwd}`);
      return await runCommand(cmd, cwd, args.timeoutSec);
    }
    case 'draw_image': {
      const file = await generateImage(args);
      const rel = path.relative(WORKSPACE_DIR, file).replace(/\\/g, '/');
      const view = '/api/workspace/file?path=' + encodeURIComponent(rel);
      return `تصویر ساخته و ذخیره شد: ${file}\nVIEW: ${view}`;
    }
    case 'screenshot': {
      const file = makeShotPath(args.filename);
      await runPs('screenshot', { path: file });
      const rel = path.relative(WORKSPACE_DIR, file).replace(/\\/g, '/');
      const view = '/api/workspace/file?path=' + encodeURIComponent(rel);
      return `عکس صفحه ذخیره شد: ${file}\nVIEW: ${view}`;
    }
    case 'mouse_position': {
      return await runPs('mouse_position');
    }
    case 'mouse_move': {
      const x = Number(args.x);
      const y = Number(args.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('مختصات x و y باید عدد باشند.');
      return await runPs('mouse_move', { x: Math.round(x), y: Math.round(y) });
    }
    case 'mouse_click': {
      const params = {};
      if (Number.isFinite(Number(args.x)) && Number.isFinite(Number(args.y))) {
        params.x = Math.round(Number(args.x));
        params.y = Math.round(Number(args.y));
      }
      const button = ['left', 'right', 'middle'].includes(String(args.button || '').toLowerCase())
        ? String(args.button).toLowerCase()
        : 'left';
      params.button = button;
      params.count = args.double ? 2 : 1;
      return await runPs('mouse_click', params);
    }
    case 'mouse_scroll': {
      const amount = Number(args.amount);
      if (!Number.isFinite(amount) || !amount) throw new Error('مقدار اسکرول باید عدد غیرصفر باشد.');
      const params = { amount: Math.max(-30, Math.min(30, Math.round(amount))) };
      if (Number.isFinite(Number(args.x)) && Number.isFinite(Number(args.y))) {
        params.x = Math.round(Number(args.x));
        params.y = Math.round(Number(args.y));
      }
      return await runPs('mouse_scroll', params);
    }
    case 'type_text': {
      const text = String(args.text ?? '');
      if (!text) throw new Error('متن برای تایپ خالی است.');
      if (text.length > 5000) throw new Error('متن خیلی طولانی است (حداکثر ۵۰۰۰ کاراکتر).');
      return await runPs('type_text', { text });
    }
    case 'key_press': {
      const keys = String(args.keys || '').trim();
      if (!keys) throw new Error('نام کلید خالی است.');
      return await runPs('key_press', { keys });
    }
    case 'open_app': {
      const target = String(args.name || '').trim();
      if (!target) throw new Error('نام برنامه خالی است.');
      return await runPs('open_app', { target });
    }
    case 'delay': {
      const ms = Math.max(0, Math.min(10000, Number(args.ms) || 0));
      return await runPs('delay', { ms: Math.round(ms) });
    }
    case 'computer_sequence': {
      const steps = Array.isArray(args.steps) ? args.steps : [];
      if (!steps.length) throw new Error('فهرست مراحل خالی است.');
      if (steps.length > 40) throw new Error('حداکثر ۴۰ مرحله در یک فراخوانی مجاز است.');
      const lines = [];
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i] && typeof steps[i] === 'object' ? steps[i] : {};
        const action = String(step.action || '').trim();
        if (!action) {
          lines.push(`${i + 1}. (بدون نام ابزار) خطا: action خالی است`);
          break;
        }
        try {
          const out = await executeTool(action, step);
          lines.push(`${i + 1}. ${action}: ${String(out).split('\n')[0].slice(0, 200)}`);
        } catch (e) {
          lines.push(`${i + 1}. ${action}: خطا - ${String(e?.message || e).split('\n')[0].slice(0, 200)}`);
          break;
        }
      }
      return lines.join('\n').slice(0, 4000);
    }
    default:
      throw new Error(`ابزار ناشناخته: ${name}`);
  }
}
