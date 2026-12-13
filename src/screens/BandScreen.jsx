/**
 * @file src/screens/BandScreen.jsx
 * @version 2.11.1
 */
import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
    ArrowLeft,
    ArrowRight,
    LayoutGrid,
    List,
    MoreVertical,
    Search,
} from 'lucide-react';
import SongItem from '../components/SongItem';
import SearchBar from '../components/SearchBar';
import executeQuery from '../shared/database';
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

export const __version__ = '2.11.1';

const bandScrollCache = new Map();

export default function BandScreen({ routeParams, onNavigate, onReplace, onBack }) {
    const {
        selectedBandId,
        siblingBands = [],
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
    } = useContext(AppContext);

    const [bandModalVisible, setBandModalVisible] = useState(false);
    const [bandName, setBandName] = useState('');
    const [bandSongs, setBandSongs] = useState([]);
    const [bandFeaturing, setBandFeaturing] = useState([]);

    const [bandSearchVisible, setBandSearchVisible] = useState(false);
    const [bandOrderStr, setBandOrderStr] = useState('');
    const [bandSearchStr, setBandSearchStr] = useState('');

    const isGridView = listViewMode === 'grid';
    const scrollRef = useRef(null);
    const scrollKey = `band|${selectedBandId}|${listViewMode}|${bandOrderStr}|${bandSearchStr}|${hideCrawlerTabsEnabled}`;

    const resolvedIndex = useMemo(() => {
        if (currentIndex >= 0 && currentIndex < siblingBands.length) {
            return currentIndex;
        }
        return siblingBands.findIndex((b) => b.id === selectedBandId);
    }, [currentIndex, siblingBands, selectedBandId]);

    const goToSiblingBand = (nextIdx) => {
        if (!onReplace || nextIdx < 0 || nextIdx >= siblingBands.length) return;
        const target = siblingBands[nextIdx];
        onReplace({
            screen: 'Band',
            params: {
                selectedBandId: target.id,
                selectedBandName: target.name,
                siblingBands,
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
        enabled: !bandModalVisible && siblingBands.length > 1 && resolvedIndex >= 0,
        onSwipeLeft: () => goToSiblingBand(resolvedIndex + 1),
        onSwipeRight: () => goToSiblingBand(resolvedIndex - 1),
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

    useEffect(() => {
        executeQuery('SELECT name FROM bands WHERE id = ?;', [selectedBandId])
            .then((data) => {
                if (data.rows.length > 0) {
                    setBandName(data.rows.item(0).name); // index 0 means we count on unique id
                }
            })
            .catch((err) => console.error(err));

        const { sqlCondition, params: searchParams } = buildMultiTokenSearchClause(
            bandSearchStr,
            'songs.search_norm',
            false
        );
        const hasChordsClause = hideCrawlerTabsEnabled ? ' AND songs.has_chords = 1' : '';
        const searchClause = sqlCondition ? ` AND (${sqlCondition})` : '';
        const queryParams = [selectedBandId, ...searchParams];

        const queryStr = 'SELECT id, name FROM songs WHERE band_id = ?';
        executeQuery(queryStr + hasChordsClause + searchClause + bandOrderStr + ';', queryParams)
            .then((data) => {
                setBandSongs(data.rows._array);
            })
            .catch((err) => console.error(err));

        const queryFtStr =
            'SELECT songs.id, songs.name, bands.name AS ft_band_name FROM songs_ft_bands INNER JOIN songs ON songs_ft_bands.song_id = songs.id INNER JOIN bands ON songs.band_id = bands.id WHERE songs_ft_bands.ft_band_id = ?';
        executeQuery(queryFtStr + hasChordsClause + searchClause + bandOrderStr + ';', queryParams)
            .then((data) => {
                setBandFeaturing(data.rows._array);
            })
            .catch((err) => console.error(err));
    }, [selectedBandId, bandOrderStr, bandSearchStr, hideCrawlerTabsEnabled]);

    useEffect(() => {
        if (!scrollRef.current || (bandSongs.length === 0 && bandFeaturing.length === 0)) {
            return;
        }
        const targetTop = bandScrollCache.get(scrollKey) || 0;
        const rafId = requestAnimationFrame(() => {
            if (scrollRef.current) {
                scrollRef.current.scrollTop = targetTop;
            }
        });
        return () => cancelAnimationFrame(rafId);
    }, [bandSongs, bandFeaturing, scrollKey]);

    const handleScroll = (e) => {
        if (bandSongs.length > 0 || bandFeaturing.length > 0) {
            bandScrollCache.set(scrollKey, e.currentTarget.scrollTop);
        }
    };

    const siblingSongs = useMemo(
        () => [
            ...bandSongs.map((s) => ({ id: s.id, originStr: bandName })),
            ...bandFeaturing.map((s) => ({ id: s.id, originStr: bandName })),
        ],
        [bandSongs, bandFeaturing, bandName]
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

    const openSong = (songId) => {
        const idx = siblingSongs.findIndex((s) => s.id === songId);
        onNavigate({
            screen: 'Song',
            params: {
                selectedSongId: songId,
                originStr: bandName,
                siblingSongs,
                currentIndex: idx,
            },
        });
    };

    return (
        <>
            <header className="app-header">
                <div className="header-left">
                    <button className="icon-btn" onClick={onBack}>
                        <ArrowLeft size={22} />
                    </button>
                    <h1 className="header-title">{bandName}</h1>
                </div>
                <div className="header-actions">
                    <button
                        className="icon-btn"
                        title="Search"
                        onClick={() => setBandSearchVisible(!bandSearchVisible)}>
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
                        title="Sort Options"
                        onClick={() => setBandModalVisible(true)}>
                        <MoreVertical size={22} />
                    </button>
                </div>
            </header>

            {bandSearchVisible && (
                <SearchBar
                    placeholder="Song (or key:G, -capo, drop:2, lyrics:...)"
                    value={bandSearchStr}
                    onChange={setBandSearchStr}
                    onClear={() => setBandSearchStr('')}
                    onClose={() => setBandSearchVisible(false)}
                    showDorksHelp={true}
                />
            )}

            <main
                ref={scrollRef}
                className="content-scroll"
                style={{ touchAction: 'pan-y' }}
                onScroll={handleScroll}
                {...combinedTouchHandlers}>
                {isGridView ? (
                    <>
                        <div style={gridContainerStyle}>
                            {bandSongs.map((item) => (
                                <div
                                    key={`song-${item.id}`}
                                    role="button"
                                    tabIndex={0}
                                    style={gridCardStyle}
                                    onClick={() => openSong(item.id)}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter' || e.key === ' ') {
                                            e.preventDefault();
                                            openSong(item.id);
                                        }
                                    }}>
                                    <div style={{ fontWeight: 700 }}>{item.name}</div>
                                </div>
                            ))}
                        </div>

                        {bandFeaturing.length > 0 && (
                            <>
                                <div className="section-header">Also featured in:</div>
                                <div style={gridContainerStyle}>
                                    {bandFeaturing.map((item) => (
                                        <div
                                            key={`ft-${item.id}`}
                                            role="button"
                                            tabIndex={0}
                                            style={gridCardStyle}
                                            onClick={() => openSong(item.id)}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter' || e.key === ' ') {
                                                    e.preventDefault();
                                                    openSong(item.id);
                                                }
                                            }}>
                                            <div style={{ fontWeight: 700 }}>{item.name}</div>
                                            {item.ft_band_name && (
                                                <div
                                                    style={{
                                                        fontSize: `${0.88 * gridScale}rem`,
                                                        color: 'var(--text-secondary)',
                                                        marginTop: 4,
                                                    }}>
                                                    {item.ft_band_name}
                                                </div>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            </>
                        )}
                    </>
                ) : (
                    <>
                        {bandSongs.map((item) => (
                            <SongItem
                                key={`song-${item.id}`}
                                id={item.id}
                                name={item.name}
                                band_name=""
                                ft_band_name=""
                                onNavigate={navigateWithSongSiblings}
                                originStr={bandName}
                                scale={listScale}
                            />
                        ))}

                        {bandFeaturing.length > 0 && (
                            <>
                                <div className="section-header">Also featured in:</div>
                                {bandFeaturing.map((item) => (
                                    <SongItem
                                        key={`ft-${item.id}`}
                                        id={item.id}
                                        name={item.name}
                                        band_name={bandName}
                                        ft_band_name={item.ft_band_name}
                                        onNavigate={navigateWithSongSiblings}
                                        originStr={bandName}
                                        scale={listScale}
                                    />
                                ))}
                            </>
                        )}
                    </>
                )}
            </main>

            {bandModalVisible && (
                <div className="modal-backdrop" onClick={() => setBandModalVisible(false)}>
                    <div className="modal-card" onClick={(e) => e.stopPropagation()}>
                        <p style={{ marginTop: 0 }}>Order:</p>
                        <button
                            className="modal-sort-option"
                            onClick={() => {
                                setBandOrderStr(' ORDER BY songs.name');
                                setBandModalVisible(false);
                            }}>
                            Ascending: A <ArrowRight size={14} /> Z
                        </button>
                        <button
                            className="modal-sort-option"
                            onClick={() => {
                                setBandOrderStr(' ORDER BY songs.name DESC');
                                setBandModalVisible(false);
                            }}>
                            Descending: Z <ArrowRight size={14} /> A
                        </button>
                        <div style={{ display: 'flex', justifyContent: 'center', marginTop: 22 }}>
                            <button
                                className="btn-primary"
                                onClick={() => setBandModalVisible(false)}>
                                Close
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}
