/**
 * @file src/shared/songEditorUtils.js
 * @version 1.0.0
 * Pure helpers for SongEditorScreen: metadata defaults, single-space chord detection
 * & auto-fix, and YAML-frontmatter Markdown serialization.
 */
import {
    DIRECTIVE_PAREN_REGEX,
    formatDurationSeconds,
} from './songSchema.js';
import {
    isValidParenChordGroup,
    parseChordToken,
} from './chordTransposer';

export const __version__ = '1.0.0';

export const EMPTY_META_FORM = {
    name: '',
    band_name: '',
    key: '',
    capo: '',
    bpm: '',
    tuning: '',
    album: '',
    track: '',
    duration: '',
    time_signature: '',
    lang: '',
    author: '',
    writer: '',
    featuring: '',
    init_note: '',
    highest: '',
    falsetto: '',
    spotify: '',
    youtube: '',
    url: '',
    license: '',
    isrc: '',
};

const CHORD_MODIFIER_WORDS = new Set([
    '_',
    '!',
    '..',
    '...',
    'arp',
    'riff',
    'notes',
    'palm',
    'mute',
]);

/**
 * Checks whether a parenthetical group looks like chords separated by single spaces
 * (e.g. `(G D Em C)`) and returns the double-spaced fix (`G  D  Em  C`), or `null`.
 */
export function suggestDoubleSpaceChordFix(inner) {
    if (!inner || !inner.includes(' ')) return null;
    if (DIRECTIVE_PAREN_REGEX.test(inner)) return null;
    if (isValidParenChordGroup(inner)) return null;

    const trimmed = inner.trim();
    if (!trimmed) return null;

    const tokens = trimmed.split(/\s+/);
    if (tokens.length < 2) return null;

    let chordCount = 0;
    for (const tok of tokens) {
        const cleanTok = tok.replace(/:$/, '');
        if (parseChordToken(cleanTok) !== null) {
            chordCount++;
        } else if (!CHORD_MODIFIER_WORDS.has(tok.toLowerCase())) {
            return null;
        }
    }
    if (chordCount === 0) return null;

    // Keep "palm mute" together as a single space, double-space everything else
    const fixedParts = [];
    for (let i = 0; i < tokens.length; i++) {
        if (
            tokens[i].toLowerCase() === 'palm' &&
            tokens[i + 1]?.toLowerCase() === 'mute'
        ) {
            fixedParts.push('palm mute');
            i++;
        } else {
            fixedParts.push(tokens[i]);
        }
    }
    const candidate = fixedParts.join('  ');
    return isValidParenChordGroup(candidate) ? candidate : null;
}

export function findSingleSpaceChordIssues(contents) {
    const issues = [];
    const lines = String(contents || '').replace(/\r\n/g, '\n').split('\n');
    let inMainSection = true;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.startsWith('##')) {
            inMainSection = false;
            continue;
        }
        if (!inMainSection) continue;

        const re = /\(([^()]+)\)/g;
        let match;
        while ((match = re.exec(line)) !== null) {
            const fixed = suggestDoubleSpaceChordFix(match[1]);
            if (fixed) {
                issues.push({
                    line: i + 1,
                    found: `(${match[1]})`,
                    suggested: `(${fixed})`,
                });
            }
        }
    }
    return issues;
}

export function autoFixDoubleSpaceChords(contents) {
    const lines = String(contents || '').replace(/\r\n/g, '\n').split('\n');
    let inMainSection = true;
    return lines
        .map((line) => {
            if (line.startsWith('##')) {
                inMainSection = false;
                return line;
            }
            if (!inMainSection) return line;
            return line.replace(/\(([^()]+)\)/g, (full, inner) => {
                const fixed = suggestDoubleSpaceChordFix(inner);
                return fixed ? `(${fixed})` : full;
            });
        })
        .join('\n');
}

export function formatYamlScalar(val) {
    const str = String(val);
    if (/[:#[\]{}&*!|>'"%@`]|^\s|\s$/.test(str)) {
        return JSON.stringify(str);
    }
    return str;
}

export function buildSongMarkdownFile(form, contents, durationSeconds) {
    const fm = {};
    if (form.album.trim()) fm.album = form.album.trim();
    if (form.author.trim()) fm.author = form.author.trim();
    if (form.bpm.trim() && !Number.isNaN(Number(form.bpm))) {
        fm.bpm = Number(form.bpm);
    }
    const capoNum =
        form.capo.trim() !== '' && !Number.isNaN(Number(form.capo))
            ? Number(form.capo)
            : 0;
    if (capoNum > 0) fm.capo = capoNum;
    if (capoNum < 0) fm.drop = -capoNum;
    if (durationSeconds) {
        const formattedDur = formatDurationSeconds(durationSeconds);
        if (formattedDur) fm.duration = formattedDur;
    }
    if (form.falsetto.trim()) fm.falsetto = form.falsetto.trim();
    if (form.featuring.trim()) fm.featuring = form.featuring.trim();
    if (form.highest.trim()) fm.highest = form.highest.trim();
    if (form.init_note.trim()) fm.initNote = form.init_note.trim();
    if (form.isrc.trim()) fm.isrc = form.isrc.trim();
    if (form.key.trim()) fm.key = form.key.trim();
    if (form.lang.trim()) fm.lang = form.lang.trim();
    if (form.license.trim()) fm.license = form.license.trim();
    if (form.spotify.trim()) fm.spotify = form.spotify.trim();
    if (form.time_signature.trim()) fm.time_signature = form.time_signature.trim();
    if (form.track.trim() && !Number.isNaN(Number(form.track))) {
        fm.track = Number(form.track);
    }
    if (form.tuning.trim()) fm.tuning = form.tuning.trim();
    if (form.url.trim()) fm.url = form.url.trim();
    if (form.writer.trim() && form.writer.trim() !== form.author.trim()) {
        fm.writer = form.writer.trim();
    }
    if (form.youtube.trim()) fm.youtube = form.youtube.trim();

    const sortedKeys = Object.keys(fm).sort();
    const cleanedBody = String(contents || '')
        .replace(/\r\n/g, '\n')
        .replace(/[\s\n]+$/, '');

    if (sortedKeys.length === 0) {
        return `${cleanedBody}\n`;
    }

    const yamlLines = sortedKeys.map((k) => `${k}: ${formatYamlScalar(fm[k])}`);
    return `---\n${yamlLines.join('\n')}\n---\n\n${cleanedBody}\n`;
}
