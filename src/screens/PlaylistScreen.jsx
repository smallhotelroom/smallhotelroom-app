/**
 * @file src/screens/PlaylistScreen.jsx
 * @version 2.14.1
 */
import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
    ArrowDown,
    ArrowLeft,
    ArrowRight,
    ArrowUp,
    Check,
    Download,
    LayoutGrid,
    List,
    MoreVertical,
    Pencil,
    Plus,
    Search,
    Trash2,
} from 'lucide-react';
import VirtualList from '../components/VirtualList';
import SongItem, { getScaledSongRowHeight } from '../components/SongItem';
import SearchBar from '../components/SearchBar';
import executeQuery, {
    addSongToUserPlaylist,
    deleteUserPlaylist,
    exportPlaylistToDb,
    isUserPlaylistName,
    removeSongFromUserPlaylist,
    reorderUserPlaylistSongs,
} from '../shared/database';
import {
    sanitizeExportFileName,
    saveOrShareBinaryFile,
} from '../shared/fileExport';
import { buildMultiTokenSearchClause } from '../shared/dbMerger';
import {
    AppContext,
    GRID_SCALE_MAX,
    GRID_SCALE_MIN,
    LIST_SCALE_MAX,
    LIST_SCALE_MIN,
} from '../shared/AppContext';
import usePinchZoom from '../shared/usePinchZoom';
import useHorizontalSwipe from '../shared/useHorizontalSwipe';

export const __version__ = '2.14.1';

const GRID_PAGE_SIZE = 80;
const ADD_SONGS_LIMIT = 100;
const playlistGridScrollCache = new Map();

export default function PlaylistScreen({ routeParams, onNavigate, onReplace, onBack }) {
    const {
        selectedPlaylistId,
        selectedPlaylistName = '',
        siblingPlaylists = [],
        currentIndex = -1,
    } = routeParams;
    const {
        hideCrawlerTabsEnabled,
        listViewMode = 'list',
        toggleListViewMode,
        listScale = 1,
        setListScale,
        gridScale = 1,
        setGridScale,
        editMode,
        setEditMode,
        dbRevision,
        bumpDbRevision,
    } = useContext(AppContext);

    const [playlistModalVisible, setPlaylistModalVisible] = useState(false);
    const [exportingDb, setExportingDb] = useState(false);
    const [addSongsModalVisible, setAddSongsModalVisible] = useState(false);
    const [addSongsQuery, setAddSongsQuery] = useState('');
    const [addSongsCandidates, setAddSongsCandidates] = useState([]);

    const [playlistName, setPlaylistName] = useState(selectedPlaylistName);
    const [playlistSongs, setPlaylistSongs] = useState([]);

    const [playlistSearchVisible, setPlaylistSearchVisible] = useState(false);
    const [playlistOrderStr, setPlaylistOrderStr] = useState('');
    const [playlistSearchStr, setPlaylistSearchStr] = useState('');

    const isGridView = listViewMode === 'grid';
    const isEditablePlaylist = useMemo(
        () => isUserPlaylistName(playlistName),
        [playlistName, dbRevision]
    );
    const showEditControls = editMode && isEditablePlaylist;
    const canReorderSongs = showEditControls && !playlistSearchStr.trim();

    const playlistSongIds = useMemo(
        () => new Set(playlistSongs.map((s) => s.id)),
        [playlistSongs]
    );

    const scrollKey = `playlist|${selectedPlaylistId}|${listViewMode}|${playlistOrderStr}|${playlistSearchStr}|${hideCrawlerTabsEnabled}|${dbRevision}`;

    const resolvedIndex = useMemo(() => {
        if (currentIndex >= 0 && currentIndex < siblingPlaylists.length) {
            return currentIndex;
        }
        return siblingPlaylists.findIndex((p) => p.id === selectedPlaylistId);
    }, [currentIndex, siblingPlaylists, selectedPlaylistId]);

    const goToSiblingPlaylist = (nextIdx) => {
        if (!onReplace || nextIdx < 0 || nextIdx >= siblingPlaylists.length) return;
        const target = siblingPlaylists[nextIdx];
        onReplace({
            screen: 'Playlist',
            params: {
                selectedPlaylistId: target.id,
                selectedPlaylistName: target.name,
                siblingPlaylists,
                currentIndex: nextIdx,
            },
        });
    };

    const pinchHandlers = usePinchZoom(
        isGridView ? gridScale : listScale,
        isGridView ? setGridScale : setListScale,
        {
            min: isGridView ? GRID_SCALE_MIN : LIST_SCALE_MIN,
            max: isGridView ? GRID_SCALE_MAX : LIST_SCALE_MAX,
        }
    );

    const swipeHandlers = useHorizontalSwipe({
        enabled:
            !playlistModalVisible &&
            !addSongsModalVisible &&
            !editMode &&
            siblingPlaylists.length > 1 &&
            resolvedIndex >= 0,
        onSwipeLeft: () => goToSiblingPlaylist(resolvedIndex + 1),
        onSwipeRight: () => goToSiblingPlaylist(resolvedIndex - 1),
    });

    const combinedTouchHandlers = {
        onTouchStart: (e) => {
            pinchHandlers.onTouchStart?.(e);
            swipeHandlers.onTouchStart?.(e);
        },
        onTouchMove: (e) => {
            pinchHandlers.onTouchMove?.(e);
        },
        onTouchEnd: (e) => {
            pinchHandlers.onTouchEnd?.(e);
            swipeHandlers.onTouchEnd?.(e);
        },
        onTouchCancel: (e) => {
            pinchHandlers.onTouchCancel?.(e);
            swipeHandlers.onTouchCancel?.(e);
        },
    };

    const [visibleGridCount, setVisibleGridCount] = useState(() => {
        const saved = playlistGridScrollCache.get(scrollKey);
        return saved ? Math.max(GRID_PAGE_SIZE, saved.visibleCount) : GRID_PAGE_SIZE;
    });
    const gridScrollRef = useRef(null);

    useEffect(() => {
        const saved = playlistGridScrollCache.get(scrollKey);
        setVisibleGridCount(
            saved ? Math.max(GRID_PAGE_SIZE, saved.visibleCount) : GRID_PAGE_SIZE
        );

        executeQuery('SELECT name FROM playlists WHERE id = ?;', [selectedPlaylistId])
            .then((data) => {
                if (data.rows.length > 0) {
                    setPlaylistName(data.rows.item(0).name); // index 0 means we count on unique id
                }
            })
            .catch((err) => console.error(err));

        const { sqlCondition, params: searchParams } = buildMultiTokenSearchClause(
            playlistSearchStr,
            'songs.search_norm',
            false
        );
        const hasChordsClause = hideCrawlerTabsEnabled ? ' AND songs.has_chords = 1' : '';
        const searchClause = sqlCondition ? ` AND (${sqlCondition})` : '';
        const orderClause = playlistOrderStr || ' ORDER BY playlists_songs.id ASC';
        const params = [selectedPlaylistId, ...searchParams];

        const queryStr =
            'SELECT songs.id, songs.name, bands.name AS band_name FROM playlists_songs INNER JOIN songs ON playlists_songs.song_id = songs.id INNER JOIN bands ON songs.band_id = bands.id WHERE playlists_songs.playlist_id = ?';
        executeQuery(queryStr + hasChordsClause + searchClause + orderClause + ';', params)
            .then((data) => {
                setPlaylistSongs(data.rows._array);
            })
            .catch((err) => console.error(err));
    }, [
        selectedPlaylistId,
        playlistOrderStr,
        playlistSearchStr,
        hideCrawlerTabsEnabled,
        dbRevision,
        scrollKey,
    ]);

    useEffect(() => {
        if (!addSongsModalVisible) return;
        let isMounted = true;

        const { sqlCondition, params: searchParams } = buildMultiTokenSearchClause(
            addSongsQuery,
            'songs.search_norm',
            false
        );
        const conditions = [];
        if (hideCrawlerTabsEnabled) {
            conditions.push('COALESCE(songs.has_chords, 1) = 1');
        }
        if (sqlCondition) {
            conditions.push(sqlCondition);
        }
        const whereClause =
            conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        const sql = `
            SELECT songs.id, songs.name, bands.name AS band_name
            FROM songs
            INNER JOIN bands ON songs.band_id = bands.id
            ${whereClause}
            ORDER BY LOWER(songs.name) ASC, LOWER(bands.name) ASC
            LIMIT ${ADD_SONGS_LIMIT};
        `;

        executeQuery(sql, searchParams)
            .then((res) => {
                if (isMounted) {
                    setAddSongsCandidates(res.rows._array);
                }
            })
            .catch((err) => console.error(err));

        return () => {
            isMounted = false;
        };
    }, [addSongsModalVisible, addSongsQuery, hideCrawlerTabsEnabled, dbRevision]);

    useEffect(() => {
        if (!isGridView || !gridScrollRef.current || playlistSongs.length === 0) {
            return;
        }
        const saved = playlistGridScrollCache.get(scrollKey);
        const targetTop = saved ? saved.scrollTop : 0;
        const rafId = requestAnimationFrame(() => {
            if (gridScrollRef.current) {
                gridScrollRef.current.scrollTop = targetTop;
            }
        });
        return () => cancelAnimationFrame(rafId);
    }, [isGridView, playlistSongs, scrollKey]);

    const handleGridScroll = (e) => {
        const el = e.currentTarget;
        let nextVisible = visibleGridCount;
        if (el.scrollTop + el.clientHeight >= el.scrollHeight - 240) {
            if (visibleGridCount < playlistSongs.length) {
                nextVisible = Math.min(playlistSongs.length, visibleGridCount + GRID_PAGE_SIZE);
                setVisibleGridCount(nextVisible);
            }
        }
        if (playlistSongs.length > 0) {
            playlistGridScrollCache.set(scrollKey, {
                scrollTop: el.scrollTop,
                visibleCount: nextVisible,
            });
        }
    };

    const openAddSongsModal = () => {
        setPlaylistModalVisible(false);
        setAddSongsQuery('');
        setAddSongsModalVisible(true);
    };

    const handleExportPlaylist = async () => {
        if (exportingDb) return;
        setExportingDb(true);
        try {
            const { bytes, playlistName: exportedName } =
                await exportPlaylistToDb(selectedPlaylistId);
            const fileName = sanitizeExportFileName(exportedName || playlistName, '.db');
            await saveOrShareBinaryFile(bytes, fileName, {
                title: `${exportedName || playlistName} (.db)`,
                dialogTitle: `Export ${exportedName || playlistName}`,
            });
            setPlaylistModalVisible(false);
        } catch (err) {
            console.error('Failed to export playlist:', err);
        } finally {
            setExportingDb(false);
        }
    };

    const handleDeleteCurrentPlaylist = async () => {
        if (!isEditablePlaylist) return;
        if (!window.confirm(`Delete playlist "${playlistName}"?`)) {
            return;
        }
        try {
            await deleteUserPlaylist(playlistName);
            setPlaylistModalVisible(false);
            bumpDbRevision();
            onBack();
        } catch (err) {
            console.error(err);
        }
    };

    const handleRemoveSong = async (e, songId) => {
        e.stopPropagation();
        try {
            const ok = await removeSongFromUserPlaylist(playlistName, songId);
            if (ok) {
                setPlaylistSongs((prev) => prev.filter((s) => s.id !== songId));
                bumpDbRevision();
            }
        } catch (err) {
            console.error(err);
        }
    };

    const handleMoveSong = async (e, idx, direction) => {
        e.stopPropagation();
        const targetIdx = idx + direction;
        if (targetIdx < 0 || targetIdx >= playlistSongs.length) return;

        const nextSongs = [...playlistSongs];
        const [moved] = nextSongs.splice(idx, 1);
        nextSongs.splice(targetIdx, 0, moved);

        setPlaylistSongs(nextSongs);
        if (playlistOrderStr !== '') {
            setPlaylistOrderStr('');
        }
        try {
            await reorderUserPlaylistSongs(
                playlistName,
                nextSongs.map((s) => s.id)
            );
            bumpDbRevision();
        } catch (err) {
            console.error(err);
        }
    };

    const handleToggleCandidateSong = async (song) => {
        const alreadyIn = playlistSongIds.has(song.id);
        try {
            if (alreadyIn) {
                const ok = await removeSongFromUserPlaylist(playlistName, song.id);
                if (ok) {
                    setPlaylistSongs((prev) => prev.filter((s) => s.id !== song.id));
                    bumpDbRevision();
                }
            } else {
                const ok = await addSongToUserPlaylist(playlistName, song.id);
                if (ok) {
                    setPlaylistSongs((prev) => [...prev, song]);
                    bumpDbRevision();
                }
            }
        } catch (err) {
            console.error(err);
        }
    };

    const siblingSongs = useMemo(
        () => playlistSongs.map((s) => ({ id: s.id, originStr: playlistName })),
        [playlistSongs, playlistName]
    );

    const navigateWithSongSiblings = (navTarget) => {
        if (navTarget?.screen === 'Song') {
            const targetId = navTarget.params?.selectedSongId;
            const idx = siblingSongs.findIndex((s) => s.id === targetId);
            onNavigate({
                ...navTarget,
                params: {
                    ...navTarget.params,
                    siblingSongs,
                    currentIndex: idx,
                },
            });
            return;
        }
        onNavigate(navTarget);
    };

    const gridMinColPx = Math.round(148 * gridScale);
    const gridGapPx = Math.max(8, Math.round(10 * gridScale));
    const gridContainerStyle = {
        display: 'grid',
        gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${gridMinColPx}px), 1fr))`,
        gap: gridGapPx,
        padding: Math.max(10, Math.round(12 * gridScale)),
        alignContent: 'start',
    };

    const gridCardStyle = {
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        minHeight: Math.max(56, Math.round(76 * gridScale)),
        padding: `${Math.max(10, Math.round(14 * gridScale))}px ${Math.max(10, Math.round(12 * gridScale))}px`,
        borderRadius: 10,
        border: '1px solid var(--border-color)',
        background: 'var(--bg-surface)',
        color: 'var(--text-primary)',
        fontSize: `${1.05 * gridScale}rem`,
        lineHeight: 1.3,
        cursor: 'pointer',
        wordBreak: 'break-word',
        boxSizing: 'border-box',
    };

    const openSong = (item, idx) => {
        onNavigate({
            screen: 'Song',
            params: {
                selectedSongId: item.id,
                originStr: playlistName,
                siblingSongs,
                currentIndex: idx,
            },
        });
    };

    const renderSongEditControls = (item, idx) => (
        <div
            style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                flexShrink: 0,
            }}
            onClick={(e) => e.stopPropagation()}>
            {canReorderSongs && (
                <>
                    <button
                        type="button"
                        className="icon-btn"
                        title="Move Up"
                        disabled={idx <= 0}
                        style={{ padding: 4, opacity: idx <= 0 ? 0.35 : 1 }}
                        onClick={(e) => handleMoveSong(e, idx, -1)}>
                        <ArrowUp size={16} />
                    </button>
                    <button
                        type="button"
                        className="icon-btn"
                        title="Move Down"
                        disabled={idx < 0 || idx >= playlistSongs.length - 1}
                        style={{
                            padding: 4,
                            opacity:
                                idx < 0 || idx >= playlistSongs.length - 1 ? 0.35 : 1,
                        }}
                        onClick={(e) => handleMoveSong(e, idx, 1)}>
                        <ArrowDown size={16} />
                    </button>
                </>
            )}
            <button
                type="button"
                className="icon-btn"
                title="Remove from playlist"
                style={{ padding: 4, color: '#dc2626' }}
                onClick={(e) => handleRemoveSong(e, item.id)}>
                <Trash2 size={16} />
            </button>
        </div>
    );

    return (
        <>
            <header className="app-header">
                <div className="header-left">
                    <button className="icon-btn" onClick={onBack}>
                        <ArrowLeft size={22} />
                    </button>
                    <h1 className="header-title">{playlistName}</h1>
                </div>
                <div className="header-actions">
                    <button
                        className="icon-btn"
                        title="Search"
                        onClick={() => setPlaylistSearchVisible(!playlistSearchVisible)}>
                        <Search size={22} />
                    </button>
                    <button
                        type="button"
                        className="icon-btn"
                        aria-label={`Switch to ${isGridView ? 'list' : 'grid'} view`}
                        title={`Switch to ${isGridView ? 'list' : 'grid'} view`}
                        onClick={toggleListViewMode}>
                        {isGridView ? <LayoutGrid size={20} /> : <List size={20} />}
                    </button>
                    <button
                        className="icon-btn"
                        title="Options & Edit Mode"
                        onClick={() => setPlaylistModalVisible(true)}
                        style={
                            editMode
                                ? {
                                      color: 'var(--accent-color)',
                                      background: 'rgba(var(--accent-rgb, 37, 99, 235), 0.14)',
                                      borderRadius: 8,
                                  }
                                : undefined
                        }>
                        <MoreVertical size={22} />
                    </button>
                </div>
            </header>

            {playlistSearchVisible && (
                <SearchBar
                    placeholder="Song (or key:G, -capo, drop:2, lyrics:...)"
                    value={playlistSearchStr}
                    onChange={setPlaylistSearchStr}
                    onClear={() => setPlaylistSearchStr('')}
                    onClose={() => setPlaylistSearchVisible(false)}
                    showDorksHelp={true}
                />
            )}

            {editMode && (
                <div
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '8px 14px',
                        borderBottom: '1px solid var(--border-color)',
                        background: 'rgba(var(--accent-rgb, 37, 99, 235), 0.1)',
                        fontSize: '0.84rem',
                        flexShrink: 0,
                    }}>
                    <span style={{ fontWeight: 700, color: 'var(--accent-color)' }}>
                        {isEditablePlaylist
                            ? 'Edit Mode'
                            : 'Edit Mode (Built-in playlist)'}
                    </span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        {isEditablePlaylist && (
                            <button
                                type="button"
                                className="btn-primary"
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    padding: '5px 10px',
                                    fontSize: '0.8rem',
                                }}
                                onClick={openAddSongsModal}>
                                <Plus size={14} /> Add Songs...
                            </button>
                        )}
                        <button
                            type="button"
                            className="btn-primary"
                            style={{
                                padding: '5px 10px',
                                fontSize: '0.8rem',
                                background: 'var(--bg-surface)',
                                color: 'var(--text-primary)',
                                border: '1px solid var(--border-color)',
                            }}
                            onClick={() => setEditMode(false)}>
                            Done
                        </button>
                    </div>
                </div>
            )}

            {playlistSongs.length === 0 && !playlistSearchStr && isEditablePlaylist ? (
                <main
                    className="content-scroll"
                    style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 12,
                        padding: 24,
                        textAlign: 'center',
                        color: 'var(--text-secondary)',
                    }}
                    {...combinedTouchHandlers}>
                    <div style={{ fontSize: '0.95rem' }}>
                        This playlist has no songs yet.
                    </div>
                    <button
                        type="button"
                        className="btn-primary"
                        style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            padding: '10px 16px',
                        }}
                        onClick={openAddSongsModal}>
                        <Plus size={16} /> Add Songs...
                    </button>
                </main>
            ) : isGridView ? (
                <main
                    ref={gridScrollRef}
                    className="content-scroll"
                    style={{ touchAction: 'pan-y' }}
                    onScroll={handleGridScroll}
                    {...combinedTouchHandlers}>
                    <div style={gridContainerStyle}>
                        {playlistSongs.slice(0, visibleGridCount).map((item, idx) => (
                            <div
                                key={item.id}
                                role="button"
                                tabIndex={0}
                                style={gridCardStyle}
                                onClick={() => openSong(item, idx)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                        e.preventDefault();
                                        openSong(item, idx);
                                    }
                                }}>
                                <div
                                    style={{
                                        display: 'flex',
                                        alignItems: 'flex-start',
                                        justifyContent: 'space-between',
                                        gap: 6,
                                    }}>
                                    <div style={{ fontWeight: 700 }}>{item.name}</div>
                                    {showEditControls && renderSongEditControls(item, idx)}
                                </div>
                                {item.band_name && (
                                    <div
                                        style={{
                                            fontSize: `${0.88 * gridScale}rem`,
                                            color: 'var(--text-secondary)',
                                            marginTop: 4,
                                        }}>
                                        {item.band_name}
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                </main>
            ) : (
                <VirtualList
                    items={playlistSongs}
                    itemHeight={getScaledSongRowHeight(listScale)}
                    scrollKey={scrollKey}
                    containerProps={{
                        ...combinedTouchHandlers,
                        style: { touchAction: 'pan-y' },
                    }}
                    renderItem={(item) => {
                        const idx = playlistSongs.findIndex((s) => s.id === item.id);
                        return (
                            <div
                                style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    width: '100%',
                                }}>
                                <div style={{ flex: 1, minWidth: 0 }}>
                                    <SongItem
                                        id={item.id}
                                        name={item.name}
                                        band_name={item.band_name}
                                        ft_band_name=""
                                        onNavigate={navigateWithSongSiblings}
                                        originStr={playlistName}
                                        scale={listScale}
                                    />
                                </div>
                                {showEditControls && (
                                    <div style={{ paddingRight: 8 }}>
                                        {renderSongEditControls(item, idx)}
                                    </div>
                                )}
                            </div>
                        );
                    }}
                />
            )}

            {playlistModalVisible && (
                <div className="modal-backdrop" onClick={() => setPlaylistModalVisible(false)}>
                    <div className="modal-card" onClick={(e) => e.stopPropagation()}>
                        {/* General Edit Mode Switch */}
                        <div
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                paddingBottom: 12,
                                marginBottom: 12,
                                borderBottom: '1px solid var(--border-color)',
                            }}>
                            <div
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 8,
                                    fontWeight: 700,
                                }}>
                                <Pencil size={16} />
                                Edit Mode
                            </div>
                            <button
                                type="button"
                                onClick={() => {
                                    setEditMode(!editMode);
                                    setPlaylistModalVisible(false);
                                }}
                                style={{
                                    padding: '5px 12px',
                                    borderRadius: 999,
                                    border: '1px solid var(--border-color)',
                                    fontWeight: 700,
                                    fontSize: '0.8rem',
                                    background: editMode
                                        ? 'var(--accent-color)'
                                        : 'var(--bg-primary)',
                                    color: editMode ? '#ffffff' : 'var(--text-primary)',
                                    cursor: 'pointer',
                                }}>
                                {editMode ? 'ON' : 'OFF'}
                            </button>
                        </div>

                        <div
                            style={{
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 8,
                                marginBottom: 14,
                            }}>
                            {isEditablePlaylist && (
                                <button
                                    type="button"
                                    className="btn-primary"
                                    style={{
                                        width: '100%',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        gap: 6,
                                        padding: '10px 14px',
                                    }}
                                    onClick={openAddSongsModal}>
                                    <Plus size={16} /> Add Songs...
                                </button>
                            )}

                            <button
                                type="button"
                                className="btn-primary"
                                disabled={exportingDb}
                                style={{
                                    width: '100%',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: 6,
                                    padding: '10px 14px',
                                    background: 'var(--bg-primary)',
                                    color: 'var(--text-primary)',
                                    border: '1px solid var(--border-color)',
                                    opacity: exportingDb ? 0.6 : 1,
                                }}
                                onClick={handleExportPlaylist}>
                                <Download size={16} />
                                {exportingDb ? 'Exporting...' : 'Export Playlist (.db)'}
                            </button>

                            {isEditablePlaylist && (
                                <button
                                    type="button"
                                    className="btn-primary"
                                    style={{
                                        width: '100%',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        gap: 6,
                                        padding: '10px 14px',
                                        background: '#dc2626',
                                        color: '#ffffff',
                                    }}
                                    onClick={handleDeleteCurrentPlaylist}>
                                    <Trash2 size={16} /> Delete Playlist
                                </button>
                            )}
                        </div>

                        <p style={{ marginTop: 0 }}>Order:</p>
                        <button
                            className="modal-sort-option"
                            onClick={() => {
                                setPlaylistOrderStr('');
                                setPlaylistModalVisible(false);
                            }}>
                            Original
                        </button>
                        <button
                            className="modal-sort-option"
                            onClick={() => {
                                setPlaylistOrderStr(' ORDER BY bands.name');
                                setPlaylistModalVisible(false);
                            }}>
                            Band Ascending: A <ArrowRight size={14} /> Z
                        </button>
                        <button
                            className="modal-sort-option"
                            onClick={() => {
                                setPlaylistOrderStr(' ORDER BY bands.name DESC');
                                setPlaylistModalVisible(false);
                            }}>
                            Band Descending: Z <ArrowRight size={14} /> A
                        </button>
                        <button
                            className="modal-sort-option"
                            onClick={() => {
                                setPlaylistOrderStr(' ORDER BY songs.name');
                                setPlaylistModalVisible(false);
                            }}>
                            Song Ascending: A <ArrowRight size={14} /> Z
                        </button>
                        <button
                            className="modal-sort-option"
                            onClick={() => {
                                setPlaylistOrderStr(' ORDER BY songs.name DESC');
                                setPlaylistModalVisible(false);
                            }}>
                            Song Descending: Z <ArrowRight size={14} /> A
                        </button>
                        <div style={{ display: 'flex', justifyContent: 'center', marginTop: 22 }}>
                            <button
                                className="btn-primary"
                                onClick={() => setPlaylistModalVisible(false)}>
                                Close
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {addSongsModalVisible && (
                <div
                    className="modal-backdrop"
                    onClick={() => setAddSongsModalVisible(false)}>
                    <div
                        className="modal-card"
                        style={{
                            width: 'min(92vw, 480px)',
                            maxHeight: '82vh',
                            display: 'flex',
                            flexDirection: 'column',
                            padding: 0,
                            overflow: 'hidden',
                        }}
                        onClick={(e) => e.stopPropagation()}>
                        <div
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                padding: '12px 14px',
                                borderBottom: '1px solid var(--border-color)',
                                fontWeight: 700,
                            }}>
                            <span>Add Songs to &ldquo;{playlistName}&rdquo;</span>
                            <button
                                type="button"
                                className="btn-primary"
                                style={{ padding: '5px 12px', fontSize: '0.82rem' }}
                                onClick={() => setAddSongsModalVisible(false)}>
                                Done
                            </button>
                        </div>

                        <SearchBar
                            placeholder="Search song (or key:G, -capo, lyrics:...)"
                            value={addSongsQuery}
                            onChange={setAddSongsQuery}
                            onClear={() => setAddSongsQuery('')}
                            showDorksHelp={true}
                        />

                        <div
                            style={{
                                flex: 1,
                                overflowY: 'auto',
                                WebkitOverflowScrolling: 'touch',
                            }}>
                            {addSongsCandidates.length === 0 ? (
                                <div
                                    style={{
                                        padding: 20,
                                        textAlign: 'center',
                                        color: 'var(--text-secondary)',
                                        fontSize: '0.9rem',
                                    }}>
                                    No matching songs found.
                                </div>
                            ) : (
                                addSongsCandidates.map((song) => {
                                    const inPlaylist = playlistSongIds.has(song.id);
                                    return (
                                        <div
                                            key={song.id}
                                            role="button"
                                            tabIndex={0}
                                            onClick={() => handleToggleCandidateSong(song)}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter' || e.key === ' ') {
                                                    e.preventDefault();
                                                    handleToggleCandidateSong(song);
                                                }
                                            }}
                                            style={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'space-between',
                                                gap: 10,
                                                padding: '10px 14px',
                                                borderBottom: '1px solid var(--border-color)',
                                                background: inPlaylist
                                                    ? 'rgba(var(--accent-rgb, 37, 99, 235), 0.1)'
                                                    : 'transparent',
                                                cursor: 'pointer',
                                            }}>
                                            <div style={{ minWidth: 0, flex: 1 }}>
                                                <div
                                                    style={{
                                                        fontWeight: 700,
                                                        fontSize: '0.92rem',
                                                        color: 'var(--text-primary)',
                                                        wordBreak: 'break-word',
                                                    }}>
                                                    {song.name}
                                                </div>
                                                {song.band_name && (
                                                    <div
                                                        style={{
                                                            fontSize: '0.8rem',
                                                            color: 'var(--text-secondary)',
                                                        }}>
                                                        {song.band_name}
                                                    </div>
                                                )}
                                            </div>
                                            <span
                                                style={{
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: 4,
                                                    padding: '4px 10px',
                                                    borderRadius: 999,
                                                    fontSize: '0.78rem',
                                                    fontWeight: 700,
                                                    flexShrink: 0,
                                                    border: inPlaylist
                                                        ? '1px solid var(--accent-color)'
                                                        : '1px solid var(--border-color)',
                                                    background: inPlaylist
                                                        ? 'var(--accent-color)'
                                                        : 'var(--bg-primary)',
                                                    color: inPlaylist
                                                        ? '#ffffff'
                                                        : 'var(--text-primary)',
                                                }}>
                                                {inPlaylist ? (
                                                    <>
                                                        <Check size={13} /> Added
                                                    </>
                                                ) : (
                                                    <>
                                                        <Plus size={13} /> Add
                                                    </>
                                                )}
                                            </span>
                                        </div>
                                    );
                                })
                            )}
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}
