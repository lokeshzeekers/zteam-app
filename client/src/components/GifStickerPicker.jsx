import { useEffect, useRef, useState } from 'react';

// Curated workplace & reaction stickers (crisp Twemoji SVG CDN + fallback Unicode)
const STICKER_PACKS = [
  {
    id: 'work',
    label: 'Work & Team',
    items: [
      { id: 'thumbsup', label: 'Great job', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/1f44d.svg' },
      { id: 'clap', label: 'Applause', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/1f44f.svg' },
      { id: 'rocket', label: 'Ship it!', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/1f680.svg' },
      { id: 'trophy', label: 'Winner', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/1f3c6.svg' },
      { id: 'fire', label: 'On fire', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/1f525.svg' },
      { id: '100', label: '100%', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/1f4af.svg' },
      { id: 'bulb', label: 'Idea!', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/1f4a1.svg' },
      { id: 'check', label: 'Done', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/2705.svg' },
      { id: 'coffee', label: 'Coffee break', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/2615.svg' },
      { id: 'laptop', label: 'Working', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/1f4bb.svg' },
      { id: 'handshake', label: 'Deal', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/1f91d.svg' },
      { id: 'target', label: 'On target', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/1f3af.svg' },
    ],
  },
  {
    id: 'moods',
    label: 'Reactions',
    items: [
      { id: 'joy', label: 'Haha', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/1f602.svg' },
      { id: 'hearteyes', label: 'Love it', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/1f60d.svg' },
      { id: 'party', label: 'Celebrate', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/1f973.svg' },
      { id: 'cool', label: 'Cool', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/1f60e.svg' },
      { id: 'think', label: 'Thinking', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/1f914.svg' },
      { id: 'mindblown', label: 'Mind blown', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/1f92f.svg' },
      { id: 'pray', label: 'Thank you', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/1f64f.svg' },
      { id: 'salute', label: 'Salute', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/1fae1.svg' },
      { id: 'eyes', label: 'Looking', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/1f440.svg' },
      { id: 'wave', label: 'Hello', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/1f44b.svg' },
      { id: 'heart', label: 'Heart', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/2764.svg' },
      { id: 'sparkles', label: 'Awesome', url: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/2728.svg' },
    ],
  },
];

// Built-in popular reaction GIFs (reliable Giphy/Tenor media URLs) so GIFs work out-of-the-box even without an API key
const CURATED_GIFS = [
  { id: 'g1', title: 'Thumbs up', tags: 'thumbs up yes ok good nice', url: 'https://media.giphy.com/media/111ebonMs90YLu/giphy.gif' },
  { id: 'g2', title: 'Applause', tags: 'clap applause bravo congrats', url: 'https://media.giphy.com/media/7rj2ZgttvgomY/giphy.gif' },
  { id: 'g3', title: 'Celebrate', tags: 'party celebrate dance happy yay', url: 'https://media.giphy.com/media/l0MYt5jPR6QX5pnqM/giphy.gif' },
  { id: 'g4', title: 'Thank you', tags: 'thanks thank you grateful bow', url: 'https://media.giphy.com/media/3oEdva9BUHPIs2SkGk/giphy.gif' },
  { id: 'g5', title: 'High five', tags: 'high five teamwork yes', url: 'https://media.giphy.com/media/3oEjHV0z8S7WM4MwnK/giphy.gif' },
  { id: 'g6', title: 'Let’s go', tags: 'lets go excited ready start', url: 'https://media.giphy.com/media/CjmvTCZf2U3p09Cn0h/giphy.gif' },
  { id: 'g7', title: 'Mind blown', tags: 'wow mind blown amazed', url: 'https://media.giphy.com/media/xT0xeJpnrWC4XWblEk/giphy.gif' },
  { id: 'g8', title: 'Thinking', tags: 'thinking hmm consider', url: 'https://media.giphy.com/media/a5viI92PAF89q/giphy.gif' },
  { id: 'g9', title: 'Coffee time', tags: 'coffee morning tired work', url: 'https://media.giphy.com/media/o0vwzuFwCGAFO/giphy.gif' },
  { id: 'g10', title: 'Coding fast', tags: 'coding typing fast work', url: 'https://media.giphy.com/media/13HgwGsXF0aiGY/giphy.gif' },
  { id: 'g11', title: 'Hello wave', tags: 'hi hello wave hey', url: 'https://media.giphy.com/media/xT9IgG50Fb7Mi0prBC/giphy.gif' },
  { id: 'g12', title: 'You got this', tags: 'you got this support cheer', url: 'https://media.giphy.com/media/12XDYvMJNcmLgQ/giphy.gif' },
];

export function parseRichMessage(content) {
  if (typeof content !== 'string') return null;
  if (content.startsWith('[GIF]')) {
    const url = content.slice(5).trim();
    if (url) return { kind: 'gif', url };
  }
  if (content.startsWith('[STICKER]')) {
    const url = content.slice(9).trim();
    if (url) return { kind: 'sticker', url };
  }
  return null;
}

export function formatRichPreview(content) {
  const parsed = parseRichMessage(content);
  if (!parsed) return content;
  return parsed.kind === 'gif' ? 'GIF' : 'Sticker';
}

export function RichMediaBubble({ parsed }) {
  if (!parsed) return null;
  if (parsed.kind === 'sticker') {
    return (
      <div className="msg-sticker-wrap">
        <img src={parsed.url} alt="Sticker" className="msg-sticker-img" loading="lazy" />
      </div>
    );
  }
  return (
    <div className="msg-gif-wrap">
      <img src={parsed.url} alt="GIF" className="msg-gif-img" loading="lazy" />
      <span className="msg-gif-badge">GIF</span>
    </div>
  );
}

export default function GifStickerPicker({ onSelect, onClose }) {
  const popRef = useRef(null);
  const [tab, setTab] = useState('stickers'); // 'stickers' | 'gifs'

  useEffect(() => {
    const handleOutside = (e) => {
      if (popRef.current && !popRef.current.contains(e.target)) {
        // Ignore clicks on the toggle smiley button itself (it handles its own toggle)
        if (e.target.closest?.('[aria-label*="Stickers"], [aria-label*="GIF"], [title*="Stickers"], [title*="GIF"]')) return;
        onClose?.();
      }
    };
    const handleKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [onClose]);
  const [packId, setPackId] = useState('work');
  const [query, setQuery] = useState('');
  const [remoteGifs, setRemoteGifs] = useState([]);
  const [loading, setLoading] = useState(false);

  const tenorKey = import.meta.env.VITE_TENOR_API_KEY || 'LIVDSRZULELA';

  useEffect(() => {
    if (tab !== 'gifs') return undefined;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const q = query.trim();
        const endpoint = q
          ? `https://g.tenor.com/v1/search?q=${encodeURIComponent(q)}&key=${encodeURIComponent(tenorKey)}&limit=18&media_filter=minimal`
          : `https://g.tenor.com/v1/trending?key=${encodeURIComponent(tenorKey)}&limit=18&media_filter=minimal`;
        const res = await fetch(endpoint);
        if (!res.ok) throw new Error('Tenor unavailable');
        const data = await res.json();
        if (cancelled) return;
        const mapped = (data.results || [])
          .map((r) => {
            const media = r.media?.[0];
            const url = media?.tinygif?.url || media?.gif?.url;
            return url ? { id: r.id, title: r.content_description || 'GIF', url } : null;
          })
          .filter(Boolean);
        setRemoteGifs(mapped);
      } catch {
        if (!cancelled) setRemoteGifs([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 260);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [tab, query, tenorKey]);

  const activePack = STICKER_PACKS.find((p) => p.id === packId) || STICKER_PACKS[0];
  const qLower = query.trim().toLowerCase();
  const filteredCurated = qLower
    ? CURATED_GIFS.filter((g) => g.title.toLowerCase().includes(qLower) || g.tags.includes(qLower))
    : CURATED_GIFS;
  const displayedGifs = remoteGifs.length > 0 ? remoteGifs : filteredCurated;

  return (
    <div ref={popRef} className="gif-sticker-popover" role="dialog" aria-label="Stickers and GIFs">
      <div className="gif-sticker-header">
        <div className="gif-sticker-tabs">
          <button
            type="button"
            className={`gif-tab-btn${tab === 'stickers' ? ' active' : ''}`}
            onClick={() => setTab('stickers')}
          >
            Stickers
          </button>
          <button
            type="button"
            className={`gif-tab-btn${tab === 'gifs' ? ' active' : ''}`}
            onClick={() => setTab('gifs')}
          >
            GIFs
          </button>
        </div>
        <button type="button" className="icon-btn-sm" onClick={onClose} aria-label="Close picker">×</button>
      </div>

      {tab === 'stickers' ? (
        <>
          <div className="sticker-pack-bar">
            {STICKER_PACKS.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`sticker-pack-pill${packId === p.id ? ' active' : ''}`}
                onClick={() => setPackId(p.id)}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="sticker-grid">
            {activePack.items.map((st) => (
              <button
                key={st.id}
                type="button"
                className="sticker-cell"
                title={st.label}
                onClick={() => onSelect(`[STICKER]${st.url}`)}
              >
                <img src={st.url} alt={st.label} loading="lazy" />
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="gif-search-bar">
            <input
              type="text"
              placeholder="Search GIFs..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoFocus
            />
          </div>
          <div className="gif-grid">
            {loading && displayedGifs.length === 0 && (
              <div className="muted small" style={{ gridColumn: '1 / -1', textAlign: 'center', padding: 18 }}>
                Loading GIFs…
              </div>
            )}
            {!loading && displayedGifs.length === 0 && (
              <div className="muted small" style={{ gridColumn: '1 / -1', textAlign: 'center', padding: 18 }}>
                No matching GIFs found.
              </div>
            )}
            {displayedGifs.map((g) => (
              <button
                key={g.id}
                type="button"
                className="gif-cell"
                title={g.title}
                onClick={() => onSelect(`[GIF]${g.url}`)}
              >
                <img src={g.url} alt={g.title} loading="lazy" />
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
