/**
 * @file scripts/gp/mdFormatter.mjs
 * @version 1.1.0
 * Formats parsed Guitar Pro song events into Small Hotel Room canonical Markdown:
 * - Alphabetically sorted YAML frontmatter
 * - `(...)` chord groups (default: 4 bars/group, 2 groups/line, double-space separator)
 * - Optional section headers (`--enable-sections`, disabled by default)
 * - Rough-draft lyrics with `[choir]` bracket conversion and automatic stanza breaks from vocal gaps
 * - Auto-generated `## Chords` section for non-default guitar voicings
 */
import {
  getDefaultPostureForChord,
  formatFretsCompact,
  parseFingeringDefinitionLine,
} from '../../src/shared/songSchema.js';
import {
  parseChordToken,
  isValidParenChordGroup,
  deduceSongKey,
} from '../../src/shared/chordTransposer.js';

export const __version__ = '1.1.0';

function formatYamlValue(val) {
  if (typeof val === 'number') return String(val);
  const str = String(val);
  if (/[:#[\]{}&*!|>'"%@`]/.test(str) || str.startsWith(' ') || str.endsWith(' ')) {
    return JSON.stringify(str);
  }
  return str;
}

function formatLyricLine(rawText) {
  if (!rawText) return '';
  return rawText
    .replace(/\(/g, '[')
    .replace(/\)/g, ']')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildFrontmatterBlock(metadata, deducedKey) {
  const fm = {};
  if (metadata.album) fm.album = metadata.album;
  if (metadata.author) fm.author = metadata.author;
  if (metadata.bpm) fm.bpm = metadata.bpm;
  if (metadata.capo) fm.capo = metadata.capo;
  if (metadata.duration) fm.duration = metadata.duration;
  if (deducedKey) fm.key = deducedKey;
  if (metadata.time_signature && metadata.time_signature !== '4/4') {
    fm.time_signature = metadata.time_signature;
  }
  if (metadata.tuning) fm.tuning = metadata.tuning;

  // Strict alphabetical key order required by frontmatterSchema.js
  const sortedKeys = Object.keys(fm).sort();
  if (sortedKeys.length === 0) return '';

  const lines = ['---'];
  for (const k of sortedKeys) {
    lines.push(`${k}: ${formatYamlValue(fm[k])}`);
  }
  lines.push('---');
  return lines.join('\n');
}

function collectCustomVoicings(barEvents, customTuningStr) {
  const customMap = new Map();

  for (const ev of barEvents) {
    if (!ev.chordName || !ev.voicingFrets || ev.voicingFrets.length !== 6) continue;
    if (customMap.has(ev.chordName)) continue;

    const parsed = parseChordToken(ev.chordName);
    if (!parsed) continue;

    const defPosture = getDefaultPostureForChord(
      parsed.rootSemitone,
      parsed.quality,
      parsed.bassSemitone,
      'guitar',
      customTuningStr
    );

    const actualCompact = formatFretsCompact(ev.voicingFrets);
    const defaultCompact = customTuningStr
      ? defPosture?.customFretsStr
      : defPosture?.stdFretsStr;

    if (!actualCompact || actualCompact === defaultCompact) continue;

    // Validate against SHR's strict fingering harmony rules before emitting
    const candidateLine = `${ev.chordName}: ${actualCompact}`;
    const check = parseFingeringDefinitionLine(candidateLine, customTuningStr);
    if (check && check.valid) {
      customMap.set(ev.chordName, actualCompact);
    }
  }

  return [...customMap.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

export function formatSongMarkdown(
  parsedGp,
  {
    groupSize = 4,
    groupsPerLine = 2,
    enableSections = false,
    includeLyrics = true,
    stanzaGapBars = 2,
  } = {}
) {
  const { metadata, barEvents } = parsedGp;

  // Trim trailing all-rest bars
  let lastActiveIdx = barEvents.length - 1;
  while (lastActiveIdx >= 0 && barEvents[lastActiveIdx].isRest) {
    lastActiveIdx--;
  }
  const activeBars = barEvents.slice(0, lastActiveIdx + 1);
  const songHasAnyLyrics = includeLyrics && activeBars.some((b) => b.hasLyricBeat || b.lyric);

  // Split into chunks by section (if sections enabled) or one continuous stream
  const chunks = [];
  let currentChunk = { section: null, bars: [] };
  for (const bar of activeBars) {
    if (enableSections && bar.section && currentChunk.bars.length > 0) {
      chunks.push(currentChunk);
      currentChunk = { section: bar.section, bars: [] };
    } else if (enableSections && bar.section && !currentChunk.section) {
      currentChunk.section = bar.section;
    }
    currentChunk.bars.push(bar);
  }
  if (currentChunk.bars.length > 0) {
    chunks.push(currentChunk);
  }

  const bodyLines = [];

  for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
    const chunk = chunks[cIdx];
    if (cIdx > 0) bodyLines.push('');
    if (enableSections && chunk.section) {
      bodyLines.push(`[${chunk.section}]`);
    }

    const groups = [];
    for (let i = 0; i < chunk.bars.length; i += groupSize) {
      const slice = chunk.bars.slice(i, i + groupSize);
      const tokens = slice.map((b) => {
        if (b.isRest || !b.chordName) return '..';
        return b.isStaccato ? `${b.chordName}!` : b.chordName;
      });

      const inner = tokens.join('  ');
      const hasAnyChord = slice.some((b) => !b.isRest && b.chordName);
      if (!hasAnyChord) continue;

      if (isValidParenChordGroup(inner)) {
        const lyrics = includeLyrics
          ? slice.map((b) => b.lyric).filter(Boolean).join(' ')
          : '';
        groups.push({
          chordGroup: `(${inner})`,
          lyric: lyrics,
          bars: slice,
        });
      }
    }

    let prevLineHasLyrics = null;
    let prevLastLyricStep = null;

    for (let i = 0; i < groups.length; i += groupsPerLine) {
      const lineSlice = groups.slice(i, i + groupsPerLine);
      const lineBars = lineSlice.flatMap((g) => g.bars);
      const lineLyric = includeLyrics
        ? formatLyricLine(lineSlice.map((g) => g.lyric).filter(Boolean).join(' '))
        : '';

      const firstLyricBar = lineBars.find((b) => b.hasLyricBeat || b.lyric);
      const lastLyricBar = [...lineBars].reverse().find((b) => b.hasLyricBeat || b.lyric);
      const lineHasLyrics = Boolean(firstLyricBar || lineLyric);

      if (songHasAnyLyrics && prevLineHasLyrics !== null) {
        const instrumentalTransition = prevLineHasLyrics !== lineHasLyrics;
        const vocalGapCount =
          prevLineHasLyrics && lineHasLyrics && prevLastLyricStep !== null && firstLyricBar
            ? firstLyricBar.step - prevLastLyricStep - 1
            : 0;

        if (instrumentalTransition || vocalGapCount >= stanzaGapBars) {
          bodyLines.push('');
        }
      }

      bodyLines.push(lineSlice.map((g) => g.chordGroup).join('  '));

      if (lineLyric) {
        bodyLines.push(lineLyric);
      }

      prevLineHasLyrics = lineHasLyrics;
      if (lastLyricBar) {
        prevLastLyricStep = lastLyricBar.step;
      }
    }
  }

  const bodyText = bodyLines.join('\n').trim();
  const deducedKey = deduceSongKey(bodyText);
  const frontmatter = buildFrontmatterBlock(metadata, deducedKey);
  const customVoicings = collectCustomVoicings(activeBars, metadata.tuning);

  const sections = [];
  if (frontmatter) sections.push(frontmatter);
  if (bodyText) sections.push(bodyText);

  if (customVoicings.length > 0) {
    const chordLines = ['## Chords', ...customVoicings.map(([name, frets]) => `${name}: ${frets}`)];
    sections.push(chordLines.join('\n'));
  }

  return sections.join('\n\n') + '\n';
}
