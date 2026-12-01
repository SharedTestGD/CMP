// Lyrics: synced (LRC) from lrclib.net when available, otherwise plain lyrics
// from YouTube Music itself.
import { ytLyrics } from './yt.mjs';

const UA = { 'User-Agent': 'CMP Music Player (local desktop app)' };

function parseLRC(lrc) {
  const lines = [];
  for (const raw of lrc.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    const text = raw.replace(/\[[^\]]*\]/g, '').trim();
    for (const s of stamps) lines.push({ t: Number(s[1]) * 60 + Number(s[2]), text });
  }
  return lines.sort((a, b) => a.t - b.t);
}

const clean = (s) => (s || '').replace(/\s*[([].*?(official|video|audio|lyrics?|visualizer|mv)[^)\]]*[)\]]/gi, '').trim();

async function lrclib({ title, artist, duration }) {
  const t = clean(title);
  const a = (artist || '').split(/,|&| x | feat\.?/i)[0].trim();
  try {
    const q = new URLSearchParams({ track_name: t, artist_name: a });
    if (duration) q.set('duration', String(Math.round(duration)));
    let r = await fetch(`https://lrclib.net/api/get?${q}`, { headers: UA });
    if (r.ok) {
      const j = await r.json();
      if (j.syncedLyrics || j.plainLyrics) return j;
    }
    r = await fetch(`https://lrclib.net/api/search?${new URLSearchParams({ q: `${t} ${a}` })}`, { headers: UA });
    if (r.ok) {
      const list = await r.json();
      const best = list.find((x) => x.syncedLyrics && (!duration || Math.abs(x.duration - duration) < 6)) || list.find((x) => x.syncedLyrics) || list[0];
      return best || null;
    }
  } catch {}
  return null;
}

export async function getLyrics(song) {
  const l = await lrclib(song);
  if (l?.syncedLyrics) return { synced: true, lines: parseLRC(l.syncedLyrics), source: 'lrclib' };
  if (l?.plainLyrics) return { synced: false, text: l.plainLyrics, source: 'lrclib' };
  const yt = song.id ? await ytLyrics(song.id) : '';
  if (yt) return { synced: false, text: yt, source: 'YouTube Music' };
  return null;
}
