// Read-only local transcript JSONL aggregator for Claude Studio (localTranscriptStats, default: false).
// Reads ONLY ~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl on demand (zero background polling).
// Includes mtime LRU cache and >256KB head/tail projection to prevent memory bloat.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MAX_INLINE_BYTES = 256 * 1024;
const LRU_MAX_ENTRIES = 256;
const fileCache = new Map();

const LITERARY_RULERS = [
  { name: '《老人与海》', words: 27000 },
  { name: '《小王子》', words: 16500 },
  { name: '《哈利·波特与魔法石》', words: 77000 },
  { name: '《三体》', words: 200000 },
  { name: '《红楼梦》', words: 731000 },
];

function getCachedParse(filePath, mtimeMs, size) {
  const key = filePath;
  const hit = fileCache.get(key);
  if (hit && hit.mtimeMs === mtimeMs && hit.size === size) {
    fileCache.delete(key);
    fileCache.set(key, hit);
    return hit.stats;
  }
  return null;
}

function setCachedParse(filePath, mtimeMs, size, stats) {
  if (fileCache.size >= LRU_MAX_ENTRIES) {
    const oldest = fileCache.keys().next().value;
    if (oldest) fileCache.delete(oldest);
  }
  fileCache.set(filePath, { mtimeMs, size, stats });
}

export function readFileHeadTail(filePath, size) {
  if (size <= MAX_INLINE_BYTES) {
    return fs.readFileSync(filePath, 'utf8');
  }
  const half = Math.floor(MAX_INLINE_BYTES / 2);
  const fd = fs.openSync(filePath, 'r');
  try {
    const head = Buffer.alloc(half);
    const tail = Buffer.alloc(half);
    fs.readSync(fd, head, 0, half, 0);
    fs.readSync(fd, tail, 0, half, Math.max(0, size - half));
    return `${head.toString('utf8')}\n${tail.toString('utf8')}`;
  } finally {
    fs.closeSync(fd);
  }
}

export function parseTranscriptJsonlText(text) {
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let turns = 0;
  let estChars = 0;
  const dates = new Map();

  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line[0] !== '{') continue;
    try {
      const obj = JSON.parse(line);
      const usage = obj.usage || obj.tokenUsage || obj.metrics || {};
      const inp = Number(usage.inputTokens ?? usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0;
      const out = Number(usage.outputTokens ?? usage.completion_tokens ?? usage.output_tokens ?? 0) || 0;
      const cache = Number(usage.cacheReadTokens ?? usage.cache_read_input_tokens ?? usage.cached_tokens ?? 0) || 0;
      inputTokens += inp;
      outputTokens += out;
      cacheReadTokens += cache;
      turns += 1;
      if (typeof obj.text === 'string') estChars += obj.text.length;
      else if (typeof obj.content === 'string') estChars += obj.content.length;
      const ts = obj.timestamp || obj.createdAt || obj.ts;
      if (ts) {
        const d = new Date(ts);
        if (!Number.isNaN(d.getTime())) {
          const day = d.toISOString().slice(0, 10);
          dates.set(day, (dates.get(day) || 0) + inp + out + 1);
        }
      }
    } catch {}
  }

  return { inputTokens, outputTokens, cacheReadTokens, turns, estChars, dates };
}

export function pickLiteraryRuler(totalTokens) {
  const estWords = Math.round(totalTokens * 0.75);
  let chosen = LITERARY_RULERS[0];
  for (const r of LITERARY_RULERS) {
    if (estWords >= r.words * 0.25) chosen = r;
  }
  const ratio = Number((estWords / chosen.words).toFixed(2));
  return { name: chosen.name, words: chosen.words, estWords, ratio };
}

export function collectLocalTranscriptStats({
  brainDir = path.join(os.homedir(), '.gemini', 'antigravity', 'brain'),
} = {}) {
  const out = {
    ok: true,
    sessions: 0,
    turns: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheHitRate: 0,
    estimatedCostUsd: 0,
    heatmap: {},
    ruler: pickLiteraryRuler(0),
  };
  if (!brainDir || !fs.existsSync(brainDir)) return out;

  const entries = fs.readdirSync(brainDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const logPath = path.join(brainDir, entry.name, '.system_generated', 'logs', 'transcript.jsonl');
    let st;
    try {
      st = fs.statSync(logPath);
      if (!st.isFile() || st.size <= 0) continue;
    } catch {
      continue;
    }
    let stats = getCachedParse(logPath, st.mtimeMs, st.size);
    if (!stats) {
      stats = parseTranscriptJsonlText(readFileHeadTail(logPath, st.size));
      setCachedParse(logPath, st.mtimeMs, st.size, stats);
    }
    out.sessions += 1;
    out.turns += stats.turns;
    out.inputTokens += stats.inputTokens;
    out.outputTokens += stats.outputTokens;
    out.cacheReadTokens += stats.cacheReadTokens;
    for (const [day, val] of stats.dates.entries()) {
      out.heatmap[day] = (out.heatmap[day] || 0) + val;
    }
  }

  const totalInput = out.inputTokens + out.cacheReadTokens;
  out.cacheHitRate = totalInput > 0 ? Number(((out.cacheReadTokens / totalInput) * 100).toFixed(1)) : 0;
  // Reference estimate ($3/1M input, $15/1M output, $0.30/1M cached)
  out.estimatedCostUsd = Number(
    ((out.inputTokens * 3 + out.outputTokens * 15 + out.cacheReadTokens * 0.3) / 1_000_000).toFixed(4)
  );
  out.ruler = pickLiteraryRuler(out.inputTokens + out.outputTokens);
  return out;
}

export default {
  readFileHeadTail,
  parseTranscriptJsonlText,
  pickLiteraryRuler,
  collectLocalTranscriptStats,
};
