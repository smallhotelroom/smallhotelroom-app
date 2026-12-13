/**
 * @file src/screens/HomeScreen.jsx
 * @version 3.16.1
 * Canonical SHR HomeScreen layout:
 * 1) Header: Left { Menu (3 bars -> Settings), SHR } | Right { Metronome, Tuner, DarkMode, Search, MoreVertical (3 dots) }
 * 2) Top Tab Bar: PLAYLISTS (long-press -> Reorder / + New Playlist...) | BANDS | SONGS + far-right global List/Grid toggle
 * 3) Infinite scroll list/grid + Persistent per-mode pinch-to-zoom + Horizontal swipe between tabs + Edit Mode (create/delete/reorder playlists & create new songs) + Contextual 3-dots Sort & Edit Modal + Pixel-perfect scroll restoration
 * 4) Shared SearchBar with Google-dork filter chips on the Songs tab (lyrics searched via `lyrics:`)
 */
import React, { useContext, useEffect, useRef, useState } from 'react';
import {
    ArrowDown,
    ArrowUp,
    LayoutGrid,
    List,
    Menu,
    Moon,
    MoreVertical,
    Pencil,
    Plus,
    Search,
    Sun,
    Trash2,
} from 'lucide-react';
import SearchBar from '../components/SearchBar';
import executeQuery, {
    createUserPlaylist,
    deleteUserPlaylist,
    getCustomPlaylistOrder,
    isUserPlaylistName,
    saveCustomPlaylistOrder,
} from '../shared/database';
import { buildMultiTokenSearchClause, normalizeSearchText } from '../shared/dbMerger';
import {
    AppContext,
    GRID_SCALE_MAX,
    GRID_SCALE_MIN,
    LIST_SCALE_MAX,
    LIST_SCALE_MIN,
} from '../shared/AppContext';
import usePinchZoom from '../shared/usePinchZoom';
import useHorizontalSwipe from '../shared/useHorizontalSwipe';
import {
    getMetronomeState,
    subscribeMetronomeState,
} from '../shared/audioEngine';

export const __version__ = '3.16.1';

const PAGE_SIZE = 80;
const TAB_ORDER = ['Playlists', 'Bands', 'Songs'];
const homeScrollCache = new Map();

export function MetronomeIcon({ size = 20 }) {
    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round">
            <polygon points="6 21 10 3 14 3 18 21 6 21" />
            <line x1="12" y1="15" x2="19" y2="6" />
            <circle cx="16.5" cy="9" r="1.5" fill="currentColor" />
        </svg>
    );
}

export function TuningForkIcon({ size = 20 }) {
    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round">
            <path d="M7 3v7a5 5 0 0 0 10 0V3" />
            <line x1="12" y1="15" x2="12" y2="21" />
        </svg>
    );
}

export default function HomeScreen({ onNavigate }) {
    const {
        currentTab,
        setCurrentTab,
        tabOrders,
        setTabOrders,
        homeSearchVisible,
        setHomeSearchVisible,
        homeSearchStr,
        setHomeSearchStr,
        homeModalVisible,
        setHomeModalVisible,
        editMode,
        setEditMode,
        darkMode,
        setDarkMode,
        hideCrawlerTabsEnabled = true,
        dbRevision,
        bumpDbRevision,
        listViewMode = 'list',
        toggleListViewMode,
        listScale = 1,
        setListScale,
        gridScale = 1,
        setGridScale,
    } = useContext(AppContext);

    const [playlistMenuOpen, setPlaylistMenuOpen] = useState(false);
    const [newPlaylistModalVisible, setNewPlaylistModalVisible] = useState(false);
    const [newPlaylistName, setNewPlaylistName] = useState('');
    const [newPlaylistError, setNewPlaylistError] = useState('');

    const longPressTimerRef = useRef(null);
    const longPressTriggeredRef = useRef(false);

    const isGridView = listViewMode === 'grid';
    const currentOrder = tabOrders[currentTab] || 'ASC';
    const scrollKey = `${currentTab}|${listViewMode}|${currentOrder}|${homeSearchStr}|${hideCrawlerTabsEnabled}|${dbRevision}`;

    const pinchHandlers = usePinchZoom(
        isGridView ? gridScale : listScale,
        isGridView ? setGridScale : setListScale,
        {
            min: isGridView ? GRID_SCALE_MIN : LIST_SCALE_MIN,
            max: isGridView ? GRID_SCALE_MAX : LIST_SCALE_MAX,
        }
    );

    const swipeHandlers = useHorizontalSwipe({
        enabled: !homeModalVisible && !newPlaylistModalVisible && !playlistMenuOpen && !editMode,
        onSwipeLeft: () => {
            const idx = TAB_ORDER.indexOf(currentTab);
            if (idx >= 0 && idx < TAB_ORDER.length - 1) {
                setCurrentTab(TAB_ORDER[idx + 1]);
            }
        },
        onSwipeRight: () => {
            const idx = TAB_ORDER.indexOf(currentTab);
            if (idx > 0) {
                setCurrentTab(TAB_ORDER[idx - 1]);
            }
        },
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

    const [items, setItems] = useState([]);
    const [visibleCount, setVisibleCount] = useState(() => {
        const saved = homeScrollCache.get(scrollKey);
        return saved ? Math.max(PAGE_SIZE, saved.visibleCount) : PAGE_SIZE;
    });
    const [metroState, setMetroState] = useState(() => getMetronomeState());
    const scrollRef = useRef(null);

    useEffect(() => {
        return subscribeMetronomeState((st) => setMetroState(st));
    }, []);

    const clearLongPressTimer = () => {
        if (longPressTimerRef.current) {
            clearTimeout(longPressTimerRef.current);
            longPressTimerRef.current = null;
        }
    };

    const handlePlaylistTabPointerDown = () => {
        longPressTriggeredRef.current = false;
        clearLongPressTimer();
        longPressTimerRef.current = setTimeout(() => {
            longPressTriggeredRef.current = true;
            setPlaylistMenuOpen(true);
        }, 450);
    };

    const handleTabClick = (tabName) => {
        if (tabName === 'Playlists' && longPressTriggeredRef.current) {
            longPressTriggeredRef.current = false;
            return;
        }
        setPlaylistMenuOpen(false);
        if (currentTab === tabName) {
            toggleListViewMode();
            return;
        }
        setCurrentTab(tabName);
    };

    const handleSelectSortOrder = (nextOrder) => {
        setTabOrders({ ...tabOrders, [currentTab]: nextOrder });
        setHomeModalVisible(false);
    };

    const openNewPlaylistModal = () => {
        setPlaylistMenuOpen(false);
        setHomeModalVisible(false);
        setNewPlaylistName('');
        setNewPlaylistError('');
        setNewPlaylistModalVisible(true);
    };

    const openNewSongEditor = () => {
        setHomeModalVisible(false);
        onNavigate({ screen: 'SongEditor', params: {} });
    };

    const handleCreatePlaylist = async (e) => {
        e.preventDefault();
        setNewPlaylistError('');
        try {
            await createUserPlaylist(newPlaylistName);
            setNewPlaylistModalVisible(false);
            setNewPlaylistName('');
            setCurrentTab('Playlists');
            bumpDbRevision();
        } catch (err) {
            setNewPlaylistError(err?.message || 'Could not create playlist.');
        }
    };

    const handleDeletePlaylist = async (e, playlistName) => {
        e.stopPropagation();
        if (!window.confirm(`Delete playlist "${playlistName}"?`)) {
            return;
        }
        try {
            await deleteUserPlaylist(playlistName);
            bumpDbRevision();
        } catch (err) {
            console.error(err);
        }
    };

    const handleMovePlaylist = (e, idx, direction) => {
        e.stopPropagation();
        const targetIdx = idx + direction;
        if (targetIdx < 0 || targetIdx >= items.length) return;
        const nextItems = [...items];
        const [moved] = nextItems.splice(idx, 1);
        nextItems.splice(targetIdx, 0, moved);
        setItems(nextItems);
        saveCustomPlaylistOrder(nextItems.map((p) => p.name));
        if (currentOrder !== 'Custom') {
            setTabOrders({ ...tabOrders, Playlists: 'Custom' });
        }
    };

    useEffect(() => {
        let isMounted = true;
        const saved = homeScrollCache.get(scrollKey);
        setVisibleCount(saved ? Math.max(PAGE_SIZE, saved.visibleCount) : PAGE_SIZE);

        async function loadTabItems() {
            try {
                let sql = '';
                let params = [];

                if (currentTab === 'Playlists') {
                    const { sqlCondition, params: searchParams } =
                        buildMultiTokenSearchClause(
                            homeSearchStr,
                            'playlists.search_norm',
                            false
                        );
                    const whereClause = sqlCondition ? `WHERE ${sqlCondition}` : '';
                    params = searchParams;

                    const orderClause =
                        currentOrder === 'Original' || currentOrder === 'Custom'
                            ? 'ORDER BY playlists.id ASC'
                            : `ORDER BY LOWER(playlists.name) ${currentOrder}`;

                    sql = `SELECT playlists.id, playlists.name FROM playlists ${whereClause} ${orderClause};`;
                } else if (currentTab === 'Bands') {
                    const { sqlCondition, params: searchParams } =
                        buildMultiTokenSearchClause(
                            homeSearchStr,
                            'bands.search_norm',
                            false
                        );
                    const conditions = [];
                    if (hideCrawlerTabsEnabled) {
                        conditions.push('COALESCE(bands.has_chords, 1) = 1');
                    }
                    if (sqlCondition) {
                        conditions.push(sqlCondition);
                    }
                    const whereClause =
                        conditions.length > 0
                            ? `WHERE ${conditions.join(' AND ')}`
                            : '';
                    params = searchParams;

                    sql = `SELECT bands.id, bands.name FROM bands ${whereClause} ORDER BY LOWER(bands.name) ${currentOrder};`;
                } else {
                    const { sqlCondition, params: searchParams } =
                        buildMultiTokenSearchClause(
                            homeSearchStr,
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
                        conditions.length > 0
                            ? `WHERE ${conditions.join(' AND ')}`
                            : '';
                    params = searchParams;

                    sql = `
                        SELECT songs.id, songs.name, songs.origin_id, bands.name AS band_name
                        FROM songs
                        INNER JOIN bands ON songs.band_id = bands.id
                        ${whereClause}
                        ORDER BY LOWER(songs.name) ${currentOrder}, LOWER(bands.name) ${currentOrder};
                    `;
                }

                const res = await executeQuery(sql, params);
                let rows = res.rows._array;

                if (currentTab === 'Playlists' && currentOrder === 'Custom') {
                    const savedOrder = getCustomPlaylistOrder();
                    if (savedOrder.length > 0) {
                        const orderMap = new Map(
                            savedOrder.map((name, idx) => [normalizeSearchText(name), idx])
                        );
                        rows = [...rows].sort((a, b) => {
                            const ia = orderMap.has(normalizeSearchText(a.name))
                                ? orderMap.get(normalizeSearchText(a.name))
                                : Number.MAX_SAFE_INTEGER;
                            const ib = orderMap.has(normalizeSearchText(b.name))
                                ? orderMap.get(normalizeSearchText(b.name))
                                : Number.MAX_SAFE_INTEGER;
                            if (ia !== ib) return ia - ib;
                            return a.id - b.id;
                        });
                    }
                }

                if (isMounted) {
                    setItems(rows);
                }
            } catch (err) {
                console.error(err);
            }
        }

        loadTabItems();
        return () => {
            isMounted = false;
        };
    }, [currentTab, currentOrder, homeSearchStr, hideCrawlerTabsEnabled, dbRevision, scrollKey]);

    useEffect(() => {
        if (!scrollRef.current || items.length === 0) {
            return;
        }
        const saved = homeScrollCache.get(scrollKey);
        const targetTop = saved ? saved.scrollTop : 0;
        const rafId = requestAnimationFrame(() => {
            if (scrollRef.current) {
                scrollRef.current.scrollTop = targetTop;
            }
        });
        return () => cancelAnimationFrame(rafId);
    }, [items, scrollKey]);

    const handleScroll = (e) => {
        const el = e.currentTarget;
        let nextVisible = visibleCount;
        if (el.scrollTop + el.clientHeight >= el.scrollHeight - 240) {
            if (visibleCount < items.length) {
                nextVisible = Math.min(items.length, visibleCount + PAGE_SIZE);
                setVisibleCount(nextVisible);
            }
        }
        if (items.length > 0) {
            homeScrollCache.set(scrollKey, {
                scrollTop: el.scrollTop,
                visibleCount: nextVisible,
            });
        }
    };

    const visibleItems = items.slice(0, visibleCount);

    const sortOptions =
        currentTab === 'Playlists'
            ? [
                  { id: 'Original', label: 'Original Order' },
                  { id: 'Custom', label: 'Custom Order' },
                  { id: 'ASC', label: 'A → Z (Ascending)' },
                  { id: 'DESC', label: 'Z → A (Descending)' },
              ]
            : [
                  { id: 'ASC', label: 'A → Z (Ascending)' },
                  { id: 'DESC', label: 'Z → A (Descending)' },
              ];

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

    const listRowStyle = {
        minHeight: Math.max(48, Math.round(52 * listScale)),
        padding: `${Math.max(10, Math.round(15 * listScale))}px 15px`,
        fontSize: `${listScale}rem`,
        lineHeight: 1.3,
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '0 6px',
    };

    const handleItemActivate = (item, idx) => {
        if (currentTab === 'Playlists') {
            onNavigate({
                screen: 'Playlist',
                params: {
                    selectedPlaylistId: item.id,
                    selectedPlaylistName: item.name,
                    siblingPlaylists: items.map((p) => ({ id: p.id, name: p.name })),
                    currentIndex: idx,
                },
            });
            return;
        }
        if (currentTab === 'Bands') {
            onNavigate({
                screen: 'Band',
                params: {
                    selectedBandId: item.id,
                    selectedBandName: item.name,
                    siblingBands: items.map((b) => ({ id: b.id, name: b.name })),
                    currentIndex: idx,
                },
            });
            return;
        }
        onNavigate({
            screen: 'Song',
            params: {
                selectedSongId: item.id,
                originStr: item.band_name,
                siblingSongs: items.map((s) => ({
                    id: s.id,
                    originStr: s.band_name,
                })),
                currentIndex: idx,
            },
        });
    };

    const handleCardKeyDown = (e, item, idx) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handleItemActivate(item, idx);
        }
    };

    const renderPlaylistEditControls = (item, idx) => {
        const canDelete = isUserPlaylistName(item.name);
        return (
            <div
                style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    marginLeft: 'auto',
                    flexShrink: 0,
                }}
                onClick={(e) => e.stopPropagation()}>
                <button
                    type="button"
                    className="icon-btn"
                    title="Move Up"
                    disabled={idx === 0}
                    style={{ padding: 4, opacity: idx === 0 ? 0.35 : 1 }}
                    onClick={(e) => handleMovePlaylist(e, idx, -1)}>
                    <ArrowUp size={16} />
                </button>
                <button
                    type="button"
                    className="icon-btn"
                    title="Move Down"
                    disabled={idx === items.length - 1}
                    style={{
                        padding: 4,
                        opacity: idx === items.length - 1 ? 0.35 : 1,
                    }}
                    onClick={(e) => handleMovePlaylist(e, idx, 1)}>
                    <ArrowDown size={16} />
                </button>
                {canDelete && (
                    <button
                        type="button"
                        className="icon-btn"
                        title="Delete Playlist"
                        style={{ padding: 4, color: '#dc2626' }}
                        onClick={(e) => handleDeletePlaylist(e, item.name)}>
                        <Trash2 size={16} />
                    </button>
                )}
            </div>
        );
    };

    return (
        <>
            <header className="app-header">
                <div className="header-left">
                    <button
                        className="icon-btn"
                        title="Settings"
                        onClick={() => onNavigate({ screen: 'Settings' })}>
                        <Menu size={22} />
                    </button>
                    <h1 className="header-title">Small Hotel Room (App)</h1>
                </div>

                <div className="header-actions">
                    <button
                        className="icon-btn"
                        title="SHR Metronome"
                        onClick={() => onNavigate({ screen: 'Metronome' })}
                        style={
                            metroState.isPlaying
                                ? {
                                      color: '#f59e0b',
                                      background: 'rgba(245, 158, 11, 0.14)',
                                      borderRadius: 8,
                                  }
                                : undefined
                        }>
                        <MetronomeIcon size={20} />
                    </button>

                    <button
                        className="icon-btn"
                        title="SHR Tuner"
                        onClick={() => onNavigate({ screen: 'Tuner' })}>
                        <TuningForkIcon size={20} />
                    </button>

                    <button
                        className="icon-btn"
                        title="Toggle Dark Mode"
                        onClick={() => setDarkMode(!darkMode)}>
                        {darkMode ? <Sun size={20} /> : <Moon size={20} />}
                    </button>

                    <button
                        className="icon-btn"
                        title="Search"
                        onClick={() => {
                            if (homeSearchVisible) {
                                setHomeSearchStr('');
                                setHomeSearchVisible(false);
                            } else {
                                setHomeSearchVisible(true);
                            }
                        }}>
                        <Search size={20} />
                    </button>

                    <button
                        className="icon-btn"
                        title="Options & Edit Mode"
                        onClick={() => setHomeModalVisible(true)}
                        style={
                            editMode
                                ? {
                                      color: 'var(--accent-color)',
                                      background: 'rgba(var(--accent-rgb, 37, 99, 235), 0.14)',
                                      borderRadius: 8,
                                  }
                                : undefined
                        }>
                        <MoreVertical size={20} />
                    </button>
                </div>
            </header>

            {homeSearchVisible && (
                <SearchBar
                    placeholder={
                        currentTab === 'Songs'
                            ? 'Song (or key:G, -capo, drop:2, lyrics:...)'
                            : `Search ${currentTab.toLowerCase()}...`
                    }
                    value={homeSearchStr}
                    onChange={setHomeSearchStr}
                    onClear={() => setHomeSearchStr('')}
                    onClose={() => setHomeSearchVisible(false)}
                    showDorksHelp={currentTab === 'Songs'}
                />
            )}

            <nav
                className="tabs-bar"
                style={{
                    position: 'relative',
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr 1fr auto',
                    borderBottom: '1px solid var(--border-color)',
                    background: 'var(--bg-surface)',
                    flexShrink: 0,
                }}>
                {TAB_ORDER.map((tabName) => {
                    const isActive = currentTab === tabName;
                    const isPlaylistsTab = tabName === 'Playlists';
                    return (
                        <button
                            key={tabName}
                            type="button"
                            className={`tab-btn ${isActive ? 'active' : ''}`}
                            title={
                                isPlaylistsTab
                                    ? 'Tap to open/toggle view · Long-press for playlist actions'
                                    : isActive
                                      ? `Switch to ${isGridView ? 'list' : 'grid'} view`
                                      : tabName
                            }
                            onClick={() => handleTabClick(tabName)}
                            onPointerDown={
                                isPlaylistsTab ? handlePlaylistTabPointerDown : undefined
                            }
                            onPointerUp={isPlaylistsTab ? clearLongPressTimer : undefined}
                            onPointerLeave={isPlaylistsTab ? clearLongPressTimer : undefined}
                            onPointerCancel={isPlaylistsTab ? clearLongPressTimer : undefined}
                            onContextMenu={
                                isPlaylistsTab
                                    ? (e) => {
                                          e.preventDefault();
                                          clearLongPressTimer();
                                          setPlaylistMenuOpen(true);
                                      }
                                    : undefined
                            }
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                padding: '13px 8px',
                                border: 'none',
                                borderBottom: isActive
                                    ? '3px solid var(--accent-color)'
                                    : '3px solid transparent',
                                background: 'transparent',
                                color: isActive
                                    ? 'var(--text-primary)'
                                    : 'var(--text-secondary)',
                                fontWeight: 700,
                                fontSize: '0.88rem',
                                letterSpacing: '0.03em',
                                textTransform: 'uppercase',
                                cursor: 'pointer',
                                userSelect: 'none',
                            }}>
                            {tabName}
                        </button>
                    );
                })}
                <button
                    type="button"
                    aria-label={`Switch to ${isGridView ? 'list' : 'grid'} view`}
                    title={`Switch to ${isGridView ? 'list' : 'grid'} view`}
                    onClick={toggleListViewMode}
                    style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: '0 12px',
                        border: 'none',
                        borderBottom: '3px solid transparent',
                        background: 'transparent',
                        color: 'var(--text-secondary)',
                        cursor: 'pointer',
                    }}>
                    {isGridView ? (
                        <LayoutGrid size={16} aria-hidden="true" />
                    ) : (
                        <List size={16} aria-hidden="true" />
                    )}
                </button>

                {/* Long-press dropdown under Playlists tab */}
                {playlistMenuOpen && (
                    <>
                        <div
                            style={{
                                position: 'fixed',
                                inset: 0,
                                zIndex: 1000,
                            }}
                            onClick={() => setPlaylistMenuOpen(false)}
                        />
                        <div
                            style={{
                                position: 'absolute',
                                top: '100%',
                                left: 8,
                                marginTop: 4,
                                minWidth: 185,
                                borderRadius: 10,
                                border: '1px solid var(--border-color)',
                                background: 'var(--bg-surface)',
                                boxShadow: '0 8px 24px rgba(0,0,0,0.22)',
                                padding: 6,
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 4,
                                zIndex: 1001,
                            }}>
                            <button
                                type="button"
                                style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 8,
                                    padding: '9px 10px',
                                    borderRadius: 7,
                                    border: 'none',
                                    background: 'transparent',
                                    color: 'var(--text-primary)',
                                    fontWeight: 600,
                                    fontSize: '0.88rem',
                                    textAlign: 'left',
                                    cursor: 'pointer',
                                }}
                                onClick={() => {
                                    setPlaylistMenuOpen(false);
                                    setCurrentTab('Playlists');
                                    setEditMode(true);
                                    if (currentOrder !== 'Custom') {
                                        setTabOrders({ ...tabOrders, Playlists: 'Custom' });
                                    }
                                }}>
                                <Pencil size={15} />
                                Reorder
                            </button>
                            <button
                                type="button"
                                style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 8,
                                    padding: '9px 10px',
                                    borderRadius: 7,
                                    border: 'none',
                                    background: 'transparent',
                                    color: 'var(--accent-color)',
                                    fontWeight: 700,
                                    fontSize: '0.88rem',
                                    textAlign: 'left',
                                    cursor: 'pointer',
                                }}
                                onClick={openNewPlaylistModal}>
                                <Plus size={15} />
                                New Playlist...
                            </button>
                        </div>
                    </>
                )}
            </nav>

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
                        Edit Mode
                    </span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        {currentTab === 'Playlists' && (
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
                                onClick={openNewPlaylistModal}>
                                <Plus size={14} /> New Playlist...
                            </button>
                        )}
                        {currentTab === 'Songs' && (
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
                                onClick={openNewSongEditor}>
                                <Plus size={14} /> New Song...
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

            <main
                ref={scrollRef}
                className="content-scroll"
                style={{ touchAction: 'pan-y' }}
                onScroll={handleScroll}
                {...combinedTouchHandlers}>
                <div style={isGridView ? gridContainerStyle : undefined}>
                    {visibleItems.map((item, idx) => {
                        if (isGridView) {
                            return (
                                <div
                                    key={item.id}
                                    role="button"
                                    tabIndex={0}
                                    style={gridCardStyle}
                                    onClick={() => handleItemActivate(item, idx)}
                                    onKeyDown={(e) => handleCardKeyDown(e, item, idx)}>
                                    <div
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'space-between',
                                            gap: 6,
                                        }}>
                                        <div style={{ fontWeight: 700 }}>{item.name}</div>
                                        {editMode &&
                                            currentTab === 'Playlists' &&
                                            renderPlaylistEditControls(item, idx)}
                                    </div>
                                    {currentTab === 'Songs' && item.band_name && (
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
                            );
                        }

                        if (currentTab === 'Playlists') {
                            return (
                                <div
                                    key={item.id}
                                    className="list-item"
                                    style={{
                                        ...listRowStyle,
                                        fontWeight: 700,
                                        flexWrap: 'nowrap',
                                    }}
                                    onClick={() => handleItemActivate(item, idx)}>
                                    <span style={{ flex: 1 }}>{item.name}</span>
                                    {editMode && renderPlaylistEditControls(item, idx)}
                                </div>
                            );
                        }

                        if (currentTab === 'Bands') {
                            return (
                                <div
                                    key={item.id}
                                    className="list-item"
                                    style={{ ...listRowStyle, fontWeight: 700 }}
                                    onClick={() => handleItemActivate(item, idx)}>
                                    {item.name}
                                </div>
                            );
                        }

                        return (
                            <div
                                key={item.id}
                                className="list-item"
                                style={listRowStyle}
                                onClick={() => handleItemActivate(item, idx)}>
                                <strong>{item.name}</strong>
                                <span style={{ color: 'var(--text-secondary)' }}>
                                    [{item.band_name}]
                                </span>
                            </div>
                        );
                    })}
                </div>
            </main>

            {homeModalVisible && (
                <div
                    className="modal-backdrop"
                    onClick={() => setHomeModalVisible(false)}>
                    <div
                        className="modal-card"
                        onClick={(e) => e.stopPropagation()}>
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
                                    setHomeModalVisible(false);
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

                        {currentTab === 'Playlists' && (
                            <div style={{ marginBottom: 14 }}>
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
                                    onClick={openNewPlaylistModal}>
                                    <Plus size={16} /> New Playlist...
                                </button>
                            </div>
                        )}

                        {currentTab === 'Songs' && (
                            <div style={{ marginBottom: 14 }}>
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
                                    onClick={openNewSongEditor}>
                                    <Plus size={16} /> New Song...
                                </button>
                            </div>
                        )}

                        <div
                            style={{
                                fontWeight: 700,
                                marginBottom: 10,
                                fontSize: '0.9rem',
                                color: 'var(--text-secondary)',
                            }}>
                            Sort {currentTab}
                        </div>
                        <div
                            style={{
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 8,
                                marginBottom: 15,
                            }}>
                            {sortOptions.map((opt) => {
                                const active = currentOrder === opt.id;
                                return (
                                    <button
                                        key={opt.id}
                                        type="button"
                                        className="btn-primary"
                                        style={{
                                            background: active
                                                ? 'var(--accent-color)'
                                                : 'var(--bg-primary)',
                                            color: active
                                                ? '#ffffff'
                                                : 'var(--text-primary)',
                                            border: '1px solid var(--border-color)',
                                            textAlign: 'left',
                                            padding: '10px 14px',
                                        }}
                                        onClick={() => handleSelectSortOrder(opt.id)}>
                                        {opt.label}
                                    </button>
                                );
                            })}
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'center' }}>
                            <button
                                type="button"
                                className="btn-primary"
                                onClick={() => setHomeModalVisible(false)}>
                                Close
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {newPlaylistModalVisible && (
                <div
                    className="modal-backdrop"
                    onClick={() => setNewPlaylistModalVisible(false)}>
                    <div
                        className="modal-card"
                        onClick={(e) => e.stopPropagation()}>
                        <div
                            style={{
                                fontWeight: 700,
                                marginBottom: 12,
                                paddingBottom: 10,
                                borderBottom: '1px solid var(--border-color)',
                            }}>
                            New Playlist
                        </div>
                        <form onSubmit={handleCreatePlaylist}>
                            <input
                                type="text"
                                autoFocus
                                placeholder="Playlist name..."
                                value={newPlaylistName}
                                onChange={(e) => {
                                    setNewPlaylistName(e.target.value);
                                    if (newPlaylistError) setNewPlaylistError('');
                                }}
                                style={{
                                    width: '100%',
                                    padding: '10px 12px',
                                    borderRadius: 8,
                                    border: '1px solid var(--border-color)',
                                    background: 'var(--bg-primary)',
                                    color: 'var(--text-primary)',
                                    fontSize: '0.95rem',
                                    boxSizing: 'border-box',
                                    marginBottom: newPlaylistError ? 8 : 14,
                                }}
                            />
                            {newPlaylistError && (
                                <div
                                    style={{
                                        color: '#dc2626',
                                        fontSize: '0.82rem',
                                        fontWeight: 600,
                                        marginBottom: 12,
                                    }}>
                                    {newPlaylistError}
                                </div>
                            )}
                            <div
                                style={{
                                    display: 'flex',
                                    justifyContent: 'flex-end',
                                    gap: 8,
                                }}>
                                <button
                                    type="button"
                                    className="btn-primary"
                                    style={{
                                        background: 'var(--bg-primary)',
                                        color: 'var(--text-primary)',
                                        border: '1px solid var(--border-color)',
                                    }}
                                    onClick={() => setNewPlaylistModalVisible(false)}>
                                    Cancel
                                </button>
                                <button type="submit" className="btn-primary">
                                    Create
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </>
    );
}
