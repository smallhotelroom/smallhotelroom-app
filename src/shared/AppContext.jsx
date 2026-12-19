/**
 * @file src/shared/AppContext.jsx
 * @version 3.9.0
 */
import React, { createContext, useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { getSavedDbLabel, loadExternalDatabaseBytes } from './database';
import { parseShrConfigYaml } from './shrConfig';
import rawConfigYaml from '../../shr-config.yaml?raw';
import { COLOR_THEMES } from './songSchema.js';
import {
    CHORD_DIAGRAMS_STORAGE_KEY,
    CHORD_INSTRUMENT_STORAGE_KEY,
    COLOR_THEME_STORAGE_KEY,
    COMPENSATE_CAPO_STORAGE_KEY,
    DARK_MODE_STORAGE_KEY,
    DEFAULT_FONT_SIZE_STORAGE_KEY,
    FAKE_UKE_STORAGE_KEY,
    FREEZE_CHORDS_STORAGE_KEY,
    GRID_SCALE_STORAGE_KEY,
    HIDE_CRAWLER_TABS_STORAGE_KEY,
    LIST_SCALE_STORAGE_KEY,
    LIST_VIEW_MODE_STORAGE_KEY,
    TOP_SPACE_NATIVE_STORAGE_KEY,
    TOP_SPACE_WEB_STORAGE_KEY,
} from './storageKeys';

export const __version__ = '3.9.0';

export { COLOR_THEME_STORAGE_KEY };

export const SHR_CONFIG = parseShrConfigYaml(rawConfigYaml);
export const APP_DEFAULTS = SHR_CONFIG.app;

export const AppContext = createContext(null);

const TOP_SPACE_STORAGE_KEY = Capacitor.isNativePlatform()
    ? TOP_SPACE_NATIVE_STORAGE_KEY
    : TOP_SPACE_WEB_STORAGE_KEY;

export const LIST_SCALE_MIN = 0.8;
export const LIST_SCALE_MAX = 1.7;
export const GRID_SCALE_MIN = 0.75;
export const GRID_SCALE_MAX = 1.7;

function clampScale(val, min, max) {
    const num = Number(val);
    if (Number.isNaN(num)) return 1;
    return Math.round(Math.max(min, Math.min(max, num)) * 100) / 100;
}

export function AppProvider({ children }) {
    // 0) Color Theme ('basic' = Basic default, 'shr' = Small Hotel Room)
    const [colorTheme, setColorThemeState] = useState(() => {
        if (typeof localStorage !== 'undefined') {
            const saved = localStorage.getItem(COLOR_THEME_STORAGE_KEY);
            if (saved === 'shr' || saved === 'basic') {
                return saved;
            }
        }
        return APP_DEFAULTS?.default_color_theme === 'shr' ? 'shr' : 'basic';
    });

    const setColorTheme = (nextTheme) => {
        const valid = nextTheme === 'shr' ? 'shr' : 'basic';
        setColorThemeState(valid);
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(COLOR_THEME_STORAGE_KEY, valid);
        }
    };

    // Global List / Grid View Mode ('grid' | 'list', default: 'grid')
    const [listViewMode, setListViewModeState] = useState(() => {
        if (typeof localStorage !== 'undefined') {
            const saved = localStorage.getItem(LIST_VIEW_MODE_STORAGE_KEY);
            if (saved === 'grid' || saved === 'list') {
                return saved;
            }
        }
        return 'grid';
    });

    // Persistent Pinch-Zoom Scales (per List / Grid mode)
    const [listScale, setListScaleState] = useState(() => {
        if (typeof localStorage !== 'undefined') {
            const saved = localStorage.getItem(LIST_SCALE_STORAGE_KEY);
            if (saved !== null) {
                return clampScale(saved, LIST_SCALE_MIN, LIST_SCALE_MAX);
            }
        }
        return 1;
    });

    const setListScale = (nextVal) => {
        const clamped = clampScale(nextVal, LIST_SCALE_MIN, LIST_SCALE_MAX);
        setListScaleState(clamped);
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(LIST_SCALE_STORAGE_KEY, String(clamped));
        }
    };

    const [gridScale, setGridScaleState] = useState(() => {
        if (typeof localStorage !== 'undefined') {
            const saved = localStorage.getItem(GRID_SCALE_STORAGE_KEY);
            if (saved !== null) {
                return clampScale(saved, GRID_SCALE_MIN, GRID_SCALE_MAX);
            }
        }
        return 1;
    });

    const setGridScale = (nextVal) => {
        const clamped = clampScale(nextVal, GRID_SCALE_MIN, GRID_SCALE_MAX);
        setGridScaleState(clamped);
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(GRID_SCALE_STORAGE_KEY, String(clamped));
        }
    };

    const setListViewMode = (nextMode) => {
        const valid = nextMode === 'grid' ? 'grid' : 'list';
        setListViewModeState(valid);
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(LIST_VIEW_MODE_STORAGE_KEY, valid);
        }
    };

    const toggleListViewMode = () => {
        setListViewModeState((prev) => {
            const next = prev === 'grid' ? 'list' : 'grid';
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem(LIST_VIEW_MODE_STORAGE_KEY, next);
            }
            return next;
        });
        setListScale(1);
        setGridScale(1);
    };

    // 1) Compensate Capo / Drop (Default: false)
    const [compensateCapo, setCompensateCapoState] = useState(() => {
        const saved = localStorage.getItem(COMPENSATE_CAPO_STORAGE_KEY);
        return saved !== null
            ? saved === 'true'
            : Boolean(APP_DEFAULTS.default_compensate_capo);
    });

    // 2) Guitar Shapes on Ukulele / "Fake Uke" (-5 semitones, Default: false; forces compensateCapo ON when enabled)
    const [fakeUkeEnabled, setFakeUkeState] = useState(() => {
        const saved = localStorage.getItem(FAKE_UKE_STORAGE_KEY);
        return saved !== null
            ? saved === 'true'
            : Boolean(APP_DEFAULTS.default_fake_uke);
    });

    // 3) Vocal / Concert Pitch Transposition (Default: 0; the only option that shifts Strum sound & initNote)
    const [transposition, setTransposition] = useState(
        APP_DEFAULTS.default_transposition
    );

    const setFakeUkeEnabled = (nextVal) => {
        const boolVal = Boolean(nextVal);
        setFakeUkeState(boolVal);
        if (boolVal) {
            setCompensateCapoState(true);
        }
    };

    const setCompensateCapo = (nextVal) => {
        if (fakeUkeEnabled) {
            // While Fake Uke (-5) is active, Compensate Capo/Drop stays forced ON
            setCompensateCapoState(true);
            return;
        }
        setCompensateCapoState(Boolean(nextVal));
    };

    const [darkMode, setDarkMode] = useState(() => {
        const saved = localStorage.getItem(DARK_MODE_STORAGE_KEY);
        return saved !== null ? saved === 'true' : Boolean(APP_DEFAULTS.default_dark_mode);
    });

    const [topSpaceEnabled, setTopSpaceEnabled] = useState(() => {
        const saved = localStorage.getItem(TOP_SPACE_STORAGE_KEY);
        if (saved !== null) {
            return saved === 'true';
        }
        return Capacitor.isNativePlatform()
            ? Boolean(APP_DEFAULTS.default_system_bars_native)
            : Boolean(APP_DEFAULTS.default_system_bars_web);
    });

    const [freezeChordsEnabled, setFreezeChordsEnabled] = useState(() => {
        const saved = localStorage.getItem(FREEZE_CHORDS_STORAGE_KEY);
        return saved !== null
            ? saved === 'true'
            : Boolean(APP_DEFAULTS.default_freeze_chords);
    });

    const [hideCrawlerTabsEnabled, setHideCrawlerTabsEnabled] = useState(() => {
        const saved = localStorage.getItem(HIDE_CRAWLER_TABS_STORAGE_KEY);
        return saved !== null
            ? saved === 'true'
            : Boolean(APP_DEFAULTS.default_hide_crawler_tabs);
    });

    const [chordDiagramsEnabled, setChordDiagramsEnabled] = useState(() => {
        const saved = localStorage.getItem(CHORD_DIAGRAMS_STORAGE_KEY);
        return saved !== null
            ? saved === 'true'
            : Boolean(APP_DEFAULTS.default_chord_diagrams);
    });

    const [chordInstrument, setChordInstrument] = useState(() => {
        const saved = localStorage.getItem(CHORD_INSTRUMENT_STORAGE_KEY);
        return saved === 'ukulele' || saved === 'guitar'
            ? saved
            : APP_DEFAULTS.default_chord_instrument || 'guitar';
    });

    const [defaultFontSize, setDefaultFontSize] = useState(() => {
        const saved = parseInt(localStorage.getItem(DEFAULT_FONT_SIZE_STORAGE_KEY), 10);
        return !Number.isNaN(saved) &&
            saved >= APP_DEFAULTS.min_font_size &&
            saved <= APP_DEFAULTS.max_font_size
            ? saved
            : APP_DEFAULTS.default_font_size;
    });

    const [currentTab, setCurrentTab] = useState(APP_DEFAULTS.default_tab);
    const [tabOrders, setTabOrders] = useState({
        Playlists: APP_DEFAULTS.default_playlist_order,
        Bands: APP_DEFAULTS.default_band_order,
        Songs: APP_DEFAULTS.default_song_order,
    });
    const [homeSearchVisible, setHomeSearchVisible] = useState(false);
    const [homeSearchStr, setHomeSearchStr] = useState('');
    const [homeModalVisible, setHomeModalVisible] = useState(false);
    const [editMode, setEditMode] = useState(false);
    const [activeDbLabel, setActiveDbLabel] = useState(APP_DEFAULTS.default_db_label);
    const [dbRevision, setDbRevision] = useState(0);
    const [dbImportStatus, setDbImportStatus] = useState(null);
    const importBannerTimerRef = useRef(null);
    const bumpDbRevision = () => setDbRevision((r) => r + 1);

    useEffect(() => {
        getSavedDbLabel().then((label) => {
            setActiveDbLabel(label);
        });
    }, []);

    useEffect(() => {
        const scheduleBannerDismiss = (ms) => {
            if (importBannerTimerRef.current) {
                clearTimeout(importBannerTimerRef.current);
            }
            importBannerTimerRef.current = setTimeout(() => {
                setDbImportStatus(null);
                importBannerTimerRef.current = null;
            }, ms);
        };

        const importIncomingDbPayload = async (payload) => {
            if (!payload) {
                return;
            }
            const displayName = String(payload.name || 'shared-pack.db').replace(
                /\.gz$/i,
                ''
            );
            if (importBannerTimerRef.current) {
                clearTimeout(importBannerTimerRef.current);
                importBannerTimerRef.current = null;
            }
            setDbImportStatus({
                type: 'loading',
                text: `Importing ${displayName}...`,
            });
            // Yield a frame so the progress banner paints before WASM merge work starts
            await new Promise((resolve) => setTimeout(resolve, 40));

            let readFromNativeCache = false;
            try {
                let bytes = null;
                if (payload.path) {
                    const fileUrl = Capacitor.convertFileSrc(payload.path);
                    const response = await fetch(fileUrl);
                    if (!response.ok) {
                        throw new Error(`Failed to fetch streamed DB: ${response.statusText}`);
                    }
                    const buffer = await response.arrayBuffer();
                    bytes = new Uint8Array(buffer);
                    readFromNativeCache = true;
                } else if (payload.base64) {
                    const binaryString = window.atob(payload.base64);
                    const len = binaryString.length;
                    bytes = new Uint8Array(len);
                    for (let i = 0; i < len; i++) {
                        bytes[i] = binaryString.charCodeAt(i);
                    }
                }

                if (
                    readFromNativeCache &&
                    typeof window !== 'undefined' &&
                    window.ShrNative &&
                    typeof window.ShrNative.clearImportCache === 'function'
                ) {
                    window.ShrNative.clearImportCache();
                }

                if (bytes) {
                    await loadExternalDatabaseBytes(bytes, displayName);
                    const nextLabel = await getSavedDbLabel();
                    setActiveDbLabel(nextLabel);
                    setDbRevision((r) => r + 1);
                    setDbImportStatus({
                        type: 'success',
                        text: `Imported ${displayName}`,
                    });
                    scheduleBannerDismiss(2800);
                } else {
                    setDbImportStatus(null);
                }
            } catch (err) {
                console.error('Failed to import shared database:', err);
                setDbImportStatus({
                    type: 'error',
                    text: `Failed to import ${displayName}`,
                });
                scheduleBannerDismiss(4000);
            }
        };

        if (window.__shrPendingDb) {
            const pending = window.__shrPendingDb;
            window.__shrPendingDb = null;
            importIncomingDbPayload(pending);
        }

        const handleOpenDbEvent = (e) => {
            window.__shrPendingDb = null;
            importIncomingDbPayload(e.detail);
        };

        window.addEventListener('shr-open-db', handleOpenDbEvent);
        return () => {
            window.removeEventListener('shr-open-db', handleOpenDbEvent);
            if (importBannerTimerRef.current) {
                clearTimeout(importBannerTimerRef.current);
            }
        };
    }, []);

    useEffect(() => {
        localStorage.setItem(COMPENSATE_CAPO_STORAGE_KEY, String(compensateCapo));
    }, [compensateCapo]);

    useEffect(() => {
        localStorage.setItem(FAKE_UKE_STORAGE_KEY, String(fakeUkeEnabled));
    }, [fakeUkeEnabled]);

    useEffect(() => {
        localStorage.setItem(DARK_MODE_STORAGE_KEY, String(darkMode));
        document.documentElement.setAttribute('data-theme', darkMode ? 'dark' : 'light');
        if (
            typeof window !== 'undefined' &&
            window.ShrNative &&
            typeof window.ShrNative.setSystemBarsAppearance === 'function'
        ) {
            window.ShrNative.setSystemBarsAppearance(darkMode);
        }
    }, [darkMode]);

    // Apply Color Theme CSS custom properties (--accent-color, --accent-hover, --accent-rgb) globally
    useEffect(() => {
        const themeObj =
            COLOR_THEMES.find((t) => t.id === colorTheme) || COLOR_THEMES[0];
        const root = document.documentElement;
        root.setAttribute('data-color-theme', themeObj.id);
        root.style.setProperty('--accent-color', themeObj.accentColor);
        root.style.setProperty('--accent-hover', themeObj.accentHover);
        root.style.setProperty('--accent-rgb', themeObj.accentRgb);
    }, [colorTheme]);

    useEffect(() => {
        localStorage.setItem(TOP_SPACE_STORAGE_KEY, String(topSpaceEnabled));
        document.documentElement.setAttribute(
            'data-top-space',
            topSpaceEnabled ? 'true' : 'false'
        );
        document.documentElement.setAttribute(
            'data-bottom-space',
            topSpaceEnabled ? 'true' : 'false'
        );
    }, [topSpaceEnabled]);

    useEffect(() => {
        localStorage.setItem(FREEZE_CHORDS_STORAGE_KEY, String(freezeChordsEnabled));
    }, [freezeChordsEnabled]);

    useEffect(() => {
        localStorage.setItem(
            HIDE_CRAWLER_TABS_STORAGE_KEY,
            String(hideCrawlerTabsEnabled)
        );
    }, [hideCrawlerTabsEnabled]);

    useEffect(() => {
        localStorage.setItem(
            CHORD_DIAGRAMS_STORAGE_KEY,
            String(chordDiagramsEnabled)
        );
    }, [chordDiagramsEnabled]);

    useEffect(() => {
        localStorage.setItem(CHORD_INSTRUMENT_STORAGE_KEY, chordInstrument);
    }, [chordInstrument]);

    useEffect(() => {
        localStorage.setItem(DEFAULT_FONT_SIZE_STORAGE_KEY, String(defaultFontSize));
    }, [defaultFontSize]);

    return (
        <AppContext.Provider
            value={{
                colorTheme,
                setColorTheme,
                listViewMode,
                setListViewMode,
                toggleListViewMode,
                listScale,
                setListScale,
                gridScale,
                setGridScale,
                compensateCapo,
                setCompensateCapo,
                fakeUkeEnabled,
                setFakeUkeEnabled,
                transposition,
                setTransposition,
                darkMode,
                setDarkMode,
                topSpaceEnabled,
                setTopSpaceEnabled,
                bottomSpaceEnabled: topSpaceEnabled,
                setBottomSpaceEnabled: setTopSpaceEnabled,
                freezeChordsEnabled,
                setFreezeChordsEnabled,
                hideCrawlerTabsEnabled,
                setHideCrawlerTabsEnabled,
                chordDiagramsEnabled,
                setChordDiagramsEnabled,
                chordInstrument,
                setChordInstrument,
                defaultFontSize,
                setDefaultFontSize,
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
                activeDbLabel,
                setActiveDbLabel,
                dbRevision,
                setDbRevision,
                bumpDbRevision,
                isImportingDb: dbImportStatus?.type === 'loading',
            }}>
            {children}
            {dbImportStatus && (
                <div
                    role="status"
                    aria-live="polite"
                    style={{
                        position: 'fixed',
                        left: '50%',
                        bottom: topSpaceEnabled ? 64 : 20,
                        transform: 'translateX(-50%)',
                        zIndex: 9999,
                        pointerEvents: 'none',
                        padding: '10px 16px',
                        borderRadius: 999,
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--text-primary)',
                        border:
                            dbImportStatus.type === 'error'
                                ? '1px solid #ef4444'
                                : '1px solid var(--accent-color)',
                        boxShadow: '0 6px 20px rgba(0, 0, 0, 0.28)',
                        fontSize: '0.88rem',
                        fontWeight: 600,
                        maxWidth: '90vw',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                    }}>
                    {dbImportStatus.text}
                </div>
            )}
        </AppContext.Provider>
    );
}
