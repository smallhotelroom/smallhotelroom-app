/**
 * @file src/screens/SongEditorScreen.jsx
 * @version 1.0.0
 * Hybrid Song Creator & Editor with live non-blocking SHR linter,
 * single-space chord detector & one-tap Auto-Fix, mobile quick-insert bar,
 * Live Sheet Preview, `.db` Telegram patch export, `.md` export, and Revert/Delete.
 */
import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
    AlertTriangle,
    ArrowLeft,
    ChevronDown,
    ChevronUp,
    Download,
    Eye,
    FileText,
    Pencil,
    RotateCcw,
    Save,
    Sparkles,
    Trash2,
} from 'lucide-react';
import { AppContext } from '../shared/AppContext';
import executeQuery, {
    exportSongToDb,
    getSongEditStatus,
    revertOrDeleteSong,
    saveCustomSong,
} from '../shared/database';
import {
    sanitizeExportFileName,
    saveOrShareBinaryFile,
} from '../shared/fileExport';
import {
    DIRECTIVE_PAREN_REGEX,
    formatDurationSeconds,
    getSyntaxPalette,
    parseDurationSeconds,
    parseInstrumentTuning,
    validateMarkdownSections,
} from '../shared/songSchema.js';
import {
    isValidParenChordGroup,
    parseChordToken,
} from '../shared/chordTransposer';
import { parseSongSections } from '../shared/songSections';
import { deduceShrSongUseFlats } from '../shared/crawlerTransposer';
import { buildSongSheetElements } from '../components/songSheetRenderer';

export const __version__ = '1.0.0';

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
function suggestDoubleSpaceChordFix(inner) {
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

function findSingleSpaceChordIssues(contents) {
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

function autoFixDoubleSpaceChords(contents) {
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

function formatYamlScalar(val) {
    const str = String(val);
    if (/[:#[\]{}&*!|>'"%@`]|^\s|\s$/.test(str)) {
        return JSON.stringify(str);
    }
    return str;
}

function buildSongMarkdownFile(form, durationSeconds) {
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
    const cleanedBody = String(form.contents || '')
        .replace(/\r\n/g, '\n')
        .replace(/[\s\n]+$/, '');

    if (sortedKeys.length === 0) {
        return `${cleanedBody}\n`;
    }

    const yamlLines = sortedKeys.map((k) => `${k}: ${formatYamlScalar(fm[k])}`);
    return `---\n${yamlLines.join('\n')}\n---\n\n${cleanedBody}\n`;
}

const EMPTY_FORM = {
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
    contents: '',
};

export default function SongEditorScreen({ routeParams = {}, onReplace, onBack }) {
    const editingSongId =
        routeParams.songId !== undefined && routeParams.songId !== null
            ? routeParams.songId
            : null;
    const isNewSong = editingSongId === null;

    const {
        colorTheme = 'basic',
        darkMode,
        defaultFontSize = 14,
        bumpDbRevision,
    } = useContext(AppContext);

    const [form, setForm] = useState(() => ({
        ...EMPTY_FORM,
        band_name: routeParams.defaultBandName || '',
    }));
    const [existingBands, setExistingBands] = useState([]);
    const [editStatus, setEditStatus] = useState({
        existsInBuiltin: false,
        hasRwOverride: false,
        isCustomOnly: true,
    });
    const [mode, setMode] = useState('edit'); // 'edit' | 'preview'
    const [moreMetaOpen, setMoreMetaOpen] = useState(false);
    const [lintExpanded, setLintExpanded] = useState(false);
    const [saving, setSaving] = useState(false);
    const [exporting, setExporting] = useState(false);
    const [errorMsg, setErrorMsg] = useState('');

    const textareaRef = useRef(null);

    useEffect(() => {
        let isMounted = true;
        executeQuery('SELECT name FROM bands ORDER BY LOWER(name) ASC;')
            .then((res) => {
                if (isMounted) {
                    setExistingBands(res.rows._array.map((r) => r.name));
                }
            })
            .catch(() => {});
        return () => {
            isMounted = false;
        };
    }, []);

    useEffect(() => {
        if (isNewSong) return;
        let isMounted = true;

        async function loadExistingSong() {
            try {
                const songRes = await executeQuery('SELECT * FROM songs WHERE id = ?;', [
                    editingSongId,
                ]);
                if (!songRes.rows.length || !isMounted) return;
                const s = songRes.rows.item(0);

                const [bandRes, ftRes, status] = await Promise.all([
                    executeQuery('SELECT name FROM bands WHERE id = ?;', [s.band_id]),
                    executeQuery(
                        'SELECT name FROM bands WHERE id IN (SELECT ft_band_id FROM songs_ft_bands WHERE song_id = ?);',
                        [editingSongId]
                    ),
                    getSongEditStatus(editingSongId),
                ]);

                if (!isMounted) return;
                const bandName =
                    bandRes.rows.length > 0 ? bandRes.rows.item(0).name : '';
                const ftStr = ftRes.rows._array.map((r) => r.name).join('; ');

                setForm({
                    name: s.name || '',
                    band_name: bandName,
                    key: s.key || '',
                    capo:
                        s.capo !== null && s.capo !== undefined && s.capo !== 0
                            ? String(s.capo)
                            : '',
                    bpm: s.bpm ? String(s.bpm) : '',
                    tuning: s.tuning || '',
                    album: s.album || '',
                    track: s.track ? String(s.track) : '',
                    duration: s.duration ? formatDurationSeconds(s.duration) || '' : '',
                    time_signature: s.time_signature || '',
                    lang: s.lang || '',
                    author: s.author || '',
                    writer: s.writer || '',
                    featuring: ftStr,
                    init_note: s.init_note || '',
                    highest: s.highest || '',
                    falsetto: s.falsetto || '',
                    spotify: s.spotify || '',
                    youtube: s.youtube || '',
                    url: s.url || '',
                    license: s.license || '',
                    isrc: s.isrc || '',
                    contents: s.contents || '',
                });
                setEditStatus(status);
            } catch (err) {
                console.error('Failed to load song for editor:', err);
            }
        }

        loadExistingSong();
        return () => {
            isMounted = false;
        };
    }, [editingSongId, isNewSong]);

    const updateField = (field, value) => {
        setForm((prev) => ({ ...prev, [field]: value }));
        if (errorMsg) setErrorMsg('');
    };

    const durationCheck = useMemo(
        () => parseDurationSeconds(form.duration),
        [form.duration]
    );

    const tuningCheck = useMemo(
        () => parseInstrumentTuning(form.tuning || null, 'guitar'),
        [form.tuning]
    );

    const spacingIssues = useMemo(
        () => findSingleSpaceChordIssues(form.contents),
        [form.contents]
    );

    const lintWarnings = useMemo(() => {
        const list = [];
        if (!durationCheck.valid && durationCheck.error) {
            list.push({ line: null, message: durationCheck.error });
        }
        if (form.tuning.trim() && !tuningCheck.valid && tuningCheck.error) {
            list.push({ line: null, message: tuningCheck.error });
        }
        for (const sp of spacingIssues) {
            list.push({
                line: sp.line,
                message: `Chords inside (...) use double spaces: ${sp.found} -> ${sp.suggested}`,
            });
        }
        const secDiags = validateMarkdownSections(
            form.contents,
            1,
            form.tuning.trim() || null
        );
        for (const d of secDiags) {
            list.push({ line: d.line, message: d.message });
        }
        return list;
    }, [durationCheck, tuningCheck, form.tuning, form.contents, spacingIssues]);

    const insertAtCursor = (before, after = '') => {
        const el = textareaRef.current;
        if (!el) {
            updateField('contents', `${form.contents}${before}${after}`);
            return;
        }
        const start = el.selectionStart ?? form.contents.length;
        const end = el.selectionEnd ?? form.contents.length;
        const selected = form.contents.slice(start, end);
        const nextVal =
            form.contents.slice(0, start) +
            before +
            selected +
            after +
            form.contents.slice(end);
        updateField('contents', nextVal);
        requestAnimationFrame(() => {
            el.focus();
            const cursorPos = start + before.length + selected.length;
            el.setSelectionRange(cursorPos, cursorPos);
        });
    };

    const handleAutoFixSpacing = () => {
        updateField('contents', autoFixDoubleSpaceChords(form.contents));
    };

    const handleSave = async () => {
        if (saving) return;
        setErrorMsg('');
        if (!form.name.trim()) {
            setErrorMsg('Please enter a song title.');
            return;
        }
        if (!form.band_name.trim()) {
            setErrorMsg('Please enter a band or artist name.');
            return;
        }

        setSaving(true);
        try {
            const parsedCapo =
                form.capo.trim() !== '' && !Number.isNaN(Number(form.capo))
                    ? Number(form.capo)
                    : null;
            const parsedBpm =
                form.bpm.trim() !== '' && !Number.isNaN(Number(form.bpm))
                    ? Number(form.bpm)
                    : null;
            const parsedTrack =
                form.track.trim() !== '' && !Number.isNaN(Number(form.track))
                    ? Number(form.track)
                    : null;

            const saved = await saveCustomSong({
                songId: editingSongId,
                name: form.name,
                band_name: form.band_name,
                key: form.key,
                capo: parsedCapo,
                bpm: parsedBpm,
                tuning: form.tuning,
                album: form.album,
                track: parsedTrack,
                duration: durationCheck.valid ? durationCheck.seconds : null,
                time_signature: form.time_signature,
                lang: form.lang,
                author: form.author,
                writer: form.writer,
                featuring: form.featuring,
                init_note: form.init_note,
                highest: form.highest,
                falsetto: form.falsetto,
                spotify: form.spotify,
                youtube: form.youtube,
                url: form.url,
                license: form.license,
                isrc: form.isrc,
                contents: form.contents,
            });

            bumpDbRevision();

            if (isNewSong || saved.forked) {
                onReplace({
                    screen: 'Song',
                    params: {
                        selectedSongId: saved.id,
                        originStr: saved.band_name,
                    },
                });
            } else {
                onBack();
            }
        } catch (err) {
            setErrorMsg(err?.message || 'Failed to save song.');
        } finally {
            setSaving(false);
        }
    };

    const handleExportDb = async () => {
        if (exporting || isNewSong) return;
        setExporting(true);
        try {
            const { bytes, bandName, songName } = await exportSongToDb(editingSongId);
            const fileName = sanitizeExportFileName(`${bandName} - ${songName}`, '.db');
            await saveOrShareBinaryFile(bytes, fileName, {
                title: `${bandName} - ${songName} (.db)`,
                dialogTitle: `Export ${songName}`,
            });
        } catch (err) {
            setErrorMsg(err?.message || 'Failed to export .db file.');
        } finally {
            setExporting(false);
        }
    };

    const handleExportMd = async () => {
        if (exporting) return;
        setExporting(true);
        try {
            const mdText = buildSongMarkdownFile(
                form,
                durationCheck.valid ? durationCheck.seconds : null
            );
            const bytes = new TextEncoder().encode(mdText);
            const rawBase = `${form.band_name.trim() || 'Unknown'} - ${form.name.trim() || 'Song'}`;
            const fileName = sanitizeExportFileName(rawBase, '.md');
            await saveOrShareBinaryFile(bytes, fileName, {
                title: `${rawBase}.md`,
                dialogTitle: `Export ${rawBase}.md`,
                mimeType: 'text/markdown;charset=utf-8',
            });
        } catch (err) {
            setErrorMsg(err?.message || 'Failed to export .md file.');
        } finally {
            setExporting(false);
        }
    };

    const handleRevertOrDelete = async () => {
        if (isNewSong) return;
        const promptText = editStatus.existsInBuiltin
            ? `Revert "${form.name}" back to the Official version?`
            : `Delete custom song "${form.name}" permanently?`;
        if (!window.confirm(promptText)) return;

        try {
            const res = await revertOrDeleteSong(editingSongId);
            bumpDbRevision();
            if (res.action === 'reverted' && res.songId) {
                onReplace({
                    screen: 'Song',
                    params: {
                        selectedSongId: res.songId,
                        originStr: form.band_name,
                    },
                });
            } else {
                onReplace({ screen: 'Home', params: {} });
            }
        } catch (err) {
            setErrorMsg(err?.message || 'Could not update song.');
        }
    };

    // Live Preview elements (exact SongScreen renderer)
    const themePalettes = getSyntaxPalette(colorTheme);
    const palette = darkMode ? themePalettes.dark : themePalettes.light;
    const previewElements = useMemo(() => {
        if (mode !== 'preview') return null;
        const capoNum =
            form.capo.trim() !== '' && !Number.isNaN(Number(form.capo))
                ? Number(form.capo)
                : 0;
        const parsedSections = parseSongSections(
            form.contents || '',
            form.lang || 'Original'
        );
        const songUseFlats = deduceShrSongUseFlats(
            parsedSections.mainContent,
            0,
            form.key || null,
            0
        );
        const parsedTuning =
            tuningCheck.valid && tuningCheck.isCustom ? tuningCheck : null;

        return buildSongSheetElements({
            songData: {
                name: form.name || 'Untitled',
                origin_id: 0,
                capo: capoNum,
                key: form.key || null,
                tuning: form.tuning || null,
                contents: form.contents || '',
            },
            displayedLyrics: parsedSections.mainContent,
            isTranslationView: false,
            songCapo: capoNum,
            compensateCapo: false,
            fakeUkeEnabled: false,
            parsedTuning,
            visualOffset: 0,
            songUseFlats,
            freezeChordsEnabled: false,
            onChordTap: () => {},
            activeChordSeqIdx: null,
            sheetBgColor: darkMode ? '#121212' : '#f3f4f6',
            palette,
        });
    }, [mode, form, tuningCheck, darkMode, palette]);

    const inputStyle = {
        width: '100%',
        padding: '8px 10px',
        borderRadius: 7,
        border: '1px solid var(--border-color)',
        background: 'var(--bg-primary)',
        color: 'var(--text-primary)',
        fontSize: '0.9rem',
        boxSizing: 'border-box',
    };

    const labelStyle = {
        display: 'block',
        fontSize: '0.75rem',
        fontWeight: 700,
        color: 'var(--text-secondary)',
        marginBottom: 4,
    };

    const quickBtnStyle = {
        padding: '5px 9px',
        borderRadius: 6,
        border: '1px solid var(--border-color)',
        background: 'var(--bg-surface)',
        color: 'var(--text-primary)',
        fontFamily: 'monospace',
        fontWeight: 700,
        fontSize: '0.8rem',
        cursor: 'pointer',
        whiteSpace: 'nowrap',
    };

    return (
        <>
            <header className="app-header">
                <div className="header-left">
                    <button className="icon-btn" onClick={onBack} title="Cancel">
                        <ArrowLeft size={22} />
                    </button>
                    <h1 className="header-title">
                        {isNewSong ? 'New Song' : `Edit: ${form.name || 'Song'}`}
                    </h1>
                </div>
                <div className="header-actions" style={{ gap: 6 }}>
                    <button
                        type="button"
                        className="btn-primary"
                        style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '6px 10px',
                            fontSize: '0.8rem',
                            background: 'var(--bg-primary)',
                            color: 'var(--text-primary)',
                            border: '1px solid var(--border-color)',
                        }}
                        onClick={() => setMode(mode === 'edit' ? 'preview' : 'edit')}>
                        {mode === 'edit' ? (
                            <>
                                <Eye size={14} /> Preview
                            </>
                        ) : (
                            <>
                                <Pencil size={14} /> Edit
                            </>
                        )}
                    </button>
                    <button
                        type="button"
                        className="btn-primary"
                        disabled={saving}
                        style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '6px 12px',
                            fontSize: '0.82rem',
                            opacity: saving ? 0.6 : 1,
                        }}
                        onClick={handleSave}>
                        <Save size={14} /> {saving ? 'Saving...' : 'Save'}
                    </button>
                </div>
            </header>

            {mode === 'preview' ? (
                <main className="content-scroll song-sheet-container">
                    <div
                        style={{
                            padding: '12px 15px 4px 15px',
                            borderBottom: '1px solid var(--border-color)',
                        }}>
                        <div style={{ fontSize: '1.1rem', fontWeight: 800 }}>
                            {form.name || 'Untitled Song'}
                        </div>
                        <div
                            style={{
                                fontSize: '0.86rem',
                                color: 'var(--text-secondary)',
                                marginBottom: 8,
                            }}>
                            {form.band_name || 'Unknown Artist'}
                            {form.key ? ` · Key: ${form.key}` : ''}
                            {form.bpm ? ` · ${form.bpm} BPM` : ''}
                        </div>
                    </div>
                    <div
                        className="song-lyrics-monospace"
                        style={{
                            fontSize: `${defaultFontSize}px`,
                            paddingTop: 15,
                            paddingBottom: 24,
                        }}>
                        {previewElements}
                    </div>
                </main>
            ) : (
                <main className="content-scroll" style={{ padding: 14 }}>
                    {errorMsg && (
                        <div
                            style={{
                                padding: '9px 12px',
                                marginBottom: 12,
                                borderRadius: 8,
                                background: 'rgba(220, 38, 38, 0.12)',
                                border: '1px solid #dc2626',
                                color: '#dc2626',
                                fontSize: '0.84rem',
                                fontWeight: 600,
                            }}>
                            {errorMsg}
                        </div>
                    )}

                    {/* Primary Metadata */}
                    <div
                        style={{
                            display: 'grid',
                            gridTemplateColumns: '1fr 1fr',
                            gap: 10,
                            marginBottom: 10,
                        }}>
                        <div>
                            <label style={labelStyle}>Song Title *</label>
                            <input
                                type="text"
                                placeholder="e.g. Small Hotel Room"
                                value={form.name}
                                onChange={(e) => updateField('name', e.target.value)}
                                style={inputStyle}
                            />
                        </div>
                        <div>
                            <label style={labelStyle}>Band / Artist *</label>
                            <input
                                type="text"
                                list="shr-bands-datalist"
                                placeholder="e.g. Small Hotel Room"
                                value={form.band_name}
                                onChange={(e) => updateField('band_name', e.target.value)}
                                style={inputStyle}
                            />
                            <datalist id="shr-bands-datalist">
                                {existingBands.map((b) => (
                                    <option key={b} value={b} />
                                ))}
                            </datalist>
                        </div>
                    </div>

                    <div
                        style={{
                            display: 'grid',
                            gridTemplateColumns: 'repeat(4, 1fr)',
                            gap: 8,
                            marginBottom: 10,
                        }}>
                        <div>
                            <label style={labelStyle}>Key</label>
                            <input
                                type="text"
                                placeholder="G / Em"
                                value={form.key}
                                onChange={(e) => updateField('key', e.target.value)}
                                style={inputStyle}
                            />
                        </div>
                        <div>
                            <label style={labelStyle}>Capo / Drop</label>
                            <input
                                type="number"
                                placeholder="2 or -2"
                                value={form.capo}
                                onChange={(e) => updateField('capo', e.target.value)}
                                style={inputStyle}
                            />
                        </div>
                        <div>
                            <label style={labelStyle}>BPM</label>
                            <input
                                type="number"
                                placeholder="120"
                                value={form.bpm}
                                onChange={(e) => updateField('bpm', e.target.value)}
                                style={inputStyle}
                            />
                        </div>
                        <div>
                            <label style={labelStyle}>Tuning</label>
                            <input
                                type="text"
                                placeholder="D A D G B E"
                                value={form.tuning}
                                onChange={(e) => updateField('tuning', e.target.value)}
                                style={inputStyle}
                            />
                        </div>
                    </div>

                    {/* Collapsible Extra Metadata */}
                    <button
                        type="button"
                        onClick={() => setMoreMetaOpen((prev) => !prev)}
                        style={{
                            width: '100%',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            padding: '8px 10px',
                            marginBottom: moreMetaOpen ? 10 : 12,
                            borderRadius: 7,
                            border: '1px solid var(--border-color)',
                            background: 'var(--bg-surface)',
                            color: 'var(--text-secondary)',
                            fontSize: '0.82rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                        }}>
                        <span>More Metadata (Album, Duration, Links, Featuring...)</span>
                        {moreMetaOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                    </button>

                    {moreMetaOpen && (
                        <div
                            style={{
                                display: 'grid',
                                gridTemplateColumns: '1fr 1fr',
                                gap: 10,
                                padding: 10,
                                marginBottom: 12,
                                borderRadius: 8,
                                border: '1px solid var(--border-color)',
                                background: 'var(--bg-surface)',
                            }}>
                            <div>
                                <label style={labelStyle}>Album</label>
                                <input
                                    type="text"
                                    value={form.album}
                                    onChange={(e) => updateField('album', e.target.value)}
                                    style={inputStyle}
                                />
                            </div>
                            <div>
                                <label style={labelStyle}>Duration (M:SS)</label>
                                <input
                                    type="text"
                                    placeholder="3:45"
                                    value={form.duration}
                                    onChange={(e) => updateField('duration', e.target.value)}
                                    style={inputStyle}
                                />
                            </div>
                            <div>
                                <label style={labelStyle}>Time Signature</label>
                                <input
                                    type="text"
                                    placeholder="4/4"
                                    value={form.time_signature}
                                    onChange={(e) =>
                                        updateField('time_signature', e.target.value)
                                    }
                                    style={inputStyle}
                                />
                            </div>
                            <div>
                                <label style={labelStyle}>Language</label>
                                <input
                                    type="text"
                                    placeholder="en / es"
                                    value={form.lang}
                                    onChange={(e) => updateField('lang', e.target.value)}
                                    style={inputStyle}
                                />
                            </div>
                            <div>
                                <label style={labelStyle}>Author</label>
                                <input
                                    type="text"
                                    value={form.author}
                                    onChange={(e) => updateField('author', e.target.value)}
                                    style={inputStyle}
                                />
                            </div>
                            <div>
                                <label style={labelStyle}>Writer</label>
                                <input
                                    type="text"
                                    value={form.writer}
                                    onChange={(e) => updateField('writer', e.target.value)}
                                    style={inputStyle}
                                />
                            </div>
                            <div>
                                <label style={labelStyle}>Featuring (; separated)</label>
                                <input
                                    type="text"
                                    placeholder="Artist A; Artist B"
                                    value={form.featuring}
                                    onChange={(e) => updateField('featuring', e.target.value)}
                                    style={inputStyle}
                                />
                            </div>
                            <div>
                                <label style={labelStyle}>Init Note</label>
                                <input
                                    type="text"
                                    placeholder="G4"
                                    value={form.init_note}
                                    onChange={(e) => updateField('init_note', e.target.value)}
                                    style={inputStyle}
                                />
                            </div>
                            <div>
                                <label style={labelStyle}>Spotify URL or ID</label>
                                <input
                                    type="text"
                                    value={form.spotify}
                                    onChange={(e) => updateField('spotify', e.target.value)}
                                    style={inputStyle}
                                />
                            </div>
                            <div>
                                <label style={labelStyle}>YouTube URL or ID</label>
                                <input
                                    type="text"
                                    value={form.youtube}
                                    onChange={(e) => updateField('youtube', e.target.value)}
                                    style={inputStyle}
                                />
                            </div>
                            <div>
                                <label style={labelStyle}>Track #</label>
                                <input
                                    type="number"
                                    value={form.track}
                                    onChange={(e) => updateField('track', e.target.value)}
                                    style={inputStyle}
                                />
                            </div>
                            <div>
                                <label style={labelStyle}>License</label>
                                <input
                                    type="text"
                                    value={form.license}
                                    onChange={(e) => updateField('license', e.target.value)}
                                    style={inputStyle}
                                />
                            </div>
                        </div>
                    )}

                    {/* Quick-Insert Bar for Mobile & Double-Space Helper */}
                    <div
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            overflowX: 'auto',
                            paddingBottom: 8,
                        }}>
                        <button
                            type="button"
                            style={quickBtnStyle}
                            title="Insert chord block ()"
                            onClick={() => insertAtCursor('(', ')')}>
                            ( )
                        </button>
                        <button
                            type="button"
                            style={quickBtnStyle}
                            title="Insert double-space chord separator"
                            onClick={() => insertAtCursor('  ')}>
                            ␣␣
                        </button>
                        <button
                            type="button"
                            style={quickBtnStyle}
                            title="Insert choir / backing vocal []"
                            onClick={() => insertAtCursor('[', ']')}>
                            [ ]
                        </button>
                        <button
                            type="button"
                            style={quickBtnStyle}
                            title="Insert custom chord fingerings section"
                            onClick={() => insertAtCursor('\n\n## Chords\n')}>
                            ## Chords
                        </button>
                        <button
                            type="button"
                            style={quickBtnStyle}
                            title="Insert translation or notes section"
                            onClick={() => insertAtCursor('\n\n## ')}>
                            ## Section
                        </button>
                        {spacingIssues.length > 0 && (
                            <button
                                type="button"
                                onClick={handleAutoFixSpacing}
                                style={{
                                    ...quickBtnStyle,
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    background: 'var(--accent-color)',
                                    color: '#ffffff',
                                    borderColor: 'var(--accent-color)',
                                    marginLeft: 'auto',
                                }}>
                                <Sparkles size={13} /> Fix Spaces ({spacingIssues.length})
                            </button>
                        )}
                    </div>

                    {/* Non-blocking Live Linter Notice Bar */}
                    {lintWarnings.length > 0 && (
                        <div
                            style={{
                                marginBottom: 10,
                                borderRadius: 8,
                                border: '1px solid #f59e0b',
                                background: 'rgba(245, 158, 11, 0.1)',
                                fontSize: '0.8rem',
                                overflow: 'hidden',
                            }}>
                            <button
                                type="button"
                                onClick={() => setLintExpanded((prev) => !prev)}
                                style={{
                                    width: '100%',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 8,
                                    padding: '7px 10px',
                                    border: 'none',
                                    background: 'transparent',
                                    color: 'var(--text-primary)',
                                    fontWeight: 700,
                                    fontSize: '0.8rem',
                                    cursor: 'pointer',
                                    textAlign: 'left',
                                }}>
                                <span
                                    style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 6,
                                    }}>
                                    <AlertTriangle size={14} color="#d97706" />
                                    {lintWarnings.length} linter hint
                                    {lintWarnings.length === 1 ? '' : 's'} (you can still save)
                                </span>
                                {lintExpanded ? (
                                    <ChevronUp size={14} />
                                ) : (
                                    <ChevronDown size={14} />
                                )}
                            </button>
                            {lintExpanded && (
                                <div
                                    style={{
                                        padding: '0 10px 8px 10px',
                                        display: 'flex',
                                        flexDirection: 'column',
                                        gap: 4,
                                        color: 'var(--text-secondary)',
                                    }}>
                                    {lintWarnings.map((w, i) => (
                                        <div key={i}>
                                            {w.line ? <strong>L{w.line}: </strong> : null}
                                            {w.message}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}

                    {/* Monospace Lyrics & Chords Editor */}
                    <textarea
                        ref={textareaRef}
                        value={form.contents}
                        onChange={(e) => updateField('contents', e.target.value)}
                        spellCheck={false}
                        placeholder={
                            '(G  D  Em  C)\nWrite lyrics with inline chords like (G)this...\nUse double spaces between chords: (Am  F  C  G)\n\n## Chords\nEm7: 022030'
                        }
                        style={{
                            width: '100%',
                            minHeight: '42vh',
                            padding: 12,
                            borderRadius: 8,
                            border: '1px solid var(--border-color)',
                            background: 'var(--bg-surface)',
                            color: 'var(--text-primary)',
                            fontFamily: 'monospace',
                            fontSize: `${Math.max(13, defaultFontSize)}px`,
                            lineHeight: 1.5,
                            boxSizing: 'border-box',
                            resize: 'vertical',
                        }}
                    />

                    {/* Bottom Export & Revert/Delete Actions */}
                    <div
                        style={{
                            display: 'flex',
                            flexWrap: 'wrap',
                            gap: 8,
                            marginTop: 14,
                            paddingBottom: 24,
                        }}>
                        {!isNewSong && (
                            <button
                                type="button"
                                className="btn-primary"
                                disabled={exporting}
                                onClick={handleExportDb}
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 6,
                                    background: 'var(--bg-surface)',
                                    color: 'var(--text-primary)',
                                    border: '1px solid var(--border-color)',
                                }}>
                                <Download size={15} /> Export Song (.db)
                            </button>
                        )}

                        <button
                            type="button"
                            className="btn-primary"
                            disabled={exporting}
                            onClick={handleExportMd}
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 6,
                                background: 'var(--bg-surface)',
                                color: 'var(--text-primary)',
                                border: '1px solid var(--border-color)',
                            }}>
                            <FileText size={15} /> Export Markdown (.md)
                        </button>

                        {!isNewSong &&
                            (editStatus.hasRwOverride || editStatus.isCustomOnly) && (
                                <button
                                    type="button"
                                    className="btn-primary"
                                    onClick={handleRevertOrDelete}
                                    style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 6,
                                        marginLeft: 'auto',
                                        background: editStatus.existsInBuiltin
                                            ? '#4b5563'
                                            : '#dc2626',
                                        color: '#ffffff',
                                    }}>
                                    {editStatus.existsInBuiltin ? (
                                        <>
                                            <RotateCcw size={15} /> Revert to Official
                                        </>
                                    ) : (
                                        <>
                                            <Trash2 size={15} /> Delete Song
                                        </>
                                    )}
                                </button>
                            )}
                    </div>
                </main>
            )}
        </>
    );
}
