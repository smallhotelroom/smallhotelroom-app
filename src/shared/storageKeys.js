/**
 * @file src/shared/storageKeys.js
 * @version 1.0.0
 * Canonical registry of persistent localStorage keys shared across AppContext,
 * screens, and the database layer. Kept dependency-free to preserve code splitting.
 */

export const __version__ = '1.0.0';

// UI & Theme preferences
export const COLOR_THEME_STORAGE_KEY = 'shr_color_theme';
export const DARK_MODE_STORAGE_KEY = 'shr_dark_mode';
export const TOP_SPACE_NATIVE_STORAGE_KEY = 'shr_top_space_native';
export const TOP_SPACE_WEB_STORAGE_KEY = 'shr_top_space_web';
export const LIST_VIEW_MODE_STORAGE_KEY = 'shr_list_view_mode';
export const LIST_SCALE_STORAGE_KEY = 'shr_list_scale';
export const GRID_SCALE_STORAGE_KEY = 'shr_grid_scale';
export const DEFAULT_FONT_SIZE_STORAGE_KEY = 'shr_default_font_size';

// Musical & Song Sheet preferences
export const COMPENSATE_CAPO_STORAGE_KEY = 'shr_compensate_capo';
export const FAKE_UKE_STORAGE_KEY = 'shr_fake_uke';
export const FREEZE_CHORDS_STORAGE_KEY = 'shr_freeze_chords';
export const HIDE_CRAWLER_TABS_STORAGE_KEY = 'shr_hide_crawler_tabs';
export const CHORD_DIAGRAMS_STORAGE_KEY = 'shr_chord_diagrams';
export const CHORD_INSTRUMENT_STORAGE_KEY = 'shr_chord_instrument';

// Playlist preferences & legacy migration keys
export const LEGACY_USER_PLAYLISTS_KEY = 'shr_user_playlists_v1';
export const PLAYLIST_ORDER_STORAGE_KEY = 'shr_playlist_order_v1';
