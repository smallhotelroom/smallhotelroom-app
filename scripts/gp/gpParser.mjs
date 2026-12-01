/**
 * @file scripts/gp/gpParser.mjs
 * @version 1.2.0
 * Headless Guitar Pro (.gp, .gp5, .gp4, .gp3, .gpx) parser powered by @coderline/alphatab.
 * Unrolls repeats, extracts metadata/tuning/capo, identifies chords & custom voicings
 * using Small Hotel Room's chordHarmony schema, supports chord-source modes (auto|chords|tab),
 * and stitches cross-bar lyrics while tracking vocal-track rest gaps.
 */
import fs from 'node:fs';
import {
  SHARP_NOTES,
  GUITAR_OPEN_MIDI,
  suggestChordsForVoicing,
  formatFretsCompact,
  formatDurationSeconds,
} from '../../src/shared/songSchema.js';
import { parseChordToken } from '../../src/shared/chordTransposer.js';

export const __version__ = '1.2.0';

export const VALID_CHORD_SOURCES = new Set(['auto', 'chords', 'tab']);

let cachedAlphaTab = null;

async function loadAlphaTab() {
  if (cachedAlphaTab) return cachedAlphaTab;
  try {
    const mod = await import('@coderline/alphatab');
    cachedAlphaTab = mod.default || mod;
    return cachedAlphaTab;
  } catch {
    throw new Error(
      `Missing optional tool dependency '@coderline/alphatab'.\n` +
        `Install it with: npm install -D @coderline/alphatab`
    );
  }
}

export async function loadGpScore(filePath) {
  const alphaTab = await loadAlphaTab();
  const bytes = new Uint8Array(fs.readFileSync(filePath));
  const settings = new alphaTab.Settings();
  return alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, settings);
}

/**
 * Converts AlphaTab's high-to-low tuning array (e.g. [64, 59, 55, 50, 45, 40])
 * into SHR's low-to-high format (6E -> 1e) and detects custom tunings.
 */
function extractTuningInfo(staff) {
  const raw = Array.isArray(staff?.tuning) ? [...staff.tuning] : [];
  if (raw.length !== 6) {
    return { isCustom: false, tuningStr: null, openMidis: [...GUITAR_OPEN_MIDI] };
  }
  // AlphaTab stores tuning from highest string (1e) to lowest (6E)
  const lowToHigh = raw.reverse();
  const isStandard = lowToHigh.every((m, idx) => m === GUITAR_OPEN_MIDI[idx]);
  if (isStandard) {
    return { isCustom: false, tuningStr: null, openMidis: lowToHigh };
  }

  const noteTokens = lowToHigh.map((midi) => {
    const pc = ((midi % 12) + 12) % 12;
    return SHARP_NOTES[pc];
  });
  return {
    isCustom: true,
    tuningStr: noteTokens.join(' '),
    openMidis: lowToHigh,
  };
}

function getChordMap(staff) {
  const map = new Map();
  if (!staff?.chords) return map;
  if (staff.chords instanceof Map) {
    for (const [k, v] of staff.chords.entries()) map.set(String(k), v);
  } else if (typeof staff.chords === 'object') {
    for (const [k, v] of Object.entries(staff.chords)) map.set(String(k), v);
  }
  return map;
}

export function listTracks(score) {
  return (score.tracks || []).map((track, idx) => {
    const staff = track.staves?.[0];
    const stringCount = staff?.tuning?.length || 0;
    const isPercussion = Boolean(track.playbackInfo?.program === 0 && staff?.isPercussion);
    const chordCount = getChordMap(staff).size;
    let polyphonicBeats = 0;
    let lyricCount = 0;

    for (const bar of staff?.bars || []) {
      const voice = bar.voices?.[0];
      if (!voice) continue;
      for (const beat of voice.beats || []) {
        if ((beat.notes?.length || 0) >= 3) polyphonicBeats++;
        if (Array.isArray(beat.lyrics) && beat.lyrics.some((l) => l && l.trim())) {
          lyricCount++;
        }
      }
    }

    return {
      index: idx,
      name: track.name || `Track ${idx + 1}`,
      stringCount,
      isPercussion,
      capo: staff?.capo || 0,
      tuning: extractTuningInfo(staff).tuningStr || 'Standard (E A D G B e)',
      chordCount,
      polyphonicBeats,
      lyricCount,
    };
  });
}

export function selectTrack(score, trackSelector = null) {
  const summaries = listTracks(score);
  if (summaries.length === 0) {
    throw new Error('Guitar Pro file contains no tracks.');
  }

  if (trackSelector !== null && trackSelector !== undefined && String(trackSelector).trim() !== '') {
    const raw = String(trackSelector).trim();
    if (/^\d+$/.test(raw)) {
      const idx = parseInt(raw, 10);
      if (idx >= 0 && idx < score.tracks.length) return score.tracks[idx];
      throw new Error(`Track index ${idx} out of range (0..${score.tracks.length - 1}).`);
    }
    const lower = raw.toLowerCase();
    const matched = score.tracks.find((t) => (t.name || '').toLowerCase().includes(lower));
    if (matched) return matched;
    throw new Error(`No track matching '${raw}'. Use --list-tracks to inspect available tracks.`);
  }

  // Auto-pick best 6-string rhythm/chord guitar track
  let bestIdx = 0;
  let bestScore = -1;
  for (const s of summaries) {
    if (s.isPercussion) continue;
    let rank = 0;
    if (s.stringCount === 6) rank += 50;
    rank += s.chordCount * 10;
    rank += Math.min(s.polyphonicBeats, 100);
    if (/rhythm|acoustic|chord|guitar|gtr/i.test(s.name)) rank += 15;
    if (/bass|drum|vocal|lead|solo/i.test(s.name)) rank -= 20;
    if (rank > bestScore) {
      bestScore = rank;
      bestIdx = s.index;
    }
  }
  return score.tracks[bestIdx];
}

/**
 * Unrolls Guitar Pro master bars (repeats & alternate endings) into a flat playback order.
 */
export function unrollMasterBars(masterBars = []) {
  const order = [];
  let i = 0;
  let repeatStartIdx = 0;
  const repeatCounters = new Map();
  const maxSafetySteps = Math.max(masterBars.length * 12, 2000);

  while (i < masterBars.length && order.length < maxSafetySteps) {
    const mb = masterBars[i];
    if (mb.isRepeatStart) {
      repeatStartIdx = i;
    }

    // Check alternate ending bitmask if present
    const passNum = (repeatCounters.get(repeatStartIdx) || 0) + 1;
    if (mb.alternateEndings && mb.alternateEndings > 0) {
      const bit = 1 << (passNum - 1);
      if ((mb.alternateEndings & bit) === 0) {
        i++;
        continue;
      }
    }

    order.push(i);

    if (mb.repeatCount && mb.repeatCount > 1) {
      const done = (repeatCounters.get(i) || 0) + 1;
      if (done < mb.repeatCount) {
        repeatCounters.set(i, done);
        repeatCounters.set(repeatStartIdx, done);
        i = repeatStartIdx;
        continue;
      } else {
        repeatCounters.delete(i);
        repeatCounters.delete(repeatStartIdx);
      }
    }
    i++;
  }

  return order;
}

function sanitizeChordName(rawName) {
  if (!rawName || typeof rawName !== 'string') return null;
  let cleaned = rawName.trim().replace(/\s+/g, '');
  cleaned = cleaned.replace(/^([A-G][#b]?)min(?!aj)/, '$1m');
  cleaned = cleaned.replace(/^([A-G][#b]?)M(?!aj|7|9)/, '$1');
  if (parseChordToken(cleaned)) return cleaned;
  return null;
}

function extractFretsFromBeat(beat, stringCount = 6) {
  if (!beat || beat.isRest || !beat.notes?.length) return null;
  const frets = new Array(stringCount).fill(-1);
  let active = 0;

  for (const note of beat.notes) {
    if (note.isDead) continue;
    // AlphaTab note.string is 1-based where 1 = lowest string (6E), 6 = highest (1e)
    const idx = note.string - 1;
    if (idx >= 0 && idx < stringCount && typeof note.fret === 'number' && note.fret >= 0) {
      frets[idx] = note.fret;
      active++;
    }
  }
  return active >= 2 ? frets : null;
}

function extractDiagramFrets(chordObj, stringCount = 6) {
  if (!chordObj || !Array.isArray(chordObj.strings) || chordObj.strings.length !== stringCount) {
    return null;
  }
  // AlphaTab chord.strings is high-to-low; reverse to low-to-high (6E -> 1e)
  const frets = [...chordObj.strings].reverse().map((f) => (typeof f === 'number' && f >= 0 ? f : -1));
  return frets.some((f) => f >= 0) ? frets : null;
}

function isStaccatoOrStopBeat(beat) {
  if (!beat || beat.isRest) return false;
  const notes = beat.notes || [];
  if (notes.length === 0) return false;
  const hasStaccato = notes.some((n) => n.isStaccato || n.accentuated > 0);
  const allDead = notes.every((n) => n.isDead);
  return hasStaccato || allDead;
}

/**
 * Extracts lyrics from the vocal/lyric track aligned to unrolled bar steps.
 * - Replaces GP '+' word-join markers with spaces
 * - Stitches '-' hyphenated syllables across beats AND across barlines
 * - Tracks exact vocal activity per bar (`activeLyricSteps`) for stanza gap detection
 */
function collectScoreLyrics(score, unrolledIndices) {
  const lyricTracks = (score.tracks || []).filter((t) =>
    t.staves?.[0]?.bars?.some((b) =>
      b.voices?.[0]?.beats?.some((bt) => Array.isArray(bt.lyrics) && bt.lyrics.some((l) => l?.trim()))
    )
  );
  if (lyricTracks.length === 0) {
    return { lyricsByStep: new Map(), activeLyricSteps: new Set() };
  }

  const staff = lyricTracks[0].staves[0];
  const barVisitCounts = new Map();
  const rawTokens = [];
  const activeLyricSteps = new Set();

  for (let step = 0; step < unrolledIndices.length; step++) {
    const barIdx = unrolledIndices[step];
    const visitIdx = barVisitCounts.get(barIdx) || 0;
    barVisitCounts.set(barIdx, visitIdx + 1);

    const bar = staff.bars?.[barIdx];
    for (const beat of bar?.voices?.[0]?.beats || []) {
      if (!Array.isArray(beat.lyrics) || beat.lyrics.length === 0) continue;

      let chosen = null;
      if (beat.lyrics[visitIdx] && beat.lyrics[visitIdx].trim()) {
        chosen = beat.lyrics[visitIdx];
      } else if (visitIdx === 0 || beat.lyrics.length === 1) {
        chosen = beat.lyrics.find((l) => l && l.trim()) || null;
      }

      if (!chosen) continue;

      // In Guitar Pro, '+' binds multiple words onto one note -> convert to space
      const normalized = chosen.replace(/\+/g, ' ').replace(/\s+/g, ' ').trim();
      if (!normalized || /^[-+]+$/.test(normalized)) continue;

      activeLyricSteps.add(step);
      rawTokens.push({ step, text: normalized });
    }
  }

  // Stitch hyphenated syllables across beats and barlines
  const stitched = [];
  for (const tok of rawTokens) {
    const prev = stitched.length > 0 ? stitched[stitched.length - 1] : null;
    const prevEndsHyphen = Boolean(prev && prev.text.endsWith('-'));
    const currStartsHyphen = tok.text.startsWith('-');

    if (prev && (prevEndsHyphen || currStartsHyphen)) {
      const left = prev.text.replace(/-+$/, '');
      const right = tok.text.replace(/^-+/, '');
      prev.text = `${left}${right}`;
    } else {
      stitched.push({ step: tok.step, text: tok.text });
    }
  }

  const lyricsByStep = new Map();
  for (const item of stitched) {
    // Strip any stray trailing/leading hyphens left at phrase boundaries
    const cleanWord = item.text.replace(/^-+|-+$/g, '').trim();
    if (!cleanWord) continue;
    const existing = lyricsByStep.get(item.step);
    lyricsByStep.set(item.step, existing ? `${existing} ${cleanWord}` : cleanWord);
  }

  return { lyricsByStep, activeLyricSteps };
}

export async function parseGpFile(
  filePath,
  { trackSelector = null, chordSource = 'auto' } = {}
) {
  const normalizedSource = String(chordSource || 'auto').trim().toLowerCase();
  if (!VALID_CHORD_SOURCES.has(normalizedSource)) {
    throw new Error(
      `Invalid --chord-source '${chordSource}'. Expected one of: auto, chords, tab.`
    );
  }

  const score = await loadGpScore(filePath);
  const track = selectTrack(score, trackSelector);
  const staff = track.staves?.[0];
  const stringCount = staff?.tuning?.length || 6;
  const tuningInfo = extractTuningInfo(staff);
  const chordMap = getChordMap(staff);
  const masterBars = score.masterBars || [];
  const unrolledIndices = unrollMasterBars(masterBars);
  const { lyricsByStep, activeLyricSteps } = collectScoreLyrics(score, unrolledIndices);

  const initialBpm = score.tempo || masterBars[0]?.tempoAutomation?.value || null;
  const firstMb = masterBars[0];
  const timeSig =
    firstMb?.timeSignatureNumerator && firstMb?.timeSignatureDenominator
      ? `${firstMb.timeSignatureNumerator}/${firstMb.timeSignatureDenominator}`
      : null;

  // Estimate duration in seconds across unrolled master bars
  let currentBpm = initialBpm || 120;
  let totalSeconds = 0;
  const barEvents = [];

  let lastExplicitChordName = null;
  let lastExplicitVoicing = null;

  for (let step = 0; step < unrolledIndices.length; step++) {
    const barIdx = unrolledIndices[step];
    const mb = masterBars[barIdx];
    if (mb?.tempoAutomation?.value) {
      currentBpm = mb.tempoAutomation.value;
    }
    const num = mb?.timeSignatureNumerator || 4;
    const den = mb?.timeSignatureDenominator || 4;
    const quarterBeats = num * (4 / den);
    totalSeconds += (quarterBeats / currentBpm) * 60;

    const bar = staff?.bars?.[barIdx];
    const voice = bar?.voices?.[0];
    const beats = voice?.beats || [];
    const sectionName = mb?.section?.text?.trim() || mb?.section?.marker?.trim() || null;

    let chordName = null;
    let voicingFrets = null;
    let isRest = true;
    let isStaccato = false;

    const allowExplicit = normalizedSource === 'auto' || normalizedSource === 'chords';
    const allowTab = normalizedSource === 'auto' || normalizedSource === 'tab';

    for (const beat of beats) {
      if (beat.isRest) continue;
      isRest = false;

      if (allowExplicit) {
        const explicitChordObj =
          beat.chord || (beat.chordId ? chordMap.get(String(beat.chordId)) : null);
        if (explicitChordObj && !chordName) {
          chordName = sanitizeChordName(explicitChordObj.name);
          voicingFrets = extractDiagramFrets(explicitChordObj, stringCount);
        }
      }

      if (allowTab) {
        const playedFrets = extractFretsFromBeat(beat, stringCount);
        if (playedFrets && !voicingFrets) {
          voicingFrets = playedFrets;
        }

        if (!chordName && playedFrets && stringCount === 6) {
          const suggestions = suggestChordsForVoicing(playedFrets, 'guitar', {
            maxResults: 1,
            customTuningStr: tuningInfo.tuningStr,
          });
          if (suggestions.length > 0 && suggestions[0].confidence >= 75) {
            chordName = suggestions[0].chord;
          }
        }
      }

      if (isStaccatoOrStopBeat(beat)) {
        isStaccato = true;
      }
    }

    // In 'chords' mode, carry forward the last explicit GP chord across non-rest bars
    if (normalizedSource === 'chords') {
      if (isRest) {
        lastExplicitChordName = null;
        lastExplicitVoicing = null;
      } else if (chordName) {
        lastExplicitChordName = chordName;
        lastExplicitVoicing = voicingFrets;
      } else if (lastExplicitChordName) {
        chordName = lastExplicitChordName;
        voicingFrets = lastExplicitVoicing;
      }
    }

    // If the bar had sounding notes followed by rests on remaining beats, treat as accent/stop `!`
    const nonRestBeats = beats.filter((b) => !b.isRest);
    const restBeats = beats.filter((b) => b.isRest);
    if (nonRestBeats.length === 1 && restBeats.length > 0) {
      isStaccato = true;
    }

    barEvents.push({
      step,
      barIndex: barIdx,
      section: sectionName,
      isRest: isRest || !chordName,
      chordName,
      isStaccato,
      voicingFrets: voicingFrets && stringCount === 6 ? voicingFrets : null,
      voicingCompact: voicingFrets && stringCount === 6 ? formatFretsCompact(voicingFrets) : null,
      lyric: lyricsByStep.get(step) || null,
      hasLyricBeat: activeLyricSteps.has(step),
    });
  }

  return {
    metadata: {
      title: score.title?.trim() || null,
      artist: score.artist?.trim() || null,
      album: score.album?.trim() || null,
      author: score.music?.trim() || score.words?.trim() || null,
      bpm: initialBpm ? Math.round(initialBpm) : null,
      capo: staff?.capo > 0 ? staff.capo : null,
      duration: formatDurationSeconds(totalSeconds),
      time_signature: timeSig,
      tuning: tuningInfo.isCustom ? tuningInfo.tuningStr : null,
    },
    trackInfo: {
      index: track.index,
      name: track.name,
      stringCount,
    },
    chordSource: normalizedSource,
    barEvents,
  };
}
