/**
 * @file src/components/SongInfoModal.jsx
 * @version 1.7.0
 * Modal displaying song metadata, minimalist header with theme-aware Edit Song, Add-to-Playlist & Share buttons
 * (sharing canonical app deep links with `/song/<hash>` and optional `?lang=...`
 * via native Android Share Sheet on Capacitor or Web Share / clipboard on web),
 * inline user-playlist picker & quick-create, Spotify / YouTube streaming links (via react-icons/fa),
 * BPM metronome trigger, song duration, clickable band & featuring band links, deduced key with
 * concert-pitch hint when capo/drop is set, custom tuning, and interactive language translation switcher.
 */
import React, { useContext, useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Share } from '@capacitor/share';
import { Check, ListPlus, Pencil, Plus, Share2, X } from 'lucide-react';
import { FaSpotify, FaYoutube } from 'react-icons/fa';
import { AppContext } from '../shared/AppContext';
import executeQuery, {
    addSongToUserPlaylist,
    createUserPlaylist,
    getUserPlaylists,
    removeSongFromUserPlaylist,
} from '../shared/database';
import { normalizeSearchText } from '../shared/dbMerger';
import { transposeChordToken } from '../shared/chordTransposer.js';
import { formatDurationSeconds } from '../shared/songSchema.js';
import { MetronomeIcon } from '../screens/HomeScreen';
import { setMetronomeBpm, setMetronomePlaying } from '../shared/audioEngine';

export const __version__ = '1.7.0';

const DEFAULT_APP_SHARE_ORIGIN = 'https://app.smallhotelroom.com';

function resolveSpotifyUrl(raw) {
    if (!raw) return null;
    const str = String(raw).trim();
    if (!str) return null;
    return str.startsWith('http') ? str : `https://open.spotify.com/track/${str}`;
}

function resolveYouTubeUrl(raw) {
    if (!raw) return null;
    const str = String(raw).trim();
    if (!str) return null;
    return str.startsWith('http') ? str : `https://www.youtube.com/watch?v=${str}`;
}

function buildSongDeepLink(songData, activeTranslationLang = null) {
    const songKey = songData.content_hash || songData.id;
    const hasSongKey =
        songKey !== undefined && songKey !== null && String(songKey).trim() !== '';
    const baseUrl = hasSongKey
        ? `${DEFAULT_APP_SHARE_ORIGIN}/song/${encodeURIComponent(String(songKey))}`
        : `${DEFAULT_APP_SHARE_ORIGIN}/`;

    if (activeTranslationLang) {
        const params = new URLSearchParams();
        params.set('lang', activeTranslationLang);
        return `${baseUrl}?${params.toString()}`;
    }

    return baseUrl;
}

/**
 * Formats initNote: only Setting 3 (`vocalTransposition`) affects the singing pitch & initNote!
 */
export function formatInitNoteDisplay(rawInitNote, vocalTransposition, useFlats) {
    if (!rawInitNote) return null;
    const baseStr = String(rawInitNote).trim();
    if (!vocalTransposition) {
        return baseStr;
    }

    const sign = vocalTransposition > 0 ? `+${vocalTransposition}` : `${vocalTransposition}`;
    const shiftedStr = baseStr.replace(/\b([A-G][#b]?[0-9]?)\b/g, (tok) =>
        transposeChordToken(tok, vocalTransposition, useFlats)
    );

    if (shiftedStr !== baseStr) {
        return `${baseStr} (${shiftedStr} at ${sign})`;
    }
    return `${baseStr} (vocal ${sign})`;
}

/**
 * Appends a concert-pitch hint to the deduced key when a capo (> 0) or drop (< 0) is active.
 */
function formatDeducedKeyDisplay(deducedKeyDisplay, capo, useFlats) {
    if (!deducedKeyDisplay) return null;
    const baseStr = String(deducedKeyDisplay).trim();
    const capoShift = Number(capo) || 0;
    if (!capoShift) return baseStr;

    const match = baseStr.match(/^([A-G][#b]?)(.*)$/);
    if (!match) return baseStr;

    const [, root, rest] = match;
    const concertRoot = transposeChordToken(root, capoShift, useFlats);
    if (!concertRoot || concertRoot === root) return baseStr;

    const cleanRest = rest.replace(/\s*\([^)]*\)\s*$/, '');
    return `${baseStr} (concert: ${concertRoot}${cleanRest})`;
}

export default function SongInfoModal({
    visible,
    songData,
    bandName,
    featuringBands = [],
    parsedTuning = null,
    deducedKeyDisplay = null,
    parsedSections,
    activeTranslationLang = null,
    onSelectLanguage,
    metroState,
    visualOffset = 0,
    vocalTransposition = 0,
    songUseFlats = false,
    fontSize = 14,
    onEditSong,
    onNavigate,
    onClose,
}) {
    const appCtx = useContext(AppContext);
    const bumpDbRevision = appCtx?.bumpDbRevision;
    const dbRevision = appCtx?.dbRevision ?? 0;

    const [copied, setCopied] = useState(false);
    const [playlistPickerOpen, setPlaylistPickerOpen] = useState(false);
    const [userPlaylists, setUserPlaylists] = useState([]);
    const [memberPlaylistNorms, setMemberPlaylistNorms] = useState(() => new Set());
    const [newPlaylistName, setNewPlaylistName] = useState('');
    const [newPlaylistError, setNewPlaylistError] = useState('');

    useEffect(() => {
        if (!visible) {
            setPlaylistPickerOpen(false);
            setNewPlaylistName('');
            setNewPlaylistError('');
            return;
        }
        if (!songData?.id) return;

        let isMounted = true;
        setUserPlaylists(getUserPlaylists());

        executeQuery(
            `SELECT playlists.name
             FROM playlists_songs
             INNER JOIN playlists ON playlists_songs.playlist_id = playlists.id
             WHERE playlists_songs.song_id = ?;`,
            [songData.id]
        )
            .then((res) => {
                if (!isMounted) return;
                const norms = new Set(
                    res.rows._array.map((r) => normalizeSearchText(r.name))
                );
                setMemberPlaylistNorms(norms);
            })
            .catch((err) => console.error(err));

        return () => {
            isMounted = false;
        };
    }, [visible, songData?.id, dbRevision]);

    if (!visible || !songData) {
        return null;
    }

    const translations = parsedSections?.translations || [];
    const primaryLang = parsedSections?.primaryLang || 'Original';
    const spotifyUrl = resolveSpotifyUrl(songData.spotify);
    const youtubeUrl = resolveYouTubeUrl(songData.youtube);
    const formattedDuration = formatDurationSeconds(songData.duration);
    const formattedKey = formatDeducedKeyDisplay(
        deducedKeyDisplay,
        songData.capo,
        songUseFlats
    );

    const handleTogglePlaylistMembership = async (playlistName) => {
        const norm = normalizeSearchText(playlistName);
        const alreadyIn = memberPlaylistNorms.has(norm);
        try {
            if (alreadyIn) {
                const ok = await removeSongFromUserPlaylist(playlistName, songData.id);
                if (ok) {
                    setMemberPlaylistNorms((prev) => {
                        const next = new Set(prev);
                        next.delete(norm);
                        return next;
                    });
                    bumpDbRevision?.();
                }
            } else {
                const ok = await addSongToUserPlaylist(playlistName, songData.id);
                if (ok) {
                    setMemberPlaylistNorms((prev) => {
                        const next = new Set(prev);
                        next.add(norm);
                        return next;
                    });
                    bumpDbRevision?.();
                }
            }
        } catch (err) {
            console.error(err);
        }
    };

    const handleQuickCreatePlaylist = async (e) => {
        e.preventDefault();
        setNewPlaylistError('');
        const trimmed = newPlaylistName.trim();
        if (!trimmed) return;

        try {
            const created = await createUserPlaylist(trimmed);
            await addSongToUserPlaylist(created.name, songData.id);
            setUserPlaylists(getUserPlaylists());
            setMemberPlaylistNorms((prev) => {
                const next = new Set(prev);
                next.add(normalizeSearchText(created.name));
                return next;
            });
            setNewPlaylistName('');
            bumpDbRevision?.();
        } catch (err) {
            setNewPlaylistError(err?.message || 'Could not create playlist.');
        }
    };

    const handleShare = async () => {
        const shareTitle = bandName ? `${songData.name} - ${bandName}` : songData.name;
        const shareUrl = buildSongDeepLink(songData, activeTranslationLang);

        if (Capacitor.isNativePlatform()) {
            try {
                await Share.share({
                    title: shareTitle,
                    text: `Check out the chords and lyrics for ${songData.name}`,
                    url: shareUrl,
                    dialogTitle: `Share ${songData.name}`,
                });
                return;
            } catch {
                // User cancelled or native share unavailable; fall through to clipboard
            }
        }

        if (typeof navigator !== 'undefined' && navigator.share) {
            try {
                await navigator.share({
                    title: shareTitle,
                    text: `Check out the chords and lyrics for ${songData.name}`,
                    url: shareUrl,
                });
                return;
            } catch {
                // User cancelled or native share unavailable; fall through to clipboard
            }
        }

        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            try {
                await navigator.clipboard.writeText(shareUrl);
                setCopied(true);
                setTimeout(() => setCopied(false), 1800);
            } catch {
                // Ignore clipboard permission errors
            }
        }
    };

    return (
        <div
            className="modal-backdrop"
            style={{ zIndex: 30000 }}
            onClick={onClose}>
            <div className="modal-card" onClick={(e) => e.stopPropagation()}>
                {/* Minimalist Header: Song Title + Edit Song, Add to Playlist, Share & Close */}
                <div
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 12,
                        borderBottom: '1px solid var(--border-color)',
                        paddingBottom: 12,
                        marginBottom: 12,
                    }}>
                    <div
                        style={{
                            fontSize: '1.1rem',
                            fontWeight: 800,
                            color: 'var(--text-primary)',
                            lineHeight: 1.25,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                        }}>
                        {songData.name}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        {onEditSong && (
                            <button
                                type="button"
                                className="icon-btn"
                                title="Edit Song"
                                aria-label="Edit Song"
                                onClick={onEditSong}
                                style={{
                                    padding: 4,
                                    color: 'var(--accent-color)',
                                }}>
                                <Pencil size={18} />
                            </button>
                        )}
                        <button
                            type="button"
                            className="icon-btn"
                            title="Add to Playlist"
                            aria-label="Add to Playlist"
                            onClick={() => setPlaylistPickerOpen((prev) => !prev)}
                            style={{
                                padding: 4,
                                color: 'var(--accent-color)',
                                background: playlistPickerOpen
                                    ? 'rgba(var(--accent-rgb, 37, 99, 235), 0.14)'
                                    : 'transparent',
                                borderRadius: 6,
                            }}>
                            <ListPlus size={19} />
                        </button>
                        <button
                            type="button"
                            className="icon-btn"
                            title={copied ? 'Link copied!' : 'Share this song'}
                            aria-label="Share"
                            onClick={handleShare}
                            style={{
                                padding: 4,
                                color: 'var(--accent-color)',
                            }}>
                            {copied ? <Check size={18} /> : <Share2 size={18} />}
                        </button>
                        <button
                            type="button"
                            className="icon-btn"
                            title="Close"
                            aria-label="Close"
                            onClick={onClose}
                            style={{ padding: 4 }}>
                            <X size={20} />
                        </button>
                    </div>
                </div>

                {/* Inline Add-to-Playlist Picker */}
                {playlistPickerOpen && (
                    <div
                        style={{
                            padding: '10px 12px',
                            marginBottom: 12,
                            borderRadius: 8,
                            border: '1px solid var(--border-color)',
                            background: 'var(--bg-primary)',
                        }}>
                        <div
                            style={{
                                fontWeight: 700,
                                fontSize: '0.84rem',
                                color: 'var(--text-secondary)',
                                marginBottom: 8,
                            }}>
                            Add to Playlist
                        </div>

                        {userPlaylists.length === 0 ? (
                            <div
                                style={{
                                    fontSize: '0.82rem',
                                    color: 'var(--text-secondary)',
                                    marginBottom: 8,
                                }}>
                                No custom playlists yet. Create one below:
                            </div>
                        ) : (
                            <div
                                style={{
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: 6,
                                    maxHeight: 160,
                                    overflowY: 'auto',
                                    marginBottom: 10,
                                }}>
                                {userPlaylists.map((pl) => {
                                    const inPl = memberPlaylistNorms.has(
                                        normalizeSearchText(pl.name)
                                    );
                                    return (
                                        <button
                                            key={pl.id || pl.name}
                                            type="button"
                                            onClick={() =>
                                                handleTogglePlaylistMembership(pl.name)
                                            }
                                            style={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'space-between',
                                                gap: 8,
                                                padding: '7px 10px',
                                                borderRadius: 7,
                                                border: inPl
                                                    ? '1px solid var(--accent-color)'
                                                    : '1px solid var(--border-color)',
                                                background: inPl
                                                    ? 'rgba(var(--accent-rgb, 37, 99, 235), 0.12)'
                                                    : 'var(--bg-surface)',
                                                color: 'var(--text-primary)',
                                                fontSize: '0.86rem',
                                                fontWeight: 600,
                                                cursor: 'pointer',
                                                textAlign: 'left',
                                            }}>
                                            <span
                                                style={{
                                                    overflow: 'hidden',
                                                    textOverflow: 'ellipsis',
                                                    whiteSpace: 'nowrap',
                                                }}>
                                                {pl.name}
                                            </span>
                                            <span
                                                style={{
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: 3,
                                                    fontSize: '0.76rem',
                                                    fontWeight: 700,
                                                    color: inPl
                                                        ? 'var(--accent-color)'
                                                        : 'var(--text-secondary)',
                                                    flexShrink: 0,
                                                }}>
                                                {inPl ? (
                                                    <>
                                                        <Check size={13} /> Added
                                                    </>
                                                ) : (
                                                    <>
                                                        <Plus size={13} /> Add
                                                    </>
                                                )}
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                        )}

                        <form
                            onSubmit={handleQuickCreatePlaylist}
                            style={{ display: 'flex', gap: 6 }}>
                            <input
                                type="text"
                                placeholder="New playlist name..."
                                value={newPlaylistName}
                                onChange={(e) => {
                                    setNewPlaylistName(e.target.value);
                                    if (newPlaylistError) setNewPlaylistError('');
                                }}
                                style={{
                                    flex: 1,
                                    minWidth: 0,
                                    padding: '6px 9px',
                                    borderRadius: 6,
                                    border: '1px solid var(--border-color)',
                                    background: 'var(--bg-surface)',
                                    color: 'var(--text-primary)',
                                    fontSize: '0.84rem',
                                }}
                            />
                            <button
                                type="submit"
                                className="btn-primary"
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    padding: '6px 10px',
                                    fontSize: '0.8rem',
                                    flexShrink: 0,
                                }}>
                                <Plus size={13} /> Create
                            </button>
                        </form>
                        {newPlaylistError && (
                            <div
                                style={{
                                    color: '#dc2626',
                                    fontSize: '0.78rem',
                                    fontWeight: 600,
                                    marginTop: 6,
                                }}>
                                {newPlaylistError}
                            </div>
                        )}
                    </div>
                )}

                {/* Streaming Pill Row (Spotify / YouTube) */}
                {(spotifyUrl || youtubeUrl) && (
                    <div
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 10,
                            padding: '8px 12px',
                            marginBottom: 12,
                            borderRadius: 8,
                            border: '1px solid var(--border-color)',
                            background: 'var(--bg-primary)',
                            fontSize: '0.88rem',
                        }}>
                        <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>
                            Streaming:
                        </span>
                        {spotifyUrl && (
                            <a
                                href={spotifyUrl}
                                target="_blank"
                                rel="noreferrer"
                                title="Listen on Spotify"
                                aria-label="Listen on Spotify"
                                style={{
                                    color: '#1DB954',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                }}>
                                <FaSpotify size={19} />
                            </a>
                        )}
                        {spotifyUrl && youtubeUrl && (
                            <span style={{ color: 'var(--text-secondary)', opacity: 0.5 }}>
                                /
                            </span>
                        )}
                        {youtubeUrl && (
                            <a
                                href={youtubeUrl}
                                target="_blank"
                                rel="noreferrer"
                                title="Watch on YouTube"
                                aria-label="Watch on YouTube"
                                style={{
                                    color: '#FF0000',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                }}>
                                <FaYoutube size={21} />
                            </a>
                        )}
                    </div>
                )}

                <div
                    style={{
                        borderBottom: '1px solid var(--border-color)',
                        paddingBottom: 15,
                        lineHeight: 1.6,
                    }}>
                    {bandName && (
                        <div>
                            Band:{' '}
                            {songData.band_id && onNavigate ? (
                                <span
                                    style={{
                                        cursor: 'pointer',
                                        textDecoration: 'underline',
                                    }}
                                    onClick={() => {
                                        onClose();
                                        onNavigate({
                                            screen: 'Band',
                                            params: { selectedBandId: songData.band_id },
                                        });
                                    }}>
                                    {bandName}
                                </span>
                            ) : (
                                bandName
                            )}
                        </div>
                    )}
                    {songData.album && <div>Album: {songData.album}</div>}
                    {songData.track && <div>Track: {songData.track}</div>}
                    {songData.author && <div>Author: {songData.author}</div>}
                    {songData.writer && songData.writer !== songData.author && (
                        <div>Writer: {songData.writer}</div>
                    )}
                    {songData.bpm && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span>Bpm: {songData.bpm}</span>
                            <button
                                type="button"
                                onClick={() => {
                                    setMetronomeBpm(Number(songData.bpm));
                                    if (
                                        metroState.isPlaying &&
                                        metroState.bpm === Number(songData.bpm)
                                    ) {
                                        setMetronomePlaying(false);
                                    } else {
                                        setMetronomePlaying(true);
                                    }
                                }}
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    padding: '2px 8px',
                                    fontSize: '0.75rem',
                                    fontWeight: 700,
                                    borderRadius: 6,
                                    border: '1px solid var(--border-color)',
                                    background:
                                        metroState.isPlaying &&
                                        metroState.bpm === Number(songData.bpm)
                                            ? '#dc2626'
                                            : 'var(--accent-color)',
                                    color: '#ffffff',
                                    cursor: 'pointer',
                                }}>
                                <MetronomeIcon size={12} />
                                {metroState.isPlaying &&
                                metroState.bpm === Number(songData.bpm)
                                    ? 'Stop'
                                    : 'Metronome'}
                            </button>
                        </div>
                    )}
                    {formattedDuration && <div>Duration: {formattedDuration}</div>}
                    {songData.capo ? (
                        songData.capo < 1 ? (
                            <div>Drop: {-songData.capo}</div>
                        ) : (
                            <div>Capo: {songData.capo}</div>
                        )
                    ) : null}
                    {parsedTuning && <div>Tuning: {parsedTuning.displayStr}</div>}
                    {formattedKey && <div>Key: {formattedKey}</div>}
                    {songData.init_note && (
                        <div>
                            Init note:{' '}
                            {formatInitNoteDisplay(
                                songData.init_note,
                                vocalTransposition,
                                songUseFlats
                            )}
                        </div>
                    )}
                    {songData.time_signature && (
                        <div>Time signature: {songData.time_signature}</div>
                    )}
                    {songData.falsetto && <div>Falsetto: {songData.falsetto}</div>}
                    {songData.highest && <div>Highest: {songData.highest}</div>}
                    {(songData.lang || translations.length > 0) && (
                        <div>
                            Lang:{' '}
                            {translations.length === 0 ? (
                                songData.lang
                            ) : (
                                <>
                                    <span
                                        onClick={() => onSelectLanguage(null)}
                                        style={{
                                            cursor: 'pointer',
                                            fontWeight:
                                                activeTranslationLang === null ? 700 : 400,
                                            color:
                                                activeTranslationLang === null
                                                    ? 'var(--accent-color)'
                                                    : 'var(--text-secondary)',
                                            textDecoration:
                                                activeTranslationLang === null
                                                    ? 'underline'
                                                    : 'none',
                                        }}>
                                        {primaryLang}
                                    </span>
                                    {translations.map((tr) => {
                                        const isSelected =
                                            activeTranslationLang === tr.lang;
                                        return (
                                            <React.Fragment key={tr.lang}>
                                                <span
                                                    style={{
                                                        color: 'var(--text-secondary)',
                                                    }}>
                                                    {' / '}
                                                </span>
                                                <span
                                                    onClick={() =>
                                                        onSelectLanguage(tr.lang)
                                                    }
                                                    style={{
                                                        cursor: 'pointer',
                                                        fontWeight: isSelected ? 700 : 400,
                                                        color: isSelected
                                                            ? 'var(--accent-color)'
                                                            : 'var(--text-secondary)',
                                                        textDecoration: isSelected
                                                            ? 'underline'
                                                            : 'none',
                                                    }}>
                                                    {tr.lang}
                                                </span>
                                            </React.Fragment>
                                        );
                                    })}
                                </>
                            )}
                        </div>
                    )}
                    {songData.license && <div>License: {songData.license}</div>}
                    {songData.isrc && <div>ISRC: {songData.isrc}</div>}
                    {songData.url && (
                        <div>
                            URL:{' '}
                            <a href={songData.url} target="_blank" rel="noreferrer">
                                {songData.url}
                            </a>
                        </div>
                    )}
                    {featuringBands.length > 0 && (
                        <div>
                            Featuring:{' '}
                            {featuringBands.map((ft, idx) => (
                                <span key={ft.id}>
                                    <span
                                        style={{
                                            cursor: 'pointer',
                                            textDecoration: 'underline',
                                        }}
                                        onClick={() => {
                                            onClose();
                                            onNavigate({
                                                screen: 'Band',
                                                params: { selectedBandId: ft.id },
                                            });
                                        }}>
                                        {ft.name}
                                    </span>
                                    {idx < featuringBands.length - 1 ? '; ' : ''}
                                </span>
                            ))}
                        </div>
                    )}
                    {songData.content_hash && (
                        <div
                            style={{
                                fontSize: '0.78rem',
                                color: 'var(--text-secondary)',
                                marginTop: 6,
                            }}>
                            Hash: <code>{songData.content_hash}</code>
                        </div>
                    )}
                </div>

                <div
                    style={{
                        borderBottom: '1px solid var(--border-color)',
                        padding: '15px 0',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                    }}>
                    <span>
                        Chord shift:{' '}
                        {visualOffset > 0 ? `+${visualOffset}` : visualOffset}
                        {vocalTransposition !== 0
                            ? ` (vocal ${vocalTransposition > 0 ? `+${vocalTransposition}` : vocalTransposition})`
                            : ''}
                    </span>
                    <span>Font size: {fontSize}px</span>
                </div>

                <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 15 }}>
                    <button className="btn-primary" onClick={onClose}>
                        Close
                    </button>
                </div>
            </div>
        </div>
    );
}
