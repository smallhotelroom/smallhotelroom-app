/**
 * @file src/screens/SongEditorScreen.jsx
 * @version 1.1.0
 * Hybrid Song Creator & Editor with theme-aware syntax highlighting, live non-blocking SHR linter,
 * single-space chord detector & one-tap Auto-Fix, mobile quick-insert bar,
 * Live Sheet Preview, `.db` Telegram patch export, `.md` export, and Revert/Delete.
 */
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
    ArrowLeft,
    Download,
    Eye,
    FileText,
    Pencil,
    RotateCcw,
    Save,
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
    formatDurationSeconds,
    getSyntaxPalette,
    parseDurationSeconds,
    parseInstrumentTuning,
    validateMarkdownSections,
} from '../shared/songSchema.js';
import { parseSongSections } from '../shared/songSections';
import { deduceShrSongUseFlats } from '../shared/crawlerTransposer';
import {
    EMPTY_META_FORM,
    autoFixDoubleSpaceChords,
    buildSongMarkdownFile,
    findSingleSpaceChordIssues,
} from '../shared/songEditorUtils';
import { buildSongSheetElements } from '../components/songSheetRenderer';
import SongMetadataForm from '../components/songEditor/SongMetadataForm';
import EditorToolbarAndLinter from '../components/songEditor/EditorToolbarAndLinter';
import HighlightedLyricsEditor from '../components/songEditor/HighlightedLyricsEditor';

export const __version__ = '1.1.0';

const LYRICS_PLACEHOLDER =
    '(G  D  Em  C)\nWrite lyrics with inline chords like (G)this...\nUse double spaces between chords: (Am  F  C  G)\n\n## Chords\nEm7: 022030';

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
        ...EMPTY_META_FORM,
        band_name: routeParams.defaultBandName || '',
    }));
    const [contents, setContents] = useState('');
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
                });
                setContents(s.contents || '');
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

    const updateField = useCallback((field, value) => {
        setForm((prev) => ({ ...prev, [field]: value }));
        setErrorMsg((prev) => (prev ? '' : prev));
    }, []);

    const updateContents = useCallback((nextVal) => {
        setContents(nextVal);
        setErrorMsg((prev) => (prev ? '' : prev));
    }, []);

    const toggleMoreMeta = useCallback(() => {
        setMoreMetaOpen((prev) => !prev);
    }, []);

    const durationCheck = useMemo(
        () => parseDurationSeconds(form.duration),
        [form.duration]
    );

    const tuningCheck = useMemo(
        () => parseInstrumentTuning(form.tuning || null, 'guitar'),
        [form.tuning]
    );

    const spacingIssues = useMemo(
        () => findSingleSpaceChordIssues(contents),
        [contents]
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
            contents,
            1,
            form.tuning.trim() || null
        );
        for (const d of secDiags) {
            list.push({ line: d.line, message: d.message });
        }
        return list;
    }, [durationCheck, tuningCheck, form.tuning, contents, spacingIssues]);

    const insertAtCursor = (before, after = '') => {
        const el = textareaRef.current;
        if (!el) {
            updateContents(`${contents}${before}${after}`);
            return;
        }
        const start = el.selectionStart ?? contents.length;
        const end = el.selectionEnd ?? contents.length;
        const selected = contents.slice(start, end);
        const nextVal =
            contents.slice(0, start) +
            before +
            selected +
            after +
            contents.slice(end);
        updateContents(nextVal);
        requestAnimationFrame(() => {
            el.focus();
            const cursorPos = start + before.length + selected.length;
            el.setSelectionRange(cursorPos, cursorPos);
        });
    };

    const handleAutoFixSpacing = () => {
        updateContents(autoFixDoubleSpaceChords(contents));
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
                contents,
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
                contents,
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

    // Active theme palette shared by syntax-highlighted editor & Live Preview
    const themePalettes = getSyntaxPalette(colorTheme);
    const palette = darkMode ? themePalettes.dark : themePalettes.light;

    const previewElements = useMemo(() => {
        if (mode !== 'preview') return null;
        const capoNum =
            form.capo.trim() !== '' && !Number.isNaN(Number(form.capo))
                ? Number(form.capo)
                : 0;
        const parsedSections = parseSongSections(
            contents || '',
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
                contents: contents || '',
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
    }, [mode, form, contents, tuningCheck, darkMode, palette]);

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

                    <SongMetadataForm
                        form={form}
                        existingBands={existingBands}
                        moreMetaOpen={moreMetaOpen}
                        onToggleMoreMeta={toggleMoreMeta}
                        onUpdateField={updateField}
                    />

                    <EditorToolbarAndLinter
                        onInsertAtCursor={insertAtCursor}
                        spacingIssueCount={spacingIssues.length}
                        onAutoFixSpacing={handleAutoFixSpacing}
                        lintWarnings={lintWarnings}
                        lintExpanded={lintExpanded}
                        onToggleLintExpanded={() => setLintExpanded((prev) => !prev)}
                    />

                    <HighlightedLyricsEditor
                        ref={textareaRef}
                        value={contents}
                        onChange={updateContents}
                        palette={palette}
                        fontSize={Math.max(13, defaultFontSize)}
                        placeholder={LYRICS_PLACEHOLDER}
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
