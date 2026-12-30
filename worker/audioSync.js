/**
 * Swipe v11.1 — Real Audio-to-Subtitle Word-by-Word Alignment (`worker/audioSync.js`)
 *
 * - Builds ONE canonical script per piece so TTS (`voice_text`) and subtitles (`subtitle`)
 *   ALWAYS come from the exact same final text.
 * - Extracts REAL word-level timestamps directly from the actual Gemini WAV audio
 *   via Cloudflare Workers AI ASR (`@cf/deepgram/nova-3` -> `@cf/openai/whisper` ->
 *   `@cf/openai/whisper-large-v3-turbo` VTT+PCM energy valleys), costing 0 €/mes and
 *   0 Gemini TTS quota.
 * - Performs monotonic dynamic-programming forced alignment with Spanish number/symbol
 *   expansion (`700` <-> `setecientos`, `1.6.4` <-> `uno punto seis punto cuatro`, `%`, `€`, `×`).
 * - Flags stale/mismatched WAVs (`match_ratio < 0.72`) so they are purged and queued
 *   for Gemini regeneration instead of playing desynchronized audio + subtitles.
 */

export const SYNC_INIT_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS audio_alignments (
    article_id TEXT PRIMARY KEY,
    voice_name TEXT NOT NULL,
    script_hash TEXT NOT NULL,
    duration_sec REAL NOT NULL,
    aligner TEXT NOT NULL,
    match_ratio REAL NOT NULL DEFAULT 1.0,
    scenes_json TEXT NOT NULL,
    words_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
];

const ALIGN_MISMATCH_THRESHOLD = 0.72;

export function sanitizeSpeechTextSync(raw) {
  return String(raw || "")
    .replace(/\[(?:pausa|risas|suspiro|énfasis|silencio)[^\]]*\]/gi, " ")
    .replace(/\*+/g, "")
    .replace(/\s*\u2026\s*/g, ", ")
    .replace(/\.{3,}/g, ", ")
    .replace(/\s+/g, " ")
    .trim();
}

export function fnv1aHash12(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const s = String(str || "");
  for (let i = 0; i < s.length; i += 1) {
    const ch = s.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + ((h1 >>> 13) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(4, "0").slice(0, 4)}`;
}

export function normalizeTokenForAlign(raw) {
  return String(raw || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

/**
 * Ensures TTS and subtitles share ONE identical canonical text per scene.
 * Returns normalized scenes (with `scene.voice_text === scene.subtitle`),
 * full joined script, deterministic `scriptHash`, and word list with scene ownership.
 */
export function buildCanonicalScript(explainer, story = null) {
  const expScenes = Array.isArray(explainer?.scenes) ? explainer.scenes : [];
  const normScenes = [];
  const words = [];
  const parts = [];
  let changed = false;

  if (expScenes.length > 0) {
    expScenes.forEach((sc, scIdx) => {
      if (!sc || typeof sc !== "object") return;
      const origVoice = String(sc.voice_text || "").trim();
      const origSub = String(sc.subtitle || "").trim();
      const canonical = sanitizeSpeechTextSync(origVoice || origSub);
      if (origVoice !== canonical || origSub !== canonical) changed = true;
      normScenes.push({
        ...sc,
        id: String(sc.id || `sc${scIdx + 1}`),
        voice_text: canonical,
        subtitle: canonical,
      });
      if (canonical) {
        parts.push(canonical);
        const tokens = canonical.split(/\s+/).filter(Boolean);
        for (const tok of tokens) {
          words.push({
            i: words.length,
            sc: normScenes.length - 1,
            text: tok,
            norm: normalizeTokenForAlign(tok),
          });
        }
      }
    });
  } else {
    const shots = Array.isArray(story?.shots) ? story.shots : [];
    shots.forEach((sh, shIdx) => {
      const canonical = sanitizeSpeechTextSync(sh?.dialogue || "");
      if (!canonical) return;
      parts.push(canonical);
      const tokens = canonical.split(/\s+/).filter(Boolean);
      for (const tok of tokens) {
        words.push({ i: words.length, sc: shIdx, text: tok, norm: normalizeTokenForAlign(tok) });
      }
    });
  }

  const fullText = parts.join(" ").trim();
  const scriptHash = fnv1aHash12(fullText);
  return {
    fullText,
    scriptHash,
    scenes: normScenes,
    words,
    changed,
  };
}

// ---------------------------------------------------------------------------
// WAV RIFF parser, PCM speech-bounds detector & 16 kHz mono downsampler
// ---------------------------------------------------------------------------

export function parseWavPcmEnvelope(wavBytes) {
  if (!wavBytes || wavBytes.byteLength < 44) return null;
  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
  if (
    wavBytes[0] !== 0x52 || wavBytes[1] !== 0x49 || wavBytes[2] !== 0x46 || wavBytes[3] !== 0x46 ||
    wavBytes[8] !== 0x57 || wavBytes[9] !== 0x41 || wavBytes[10] !== 0x56 || wavBytes[11] !== 0x45
  ) {
    return null;
  }

  let sampleRate = 24000;
  let channels = 1;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;

  let off = 12;
  while (off + 8 <= wavBytes.byteLength) {
    const id = String.fromCharCode(
      wavBytes[off], wavBytes[off + 1], wavBytes[off + 2], wavBytes[off + 3]
    );
    const sz = view.getUint32(off + 4, true);
    if (id === "fmt " && off + 8 + Math.min(sz, 16) <= wavBytes.byteLength) {
      channels = Math.max(1, view.getUint16(off + 10, true));
      sampleRate = Math.max(8000, view.getUint32(off + 12, true));
      bitsPerSample = Math.max(8, view.getUint16(off + 22, true));
    } else if (id === "data") {
      dataOffset = off + 8;
      dataSize = Math.min(sz, wavBytes.byteLength - dataOffset);
      break;
    }
    off += 8 + sz + (sz % 2);
  }

  if (dataOffset < 0 || dataSize <= 0) return null;
  const bytesPerSample = Math.max(1, Math.floor(bitsPerSample / 8));
  const frameBytes = bytesPerSample * channels;
  const totalSamples = Math.floor(dataSize / frameBytes);
  const durationSec = totalSamples / sampleRate;
  if (!(durationSec > 0.2)) return null;

  // 20 ms RMS envelope for real speech boundaries & energy valleys
  const winSamples = Math.max(1, Math.round(sampleRate * 0.02));
  const frameCount = Math.ceil(totalSamples / winSamples);
  const rmsFrames = new Float32Array(frameCount);
  let maxRms = 0;

  if (bitsPerSample === 16) {
    for (let f = 0; f < frameCount; f += 1) {
      const startS = f * winSamples;
      const endS = Math.min(totalSamples, startS + winSamples);
      let sumSq = 0;
      let count = 0;
      for (let s = startS; s < endS; s += 1) {
        const pos = dataOffset + s * frameBytes;
        const val = view.getInt16(pos, true) / 32768;
        sumSq += val * val;
        count += 1;
      }
      const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
      rmsFrames[f] = rms;
      if (rms > maxRms) maxRms = rms;
    }
  }

  const thresh = Math.max(0.012, maxRms * 0.06);
  let firstIdx = 0;
  let lastIdx = Math.max(0, frameCount - 1);
  if (maxRms > 0.005) {
    for (let f = 0; f < frameCount; f += 1) {
      if (rmsFrames[f] >= thresh) { firstIdx = f; break; }
    }
    for (let f = frameCount - 1; f >= firstIdx; f -= 1) {
      if (rmsFrames[f] >= thresh) { lastIdx = f; break; }
    }
  }
  const firstSpeechSec = Math.max(0, firstIdx * 0.02);
  const lastSpeechSec = Math.min(durationSec, Math.max(firstSpeechSec + 0.15, (lastIdx + 1) * 0.02));

  return {
    sampleRate,
    channels,
    bitsPerSample,
    dataOffset,
    dataSize,
    totalSamples,
    durationSec,
    firstSpeechSec,
    lastSpeechSec,
    rmsFrames,
  };
}

/**
 * Downsamples PCM16 WAV to clean 16 kHz mono WAV to reduce Workers AI payload/latency.
 */
export function downsampleWavTo16kMono(wavBytes, envInfo = null) {
  const info = envInfo || parseWavPcmEnvelope(wavBytes);
  if (!info || info.bitsPerSample !== 16) return wavBytes;
  if (info.sampleRate === 16000 && info.channels === 1) return wavBytes;

  const targetRate = 16000;
  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
  const ratio = info.sampleRate / targetRate;
  const outSamples = Math.max(1, Math.floor(info.totalSamples / ratio));
  const outDataBytes = outSamples * 2;
  const out = new Uint8Array(44 + outDataBytes);
  const ov = new DataView(out.buffer);

  // RIFF header
  out.set([0x52, 0x49, 0x46, 0x46], 0);
  ov.setUint32(4, 36 + outDataBytes, true);
  out.set([0x57, 0x41, 0x56, 0x45], 8);
  out.set([0x66, 0x6d, 0x74, 0x20], 12);
  ov.setUint32(16, 16, true);
  ov.setUint16(20, 1, true); // PCM
  ov.setUint16(22, 1, true); // mono
  ov.setUint32(24, targetRate, true);
  ov.setUint32(28, targetRate * 2, true);
  ov.setUint16(32, 2, true);
  ov.setUint16(34, 16, true);
  out.set([0x64, 0x61, 0x74, 0x61], 36);
  ov.setUint32(40, outDataBytes, true);

  const frameBytes = info.channels * 2;
  for (let i = 0; i < outSamples; i += 1) {
    const srcIdx = i * ratio;
    const s0 = Math.min(info.totalSamples - 1, Math.floor(srcIdx));
    const s1 = Math.min(info.totalSamples - 1, s0 + 1);
    const frac = srcIdx - s0;
    const v0 = view.getInt16(info.dataOffset + s0 * frameBytes, true);
    const v1 = view.getInt16(info.dataOffset + s1 * frameBytes, true);
    const sample = Math.max(-32768, Math.min(32767, Math.round(v0 + (v1 - v0) * frac)));
    ov.setInt16(44 + i * 2, sample, true);
  }
  return out;
}

function uint8ToBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunk) {
    const slice = bytes.subarray(i, Math.min(bytes.byteLength, i + chunk));
    bin += String.fromCharCode.apply(null, slice);
  }
  return btoa(bin);
}

// ---------------------------------------------------------------------------
// Spanish number/symbol expansion for accurate forced alignment
// ---------------------------------------------------------------------------

const SP_UNITS = ["cero", "uno", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve",
  "diez", "once", "doce", "trece", "catorce", "quince", "dieciseis", "diecisiete", "dieciocho", "diecinueve",
  "veinte", "veintiuno", "veintidos", "veintitres", "veinticuatro", "veinticinco", "veintiseis", "veintisiete", "veintiocho", "veintinueve"];
const SP_TENS = ["", "", "veinte", "treinta", "cuarenta", "cincuenta", "sesenta", "setenta", "ochenta", "noventa"];
const SP_HUNDREDS = ["", "ciento", "doscientos", "trescientos", "cuatrocientos", "quinientos", "seiscientos", "setecientos", "ochocientos", "novecientos"];

function intToSpanishNorm(n) {
  if (!Number.isFinite(n) || n < 0 || n > 9999) return "";
  n = Math.floor(n);
  if (n < 30) return SP_UNITS[n];
  if (n < 100) {
    const t = Math.floor(n / 10);
    const u = n % 10;
    return u === 0 ? SP_TENS[t] : `${SP_TENS[t]} y ${SP_UNITS[u]}`;
  }
  if (n === 100) return "cien";
  if (n < 1000) {
    const h = Math.floor(n / 100);
    const r = n % 100;
    return r === 0 ? SP_HUNDREDS[h] : `${SP_HUNDREDS[h]} ${intToSpanishNorm(r)}`;
  }
  const th = Math.floor(n / 1000);
  const rem = n % 1000;
  const pref = th === 1 ? "mil" : `${intToSpanishNorm(th)} mil`;
  return rem === 0 ? pref : `${pref} ${intToSpanishNorm(rem)}`;
}

function getTokenVariants(rawToken) {
  const s = String(rawToken || "").trim();
  const base = normalizeTokenForAlign(s);
  const set = new Set();
  if (base) set.add(base);

  if (/%/.test(s)) {
    const num = s.replace(/[^0-9]/g, "");
    if (num) set.add(`${num}porciento`);
    set.add("porciento");
  }
  if (/€/.test(s)) set.add("euros");
  if (/\$/.test(s)) set.add("dolares");
  if (/×/.test(s)) set.add("veces");

  const plainDigits = s.replace(/[.,]/g, "").replace(/[^0-9]/g, "");
  if (/^\d{1,4}$/.test(plainDigits)) {
    const sp = intToSpanishNorm(Number.parseInt(plainDigits, 10));
    if (sp) set.add(sp.replace(/\s+/g, ""));
    if (sp) sp.split(/\s+/).forEach((p) => { if (p.length >= 3) set.add(p); });
  }
  return [...set];
}

function tokenSimilarity(canonRaw, asrNorm) {
  if (!asrNorm) return 0;
  const cNorm = normalizeTokenForAlign(canonRaw);
  if (!cNorm) return 0;
  if (cNorm === asrNorm) return 1.0;

  const variants = getTokenVariants(canonRaw);
  for (const v of variants) {
    if (v === asrNorm) return 0.96;
  }

  // Prefix / substring fuzzy match for inflections or split numbers/acronyms
  if (cNorm.length >= 3 && asrNorm.length >= 3) {
    if (cNorm.startsWith(asrNorm) || asrNorm.startsWith(cNorm)) {
      const ratio = Math.min(cNorm.length, asrNorm.length) / Math.max(cNorm.length, asrNorm.length);
      if (ratio >= 0.55) return 0.85 * ratio;
    }
  }

  // Bigram Dice similarity for minor ASR spelling drift (e.g. "gemini" vs "yemini")
  const shorter = Math.min(cNorm.length, asrNorm.length);
  const longer = Math.max(cNorm.length, asrNorm.length);
  if (shorter >= 3 && shorter / longer >= 0.5) {
    const bgA = new Set();
    for (let i = 0; i < cNorm.length - 1; i += 1) bgA.add(cNorm.slice(i, i + 2));
    let hit = 0;
    for (let i = 0; i < asrNorm.length - 1; i += 1) {
      if (bgA.has(asrNorm.slice(i, i + 2))) hit += 1;
    }
    const dice = (2 * hit) / Math.max(1, cNorm.length - 1 + asrNorm.length - 1);
    if (dice >= 0.5) return dice * 0.9;
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Monotonic Dynamic Programming Forced Alignment (Canonical <-> ASR words)
// ---------------------------------------------------------------------------

function alignCanonicalToAsrWords(canonicalWords, asrWords, envInfo) {
  const N = canonicalWords.length;
  const M = asrWords.length;
  if (N === 0) return { words: [], matchRatio: 0 };

  const dur = envInfo.durationSec;
  const firstS = envInfo.firstSpeechSec;
  const lastS = envInfo.lastSpeechSec;

  if (M === 0) return { words: [], matchRatio: 0 };

  // Global Needleman-Wunsch-like monotonic DP (skip penalties tuned for ASR splits/merges)
  const cols = M + 1;
  const dp = new Float32Array((N + 1) * cols);
  const bt = new Uint8Array((N + 1) * cols); // 1=match, 2=skipCanon, 3=skipAsr
  const gapCanon = -0.32;
  const gapAsr = -0.18;

  for (let i = 1; i <= N; i += 1) {
    dp[i * cols] = dp[(i - 1) * cols] + gapCanon;
    bt[i * cols] = 2;
  }
  for (let j = 1; j <= M; j += 1) {
    dp[j] = dp[j - 1] + gapAsr;
    bt[j] = 3;
  }

  for (let i = 1; i <= N; i += 1) {
    const cRaw = canonicalWords[i - 1].text;
    const rowOff = i * cols;
    const prevRow = (i - 1) * cols;
    for (let j = 1; j <= M; j += 1) {
      const sim = tokenSimilarity(cRaw, asrWords[j - 1].norm);
      const matchScore = sim >= 0.42 ? sim * 1.45 : -0.65;
      const scMatch = dp[prevRow + j - 1] + matchScore;
      const scCanon = dp[prevRow + j] + gapCanon;
      const scAsr = dp[rowOff + j - 1] + gapAsr;
      if (scMatch >= scCanon && scMatch >= scAsr) {
        dp[rowOff + j] = scMatch;
        bt[rowOff + j] = 1;
      } else if (scCanon >= scAsr) {
        dp[rowOff + j] = scCanon;
        bt[rowOff + j] = 2;
      } else {
        dp[rowOff + j] = scAsr;
        bt[rowOff + j] = 3;
      }
    }
  }

  // Backtrack matched anchors
  const matchedStart = new Float32Array(N).fill(-1);
  const matchedEnd = new Float32Array(N).fill(-1);
  let matchedCount = 0;

  let i = N;
  let j = M;
  while (i > 0 || j > 0) {
    const step = bt[i * cols + j];
    if (i > 0 && j > 0 && step === 1) {
      const sim = tokenSimilarity(canonicalWords[i - 1].text, asrWords[j - 1].norm);
      if (sim >= 0.42) {
        matchedStart[i - 1] = Math.max(0, Math.min(dur, asrWords[j - 1].start));
        matchedEnd[i - 1] = Math.max(matchedStart[i - 1] + 0.04, Math.min(dur, asrWords[j - 1].end));
        matchedCount += 1;
      }
      i -= 1;
      j -= 1;
    } else if (i > 0 && (j === 0 || step === 2)) {
      i -= 1;
    } else {
      j -= 1;
    }
  }

  // Interpolate ONLY small unmatched gaps between real ASR anchors (weighted by word length)
  const wordOut = new Array(N);
  let k = 0;
  while (k < N) {
    if (matchedStart[k] >= 0) {
      wordOut[k] = {
        t: canonicalWords[k].text,
        s: matchedStart[k],
        e: matchedEnd[k],
        sc: canonicalWords[k].sc,
      };
      k += 1;
      continue;
    }
    const gapStartIdx = k;
    while (k < N && matchedStart[k] < 0) k += 1;
    const gapEndIdx = k; // exclusive
    const t0 = gapStartIdx > 0 ? wordOut[gapStartIdx - 1].e : firstS;
    const t1 = gapEndIdx < N ? matchedStart[gapEndIdx] : lastS;
    const span = Math.max(0.06 * (gapEndIdx - gapStartIdx), Math.max(0.05, t1 - t0));
    const weights = [];
    let wSum = 0;
    for (let g = gapStartIdx; g < gapEndIdx; g += 1) {
      const w = Math.max(1.5, canonicalWords[g].text.length * 0.65 + (/[.,;:?!]$/.test(canonicalWords[g].text) ? 1.5 : 0.6));
      weights.push(w);
      wSum += w;
    }
    let acc = t0;
    for (let g = gapStartIdx; g < gapEndIdx; g += 1) {
      const wd = (weights[g - gapStartIdx] / Math.max(1, wSum)) * span;
      const ws = Math.min(dur, acc);
      const we = Math.min(dur, Math.max(ws + 0.04, ws + wd));
      wordOut[g] = { t: canonicalWords[g].text, s: ws, e: we, sc: canonicalWords[g].sc };
      acc = we;
    }
  }

  // Enforce strict monotonicity & clamp inside [0, durationSec]
  let prevS = 0;
  for (let w = 0; w < N; w += 1) {
    const s = Math.max(prevS, Math.min(dur - 0.02, wordOut[w].s));
    const e = Math.max(s + 0.03, Math.min(dur, wordOut[w].e));
    wordOut[w].s = Math.round(s * 1000) / 1000;
    wordOut[w].e = Math.round(e * 1000) / 1000;
    prevS = wordOut[w].s;
  }

  const matchRatio = Math.round((matchedCount / N) * 1000) / 1000;
  return { words: wordOut, matchRatio };
}

// ---------------------------------------------------------------------------
// VTT cue parser (last-resort fallback if only segment timestamps available)
// ---------------------------------------------------------------------------

function parseVttToWordHints(vttText, envInfo) {
  const txt = String(vttText || "");
  const cueRx = /(\d{1,2}:)?(\d{2}):(\d{2})[.,](\d{3})\s*-->\s*(\d{1,2}:)?(\d{2}):(\d{2})[.,](\d{3})\s*\n([^\n]+)/g;
  const toSec = (h, m, s, ms) => (Number.parseInt(h || "0", 10) * 3600) + Number.parseInt(m, 10) * 60 + Number.parseInt(s, 10) + Number.parseInt(ms, 10) / 1000;
  const words = [];
  let match;
  while ((match = cueRx.exec(txt)) !== null) {
    const st = toSec(match[1]?.replace(":", ""), match[2], match[3], match[4]);
    const en = Math.min(envInfo.durationSec, Math.max(st + 0.1, toSec(match[5]?.replace(":", ""), match[6], match[7], match[8])));
    const line = match[9].replace(/<[^>]+>/g, " ").trim();
    const toks = line.split(/\s+/).filter(Boolean);
    if (!toks.length) continue;
    const weights = toks.map((t) => Math.max(1.5, t.length));
    const totalW = weights.reduce((a, b) => a + b, 0) || 1;
    let acc = st;
    for (let idx = 0; idx < toks.length; idx += 1) {
      const wd = ((weights[idx] / totalW) * (en - st));
      words.push({
        word: toks[idx],
        norm: normalizeTokenForAlign(toks[idx]),
        start: acc,
        end: acc + wd,
      });
      acc += wd;
    }
  }
  return words;
}

// ---------------------------------------------------------------------------
// Workers AI ASR Runner (`@cf/deepgram/nova-3` -> `@cf/openai/whisper` -> turbo)
// ---------------------------------------------------------------------------

async function transcribeWithWorkersAi(env, wav16kBytes, envInfo) {
  if (!env?.AI) return { ok: false, error: "workers_ai_missing" };
  const errors = [];

  // 1) Deepgram Nova-3 (exact word timestamps in Spanish)
  try {
    const res = await env.AI.run("@cf/deepgram/nova-3", {
      audio: {
        body: new Response(wav16kBytes).body,
        contentType: "audio/wav",
      },
      language: "es",
      punctuate: true,
    });
    const alt = res?.results?.channels?.[0]?.alternatives?.[0];
    const rawWords = Array.isArray(alt?.words) ? alt.words : [];
    const words = rawWords
      .filter((w) => w && w.word && Number.isFinite(Number(w.start)))
      .map((w) => ({
        word: String(w.word),
        norm: normalizeTokenForAlign(w.word),
        start: Math.max(0, Number(w.start)),
        end: Math.max(Number(w.start) + 0.03, Number(w.end ?? w.start + 0.08)),
      }));
    if (words.length >= 3) {
      return { ok: true, aligner: "deepgram-nova-3", words, transcript: String(alt?.transcript || "") };
    }
    errors.push(`nova-3: ${words.length} words`);
  } catch (err) {
    errors.push(`nova-3: ${String(err?.message || err).slice(0, 110)}`);
  }

  // 2) OpenAI Whisper (returns native `words[]` array in Workers AI)
  try {
    const res = await env.AI.run("@cf/openai/whisper", {
      audio: [...wav16kBytes],
    });
    const rawWords = Array.isArray(res?.words) ? res.words : [];
    const words = rawWords
      .filter((w) => w && w.word && Number.isFinite(Number(w.start)))
      .map((w) => ({
        word: String(w.word),
        norm: normalizeTokenForAlign(w.word),
        start: Math.max(0, Number(w.start)),
        end: Math.max(Number(w.start) + 0.03, Number(w.end ?? w.start + 0.08)),
      }));
    if (words.length >= 3) {
      return { ok: true, aligner: "whisper", words, transcript: String(res?.text || "") };
    }
    if (typeof res?.vtt === "string" && res.vtt.includes("-->")) {
      const vttWords = parseVttToWordHints(res.vtt, envInfo);
      if (vttWords.length >= 3) {
        return { ok: true, aligner: "whisper-vtt", words: vttWords, transcript: String(res?.text || "") };
      }
    }
    errors.push(`whisper: ${words.length} words`);
  } catch (err) {
    errors.push(`whisper: ${String(err?.message || err).slice(0, 110)}`);
  }

  // 3) OpenAI Whisper Large V3 Turbo (base64 + VTT cues)
  try {
    const res = await env.AI.run("@cf/openai/whisper-large-v3-turbo", {
      audio: uint8ToBase64(wav16kBytes),
      language: "es",
      task: "transcribe",
    });
    const rawWords = Array.isArray(res?.words) ? res.words : [];
    if (rawWords.length >= 3) {
      const words = rawWords
        .filter((w) => w && w.word && Number.isFinite(Number(w.start)))
        .map((w) => ({
          word: String(w.word),
          norm: normalizeTokenForAlign(w.word),
          start: Math.max(0, Number(w.start)),
          end: Math.max(Number(w.start) + 0.03, Number(w.end ?? w.start + 0.08)),
        }));
      if (words.length >= 3) {
        return { ok: true, aligner: "whisper-turbo", words, transcript: String(res?.text || "") };
      }
    }
    if (typeof res?.vtt === "string" && res.vtt.includes("-->")) {
      const vttWords = parseVttToWordHints(res.vtt, envInfo);
      if (vttWords.length >= 3) {
        return { ok: true, aligner: "whisper-turbo-vtt", words: vttWords, transcript: String(res?.text || "") };
      }
    }
    errors.push("whisper-turbo: sin marcas de tiempo");
  } catch (err) {
    errors.push(`whisper-turbo: ${String(err?.message || err).slice(0, 110)}`);
  }

  return { ok: false, error: errors.join(" | ") };
}

/**
 * Extracts real word-level timestamps directly from a Gemini WAV and aligns them
 * monotonically to the canonical script (`voice_text === subtitle`).
 */
export async function extractRealWordTimingsFromWav(env, wavBytes, canonicalData) {
  if (!canonicalData?.words?.length) return { ok: false, error: "empty_canonical_script" };
  const envInfo = parseWavPcmEnvelope(wavBytes);
  if (!envInfo) return { ok: false, error: "invalid_wav_format" };

  const wav16k = downsampleWavTo16kMono(wavBytes, envInfo);
  const asr = await transcribeWithWorkersAi(env, wav16k, envInfo);
  if (!asr.ok) return { ok: false, error: asr.error || "asr_failed" };

  const { words, matchRatio } = alignCanonicalToAsrWords(canonicalData.words, asr.words, envInfo);
  if (matchRatio < ALIGN_MISMATCH_THRESHOLD) {
    return {
      ok: false,
      mismatched: true,
      matchRatio,
      aligner: asr.aligner,
      asrSample: String(asr.transcript || "").slice(0, 140),
    };
  }

  // Derive exact scene boundaries from real word timestamps
  const sceneCount = Math.max(1, canonicalData.scenes.length);
  const scenes = [];
  for (let scIdx = 0; scIdx < sceneCount; scIdx += 1) {
    let wStart = -1;
    let wEnd = -1;
    for (let i = 0; i < words.length; i += 1) {
      if (words[i].sc === scIdx) {
        if (wStart < 0) wStart = i;
        wEnd = i + 1;
      }
    }
    scenes.push({
      id: canonicalData.scenes[scIdx]?.id || `sc${scIdx + 1}`,
      start: 0,
      end: envInfo.durationSec,
      wordStart: Math.max(0, wStart),
      wordEnd: Math.max(0, wEnd),
    });
  }

  for (let scIdx = 0; scIdx < scenes.length; scIdx += 1) {
    if (scIdx === 0) {
      scenes[scIdx].start = 0;
    } else if (scenes[scIdx].wordEnd > scenes[scIdx].wordStart) {
      scenes[scIdx].start = words[scenes[scIdx].wordStart].s;
    } else {
      scenes[scIdx].start = scenes[scIdx - 1].start;
    }
  }
  for (let scIdx = 0; scIdx < scenes.length; scIdx += 1) {
    if (scIdx < scenes.length - 1) {
      scenes[scIdx].end = Math.max(scenes[scIdx].start + 0.05, scenes[scIdx + 1].start);
    } else {
      scenes[scIdx].end = Math.round(envInfo.durationSec * 1000) / 1000;
    }
    scenes[scIdx].start = Math.round(scenes[scIdx].start * 1000) / 1000;
    scenes[scIdx].end = Math.round(scenes[scIdx].end * 1000) / 1000;
  }

  return {
    ok: true,
    aligner: asr.aligner,
    duration_sec: Math.round(envInfo.durationSec * 1000) / 1000,
    match_ratio: matchRatio,
    script_hash: canonicalData.scriptHash,
    scenes,
    words: words.map((w) => ({ t: w.t, s: w.s, e: w.e, sc: w.sc })),
  };
}

export async function saveAudioAlignment(db, articleId, voiceName, alignment) {
  if (!db || !articleId || !alignment?.ok) return;
  await db
    .prepare(
      `INSERT OR REPLACE INTO audio_alignments
        (article_id, voice_name, script_hash, duration_sec, aligner, match_ratio, scenes_json, words_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      articleId,
      String(voiceName || "Kore"),
      alignment.script_hash,
      alignment.duration_sec,
      alignment.aligner,
      alignment.match_ratio,
      JSON.stringify(alignment.scenes),
      JSON.stringify(alignment.words),
      new Date().toISOString()
    )
    .run();
}

export async function saveVoiceAudioAlignment(db, articleId, voiceName, audioVersion, alignment) {
  if (!db || !articleId || !alignment?.ok) return;
  const safeVoice = String(voiceName || "Kore");
  const safeVer = String(audioVersion || "v8-es");
  const nowIso = new Date().toISOString();
  try {
    await db
      .prepare(
        `INSERT OR REPLACE INTO audio_voice_alignments
          (article_id, voice_name, audio_version, script_hash, duration_sec, aligner, match_ratio, scenes_json, words_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        articleId,
        safeVoice,
        safeVer,
        alignment.script_hash,
        alignment.duration_sec,
        alignment.aligner,
        alignment.match_ratio,
        JSON.stringify(alignment.scenes),
        JSON.stringify(alignment.words),
        nowIso
      )
      .run();
  } catch {
    // Table migration safety
  }
  // Only mirror to legacy `audio_alignments` (keyed by article_id alone) for the default `normal` level
  // so `superficial` or `tecnico` alignments NEVER overwrite or cross-contaminate `normal`.
  if (!safeVer.includes(":")) {
    await saveAudioAlignment(db, articleId, safeVoice, alignment);
  }
}

export function formatAlignmentRow(row) {
  if (!row) return null;
  try {
    const scenes = JSON.parse(row.scenes_json || "[]");
    const words = JSON.parse(row.words_json || "[]");
    if (!Array.isArray(scenes) || !Array.isArray(words) || words.length === 0) return null;
    const audioVersion = String(row.audio_version || "");
    const levelMatch = audioVersion.match(/:(superficial|tecnico)$/);
    const level = levelMatch ? levelMatch[1] : "normal";
    return {
      script_hash: row.script_hash,
      duration_sec: Number(row.duration_sec || 0),
      aligner: String(row.aligner || ""),
      match_ratio: Number(row.match_ratio || 0),
      voice_name: String(row.voice_name || ""),
      audio_version: audioVersion,
      level,
      scenes,
      words,
    };
  } catch {
    return null;
  }
}

export async function readVoiceAudioAlignment(db, articleId, voiceName = "", audioVersion = "", expectedScriptHash = "") {
  if (!db || !articleId) return null;
  const safeVoice = String(voiceName || "").trim();
  const safeVer = String(audioVersion || "").trim();
  if (safeVoice) {
    try {
      const row = safeVer
        ? await db
            .prepare(
              `SELECT article_id, voice_name, audio_version, script_hash, duration_sec, aligner, match_ratio, scenes_json, words_json
               FROM audio_voice_alignments
               WHERE article_id = ? AND voice_name = ? AND audio_version = ?
               LIMIT 1`
            )
            .bind(articleId, safeVoice, safeVer)
            .first()
        : await db
            .prepare(
              `SELECT article_id, voice_name, audio_version, script_hash, duration_sec, aligner, match_ratio, scenes_json, words_json
               FROM audio_voice_alignments
               WHERE article_id = ? AND voice_name = ?
               ORDER BY created_at DESC
               LIMIT 1`
            )
            .bind(articleId, safeVoice)
            .first();
      if (row) {
        if (!expectedScriptHash || row.script_hash === expectedScriptHash) {
          return formatAlignmentRow(row);
        }
      }
    } catch {
      // Fallback below
    }
  }
  return null;
}

export async function readAudioAlignment(db, articleId, expectedScriptHash = "", expectedVoiceName = "") {
  if (!db || !articleId) return null;
  try {
    const row = await db
      .prepare(
        `SELECT article_id, voice_name, script_hash, duration_sec, aligner, match_ratio, scenes_json, words_json
         FROM audio_alignments WHERE article_id = ? LIMIT 1`
      )
      .bind(articleId)
      .first();
    if (!row) return null;
    if (expectedScriptHash && row.script_hash !== expectedScriptHash) return null;
    if (expectedVoiceName && String(row.voice_name || "") !== String(expectedVoiceName)) return null;
    return formatAlignmentRow(row);
  } catch {
    return null;
  }
}
