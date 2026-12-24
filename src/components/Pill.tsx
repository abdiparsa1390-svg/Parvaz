import { useEffect, useRef, useState } from 'react';

export type PillState = {
  listening: boolean;
  busy: boolean;
  status: string;
  level: number;
};

const CHANNEL = 'parvaz-pill.v1';

export default function Pill() {
  const [st, setSt] = useState<PillState>({ listening: false, busy: false, status: 'آماده‌ام', level: 0 });
  const chRef = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(CHANNEL);
    chRef.current = ch;
    ch.onmessage = (ev) => {
      const d = ev.data;
      if (d && d.type === 'state' && d.state) {
        setSt((prev) => ({ ...prev, ...d.state }));
      }
    };
    ch.postMessage({ type: 'hello' });
    return () => {
      ch.close();
      chRef.current = null;
    };
  }, []);

  const toggleVoice = () => {
    chRef.current?.postMessage({ type: 'toggle-voice' });
  };

  const active = st.busy || st.listening;
  const bars = [0, 1, 2, 3, 4].map((i) => {
    const h = st.listening ? 4 + Math.round(st.level * 16 * (1 - Math.abs(2 - i) / 4) + i * 1.2) : 4;
    return h;
  });

  return (
    <div className="pill-root" dir="rtl">
      <div className={`pill ${active ? 'on' : ''} ${st.busy ? 'busy' : ''}`}>
        <span className={`pill-dot ${active ? 'live' : ''}`} />
        <span className="pill-text">{st.status || 'آماده‌ام'}</span>
        {st.listening && (
          <span className="pill-wave" aria-hidden="true">
            {bars.map((h, i) => (
              <i key={i} style={{ height: `${h}px` }} />
            ))}
          </span>
        )}
        <button
          type="button"
          className={`pill-mic ${st.listening ? 'rec' : ''}`}
          onClick={toggleVoice}
          title={st.listening ? 'قطع میکروفون' : 'گوش دادن (فارسی و انگلیسی)'}
        >
          {st.listening ? (
            <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
              <rect x="6" y="6" width="12" height="12" rx="2" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="9" y="3" width="6" height="11" rx="3" />
              <path d="M5 11a7 7 0 0 0 14 0M12 18v3" strokeLinecap="round" />
            </svg>
          )}
        </button>
      </div>
    </div>
  );
}
