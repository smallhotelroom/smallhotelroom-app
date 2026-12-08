/**
 * @file src/shared/database.js
 * @version 4.0.0
 */
import * as sqlJsModule from 'sql.js';
import sqlWasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import {
    DB_SCHEMA_VERSION,
    INDEX_SQL,
    SCHEMA_SQL,
    UPDATE_BANDS_HAS_CHORDS_SQL,
    inspectDatabase,
    mergeDatabasesInPriorityOrder,
    normalizeSearchText,
    populateDatabaseMeta,
} from './dbMerger';

export const __version__ = '4.0.0';

const initSqlJs = sqlJsModule.default || sqlJsModule;

const IDB_NAME = 'shr_storage';
const IDB_STORE = 'db_packs';
const IDB_KEY_STACK = 'db_layer_stack_v1';
const IDB_KEY_MERGED_CACHE = 'db_merged_cache_v1';
const IDB_KEY_ACTIVE_LABEL = 'db_active_label_v1';

export const PERSONAL_LAYER_ID = 'user-my-songbook';
export const PERSONAL_LAYER_NAME = 'My Songbook';

const LEGACY_USER_PLAYLISTS_KEY = 'shr_user_playlists_v1';
const PLAYLIST_ORDER_STORAGE_KEY = 'shr_playlist_order_v1';

let sqlPromise = null;
let dbInstance = null;
let initPromise = null;
let cachedDefaultBytes = null;

// Synchronous caches kept in sync with the active layer stack
let cachedBuiltinPlaylistNorms = new Set();
let cachedEditablePlaylists = [];

function openIdb() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
            req.result.createObjectStore(IDB_STORE);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

async function idbGet(key) {
    try {
        const db = await openIdb();
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(IDB_STORE, 'readonly');
            const req = tx.objectStore(IDB_STORE).get(key);
            req.onsuccess = () => resolve(req.result ?? null);
            req.onerror = () => reject(req.error);
        });
    } catch (err) {
        console.error('IndexedDB read error:', err);
        return null;
    }
}

async function idbSet(key, value) {
    try {
        const db = await openIdb();
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(IDB_STORE, 'readwrite');
            tx.objectStore(IDB_STORE).put(value, key);
            tx.oncomplete = () => resolve();
            req.onerror = () => reject(req.error);
        });
    } catch (err) {
        console.error('IndexedDB write error:', err);
    }
}

async function idbDelete(key) {
    try {
        const db = await openIdb();
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(IDB_STORE, 'readwrite');
            tx.objectStore(IDB_STORE).delete(key);
            tx.oncomplete = () => resolve();
            req.onerror = () => reject(req.error);
        });
    } catch (err) {
        console.error('IndexedDB delete error:', err);
    }
}

async function idbClear() {
    try {
        const db = await openIdb();
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(IDB_STORE, 'readwrite');
            tx.objectStore(IDB_STORE).clear();
            tx.oncomplete = () => resolve();
            req.onerror = () => reject(req.error);
        });
    } catch (err) {
        console.error('IndexedDB clear error:', err);
    }
}

function queryOneRow(db, sql, params = []) {
    const stmt = db.prepare(sql);
    stmt.bind(params);
    const row = stmt.step() ? stmt.getAsObject() : null;
    stmt.free();
    return row;
}

function queryAllRows(db, sql, params = []) {
    const stmt = db.prepare(sql);
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) {
        rows.push(stmt.getAsObject());
    }
    stmt.free();
    return rows;
}

function getDbPlaylistNames(db) {
    if (!db) return [];
    try {
        return queryAllRows(db, 'SELECT name FROM playlists ORDER BY id ASC;')
            .map((r) => String(r.name || '').trim())
            .filter(Boolean);
    } catch {
        return [];
    }
}

// --- Custom Manual Playlist Order (UI preference in localStorage) ---

export function getCustomPlaylistOrder() {
    if (typeof localStorage === 'undefined') return [];
    try {
        const raw = localStorage.getItem(PLAYLIST_ORDER_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

export function saveCustomPlaylistOrder(orderedNames) {
    if (typeof localStorage === 'undefined') return;
    const cleaned = (orderedNames || []).map((n) => String(n || '').trim()).filter(Boolean);
    localStorage.setItem(PLAYLIST_ORDER_STORAGE_KEY, JSON.stringify(cleaned));
}

// --- Editable Playlists Cache (Derived from all enabled RW layers in IndexedDB) ---

function syncEditablePlaylistsCacheFromStack(stack) {
    const builtinNorms = new Set();
    const editableList = [];
    const seenEditableNorms = new Set();

    for (const layer of stack || []) {
        if (!layer.enabled) continue;
        if (layer.builtin) {
            for (const name of layer.playlistNames || []) {
                const norm = normalizeSearchText(name);
                if (norm) builtinNorms.add(norm);
            }
        }
    }

    for (const layer of stack || []) {
        if (!layer.enabled || layer.builtin) continue;
        for (const name of layer.playlistNames || []) {
            const norm = normalizeSearchText(name);
            if (!norm || builtinNorms.has(norm) || seenEditableNorms.has(norm)) continue;
            seenEditableNorms.add(norm);
            editableList.push({
                id: `${layer.id}:${norm}`,
                name,
                layerId: layer.id,
                layerName: layer.name,
            });
        }
    }

    cachedBuiltinPlaylistNorms = builtinNorms;
    cachedEditablePlaylists = editableList;
}

async function ensureStackPlaylistNames(SQL, stack) {
    let changed = false;
    for (let i = 0; i < stack.length; i++) {
        const layer = stack[i];
        if (Array.isArray(layer.playlistNames)) continue;
        const bytes = layer.builtin ? await fetchDefaultDbBytes() : layer.bytes;
        if (!bytes) {
            stack[i] = { ...layer, playlistNames: [] };
            changed = true;
            continue;
        }
        const tmpDb = new SQL.Database(bytes);
        try {
            stack[i] = { ...layer, playlistNames: getDbPlaylistNames(tmpDb) };
            changed = true;
        } finally {
            tmpDb.close();
        }
    }
    if (changed) {
        await idbSet(IDB_KEY_STACK, stack);
    }
    syncEditablePlaylistsCacheFromStack(stack);
    return stack;
}

export function getEditablePlaylists() {
    return cachedEditablePlaylists;
}

export function isEditablePlaylistName(name) {
    const target = normalizeSearchText(name);
    if (!target) return false;
    if (cachedBuiltinPlaylistNorms.has(target)) return false;
    return cachedEditablePlaylists.some((p) => normalizeSearchText(p.name) === target);
}

// Backwards-compatible aliases used by existing screens/modals
export const getUserPlaylists = getEditablePlaylists;
export const isUserPlaylistName = isEditablePlaylistName;

// --- RW Layer Helpers (Self-contained song copying + personal "My Songbook" layer) ---

function findSongIdInLayerDb(layerDb, songDescriptor) {
    if (!layerDb || !songDescriptor) return null;
    if (songDescriptor.content_hash) {
        const byHash = queryOneRow(
            layerDb,
            'SELECT id FROM songs WHERE content_hash = ? LIMIT 1;',
            [songDescriptor.content_hash]
        );
        if (byHash?.id) return byHash.id;
    }
    if (songDescriptor.name && songDescriptor.band_name) {
        const byName = queryOneRow(
            layerDb,
            `SELECT songs.id FROM songs
             INNER JOIN bands ON songs.band_id = bands.id
             WHERE LOWER(TRIM(songs.name)) = LOWER(?) AND LOWER(TRIM(bands.name)) = LOWER(?)
             LIMIT 1;`,
            [String(songDescriptor.name).trim(), String(songDescriptor.band_name).trim()]
        );
        if (byName?.id) return byName.id;
    }
    return null;
}

function getOrCreateBandInDb(targetDb, rawBandName) {
    const clean = String(rawBandName || 'Unknown').trim();
    const existing = queryOneRow(
        targetDb,
        'SELECT id FROM bands WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1;',
        [clean]
    );
    if (existing?.id) return existing.id;

    targetDb.run('INSERT INTO bands (name, has_chords, search_norm) VALUES (?, 1, ?);', [
        clean,
        normalizeSearchText(clean),
    ]);
    return queryOneRow(targetDb, 'SELECT last_insert_rowid() AS id;')?.id;
}

/**
 * Ensures a song (plus its primary band and featuring bands) exists in `targetLayerDb`,
 * copying it from `srcDb` if needed so every RW layer stays 100% self-contained.
 */
function copySongRowIntoLayerDb(srcDb, targetLayerDb, srcSongId) {
    const s = queryOneRow(
        srcDb,
        `SELECT songs.*, bands.name AS primary_band_name
         FROM songs
         INNER JOIN bands ON songs.band_id = bands.id
         WHERE songs.id = ? LIMIT 1;`,
        [srcSongId]
    );
    if (!s) return null;

    const existingId = findSongIdInLayerDb(targetLayerDb, {
        content_hash: s.content_hash,
        name: s.name,
        band_name: s.primary_band_name,
    });
    if (existingId) return existingId;

    const newBandId = getOrCreateBandInDb(targetLayerDb, s.primary_band_name);
    const ftRows = queryAllRows(
        srcDb,
        `SELECT bands.name
         FROM songs_ft_bands
         INNER JOIN bands ON songs_ft_bands.ft_band_id = bands.id
         WHERE songs_ft_bands.song_id = ?;`,
        [s.id]
    );

    targetLayerDb.run(
        `INSERT INTO songs (
            content_hash, name, band_id, origin_id, has_chords, search_norm, album, author, bpm, capo,
            duration, falsetto, highest, init_note, isrc, key, lang, license, musicians,
            spotify, time_signature, track, tuning, url, writer, youtube, contents
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [
            s.content_hash ?? null,
            s.name,
            newBandId,
            s.origin_id ?? 0,
            s.has_chords ?? 1,
            s.search_norm ?? normalizeSearchText(`${s.primary_band_name} ${s.name}`),
            s.album ?? null,
            s.author ?? null,
            s.bpm ?? null,
            s.capo ?? null,
            s.duration ?? null,
            s.falsetto ?? null,
            s.highest ?? null,
            s.init_note ?? null,
            s.isrc ?? null,
            s.key ?? null,
            s.lang ?? null,
            s.license ?? null,
            s.musicians ?? null,
            s.spotify ?? null,
            s.time_signature ?? null,
            s.track ?? null,
            s.tuning ?? null,
            s.url ?? null,
            s.writer ?? null,
            s.youtube ?? null,
            s.contents ?? '',
        ]
    );
    const newSongId = queryOneRow(targetLayerDb, 'SELECT last_insert_rowid() AS id;')?.id;

    for (const ft of ftRows) {
        const ftBandId = getOrCreateBandInDb(targetLayerDb, ft.name);
        targetLayerDb.run(
            'INSERT INTO songs_ft_bands (song_id, ft_band_id) VALUES (?, ?);',
            [newSongId, ftBandId]
        );
    }

    return newSongId;
}

function finalizeRwLayerUpdate(layerEntry, layerDb) {
    layerDb.run(INDEX_SQL);
    layerDb.run(UPDATE_BANDS_HAS_CHORDS_SQL);
    populateDatabaseMeta(layerDb, {
        layerId: layerEntry.id,
        packName: layerEntry.name,
        packType: layerEntry.isPersonal ? 'user_custom' : 'rw_layer',
    });
    const stats = inspectDatabase(layerDb, layerEntry.name);
    const playlistNames = getDbPlaylistNames(layerDb);
    const bytes = layerDb.export();

    return {
        ...layerEntry,
        songCount: stats.songCount,
        chordSongCount: stats.chordSongCount,
        bandCount: stats.bandCount,
        chordBandCount: stats.chordBandCount,
        generatedAt: stats.generatedAt,
        schemaVersion: stats.schemaVersion,
        playlistNames,
        bytes,
    };
}

function ensurePersonalLayerInStack(SQL, stack) {
    const existingIdx = stack.findIndex(
        (l) => !l.builtin && (l.id === PERSONAL_LAYER_ID || l.isPersonal)
    );
    if (existingIdx !== -1) {
        const wasDisabled = !stack[existingIdx].enabled;
        if (wasDisabled) {
            stack[existingIdx] = { ...stack[existingIdx], enabled: true };
        }
        return { stack, layerIdx: existingIdx, needsFullRebuild: wasDisabled };
    }

    const freshDb = new SQL.Database();
    let layerEntry;
    try {
        freshDb.run(SCHEMA_SQL);
        layerEntry = finalizeRwLayerUpdate(
            {
                id: PERSONAL_LAYER_ID,
                name: PERSONAL_LAYER_NAME,
                builtin: false,
                isPersonal: true,
                enabled: true,
                gitCommit: null,
            },
            freshDb
        );
    } finally {
        freshDb.close();
    }

    const nextStack = [...stack, layerEntry];
    return { stack: nextStack, layerIdx: nextStack.length - 1, needsFullRebuild: false };
}

function findOwningRwLayerIndices(stack, playlistName) {
    const targetNorm = normalizeSearchText(playlistName);
    if (!targetNorm) return [];
    const indices = [];
    for (let i = 0; i < stack.length; i++) {
        const layer = stack[i];
        if (layer.builtin || !layer.enabled || !layer.bytes) continue;
        const names = layer.playlistNames || [];
        if (names.some((n) => normalizeSearchText(n) === targetNorm)) {
            indices.push(i);
        }
    }
    return indices;
}

async function persistStackAndLiveDb(stack, liveDb) {
    await idbSet(IDB_KEY_STACK, stack);
    await idbSet(IDB_KEY_ACTIVE_LABEL, computeStackLabel(stack));
    const enabled = stack.filter((l) => l.enabled);
    if (enabled.length === 1 && enabled[0].builtin) {
        await idbDelete(IDB_KEY_MERGED_CACHE);
    } else if (liveDb) {
        await idbSet(IDB_KEY_MERGED_CACHE, liveDb.export());
    }
    syncEditablePlaylistsCacheFromStack(stack);
}

/**
 * One-time automatic migration: moves any legacy `shr_user_playlists_v1` JSON entries
 * from localStorage into the persistent `My Songbook` RW `.db` layer in IndexedDB.
 */
async function migrateLegacyLocalStoragePlaylists(SQL) {
    if (typeof localStorage === 'undefined') return false;
    let legacyList = [];
    try {
        const raw = localStorage.getItem(LEGACY_USER_PLAYLISTS_KEY);
        if (!raw) return false;
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed) || parsed.length === 0) {
            localStorage.removeItem(LEGACY_USER_PLAYLISTS_KEY);
            return false;
        }
        legacyList = parsed;
    } catch {
        return false;
    }

    let stack = await getDatabaseLayerStack();
    const enabledBefore = stack.filter((l) => l.enabled);
    const openedRefDbs = [];
    let refDb = null;

    try {
        for (const layer of enabledBefore) {
            const bytes = layer.builtin ? await fetchDefaultDbBytes() : layer.bytes;
            if (bytes) {
                openedRefDbs.push(new SQL.Database(bytes));
            }
        }
        if (openedRefDbs.length === 1) {
            refDb = ensureSchemaColumns(openedRefDbs[0]);
        } else if (openedRefDbs.length > 1) {
            refDb = mergeDatabasesInPriorityOrder(SQL, openedRefDbs, 'migration-ref');
        }

        const ensured = ensurePersonalLayerInStack(SQL, stack);
        stack = ensured.stack;
        const personalEntry = stack[ensured.layerIdx];
        const personalDb = ensureSchemaColumns(new SQL.Database(personalEntry.bytes));

        try {
            personalDb.run('BEGIN TRANSACTION;');
            for (const upl of legacyList) {
                const cleanName = String(upl?.name || '').trim();
                if (!cleanName) continue;
                const norm = normalizeSearchText(cleanName);

                let plRow = queryOneRow(
                    personalDb,
                    'SELECT id FROM playlists WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1;',
                    [cleanName]
                );
                let plId = plRow?.id;
                if (!plId) {
                    personalDb.run(
                        'INSERT INTO playlists (name, search_norm) VALUES (?, ?);',
                        [cleanName, norm]
                    );
                    plId = queryOneRow(personalDb, 'SELECT last_insert_rowid() AS id;')?.id;
                }
                if (!plId || !Array.isArray(upl.songRefs) || !refDb) continue;

                for (const ref of upl.songRefs) {
                    const srcSongId = findSongIdInLayerDb(refDb, ref);
                    if (!srcSongId) continue;
                    const layerSongId = copySongRowIntoLayerDb(refDb, personalDb, srcSongId);
                    if (!layerSongId) continue;
                    const exists = queryOneRow(
                        personalDb,
                        'SELECT 1 AS ok FROM playlists_songs WHERE playlist_id = ? AND song_id = ? LIMIT 1;',
                        [plId, layerSongId]
                    );
                    if (!exists) {
                        personalDb.run(
                            'INSERT INTO playlists_songs (playlist_id, song_id) VALUES (?, ?);',
                            [plId, layerSongId]
                        );
                    }
                }
            }
            personalDb.run('COMMIT;');
            stack[ensured.layerIdx] = finalizeRwLayerUpdate(personalEntry, personalDb);
        } catch (err) {
            try {
                personalDb.run('ROLLBACK;');
            } catch {}
            console.error('Legacy playlist migration error:', err);
            return false;
        } finally {
            personalDb.close();
        }

        await idbSet(IDB_KEY_STACK, stack);
        await idbSet(IDB_KEY_ACTIVE_LABEL, computeStackLabel(stack));
        await idbDelete(IDB_KEY_MERGED_CACHE);
        localStorage.removeItem(LEGACY_USER_PLAYLISTS_KEY);
        return true;
    } finally {
        if (refDb && !openedRefDbs.includes(refDb)) {
            refDb.close();
        }
        for (const d of openedRefDbs) {
            d.close();
        }
    }
}

// --- Public RW Playlist Mutations ---

export async function createUserPlaylist(rawName) {
    const cleanName = String(rawName || '').trim();
    if (!cleanName) {
        throw new Error('Playlist name cannot be empty.');
    }

    const SQL = await getSqlEngine();
    const db = await initDatabase();
    const existing = queryOneRow(
        db,
        'SELECT id FROM playlists WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1;',
        [cleanName]
    );
    if (existing) {
        throw new Error(`A playlist named "${cleanName}" already exists.`);
    }

    let stack = await getDatabaseLayerStack();
    const { stack: nextStack, layerIdx, needsFullRebuild } = ensurePersonalLayerInStack(
        SQL,
        stack
    );
    stack = nextStack;

    const norm = normalizeSearchText(cleanName);
    const layerEntry = stack[layerIdx];
    const layerDb = ensureSchemaColumns(new SQL.Database(layerEntry.bytes));
    try {
        layerDb.run('BEGIN TRANSACTION;');
        layerDb.run('INSERT INTO playlists (name, search_norm) VALUES (?, ?);', [
            cleanName,
            norm,
        ]);
        layerDb.run('COMMIT;');
        stack[layerIdx] = finalizeRwLayerUpdate(layerEntry, layerDb);
    } catch (err) {
        try {
            layerDb.run('ROLLBACK;');
        } catch {}
        throw err;
    } finally {
        layerDb.close();
    }

    let newId = null;
    if (needsFullRebuild) {
        await idbSet(IDB_KEY_STACK, stack);
        const rebuilt = await rebuildMergedDatabase(stack);
        newId = queryOneRow(
            rebuilt,
            'SELECT id FROM playlists WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1;',
            [cleanName]
        )?.id;
    } else {
        db.run('INSERT INTO playlists (name, search_norm) VALUES (?, ?);', [cleanName, norm]);
        newId = queryOneRow(db, 'SELECT last_insert_rowid() AS id;')?.id;
        await persistStackAndLiveDb(stack, db);
    }

    const customOrder = getCustomPlaylistOrder();
    if (customOrder.length > 0 && !customOrder.includes(cleanName)) {
        saveCustomPlaylistOrder([...customOrder, cleanName]);
    }

    return { id: newId, name: cleanName };
}

export async function deleteUserPlaylist(rawName) {
    const cleanName = String(rawName || '').trim();
    if (!cleanName) return;

    const SQL = await getSqlEngine();
    const db = await initDatabase();
    let stack = await getDatabaseLayerStack();
    stack = await ensureStackPlaylistNames(SQL, stack);

    if (!isEditablePlaylistName(cleanName)) {
        return;
    }

    const targetNorm = normalizeSearchText(cleanName);
    const ownerIndices = findOwningRwLayerIndices(stack, cleanName);
    if (ownerIndices.length === 0) return;

    const nextStack = [...stack];
    for (const idx of ownerIndices) {
        const layerEntry = nextStack[idx];
        const layerDb = ensureSchemaColumns(new SQL.Database(layerEntry.bytes));
        try {
            const plRow = queryOneRow(
                layerDb,
                'SELECT id FROM playlists WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1;',
                [cleanName]
            );
            if (plRow?.id) {
                layerDb.run('BEGIN TRANSACTION;');
                layerDb.run('DELETE FROM playlists_songs WHERE playlist_id = ?;', [plRow.id]);
                layerDb.run('DELETE FROM playlists WHERE id = ?;', [plRow.id]);
                layerDb.run('COMMIT;');
                // Songs and bands remain untouched in this layer!
                nextStack[idx] = finalizeRwLayerUpdate(layerEntry, layerDb);
            }
        } catch (err) {
            try {
                layerDb.run('ROLLBACK;');
            } catch {}
            console.error('Failed to delete playlist from RW layer:', err);
        } finally {
            layerDb.close();
        }
    }

    const liveRow = queryOneRow(
        db,
        'SELECT id FROM playlists WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1;',
        [cleanName]
    );
    if (liveRow?.id) {
        db.run('DELETE FROM playlists_songs WHERE playlist_id = ?;', [liveRow.id]);
        db.run('DELETE FROM playlists WHERE id = ?;', [liveRow.id]);
    }

    const customOrder = getCustomPlaylistOrder().filter(
        (n) => normalizeSearchText(n) !== targetNorm
    );
    if (customOrder.length > 0) {
        saveCustomPlaylistOrder(customOrder);
    }

    await persistStackAndLiveDb(nextStack, db);
}

export async function addSongToUserPlaylist(rawPlaylistName, songId) {
    const cleanName = String(rawPlaylistName || '').trim();
    if (!cleanName || songId === undefined || songId === null) return false;

    const SQL = await getSqlEngine();
    const db = await initDatabase();
    let stack = await getDatabaseLayerStack();
    stack = await ensureStackPlaylistNames(SQL, stack);

    if (!isEditablePlaylistName(cleanName)) return false;

    const plRow = queryOneRow(
        db,
        'SELECT id, name FROM playlists WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1;',
        [cleanName]
    );
    if (!plRow) return false;

    const ownerIndices = findOwningRwLayerIndices(stack, cleanName);
    if (ownerIndices.length === 0) return false;

    const targetIdx = ownerIndices[0];
    const nextStack = [...stack];
    const layerEntry = nextStack[targetIdx];
    const layerDb = ensureSchemaColumns(new SQL.Database(layerEntry.bytes));

    try {
        const layerPl = queryOneRow(
            layerDb,
            'SELECT id FROM playlists WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1;',
            [cleanName]
        );
        if (!layerPl?.id) return false;

        layerDb.run('BEGIN TRANSACTION;');
        const layerSongId = copySongRowIntoLayerDb(db, layerDb, songId);
        if (!layerSongId) {
            layerDb.run('ROLLBACK;');
            return false;
        }
        const existsInLayer = queryOneRow(
            layerDb,
            'SELECT 1 AS ok FROM playlists_songs WHERE playlist_id = ? AND song_id = ? LIMIT 1;',
            [layerPl.id, layerSongId]
        );
        if (!existsInLayer) {
            layerDb.run(
                'INSERT INTO playlists_songs (playlist_id, song_id) VALUES (?, ?);',
                [layerPl.id, layerSongId]
            );
        }
        layerDb.run('COMMIT;');
        nextStack[targetIdx] = finalizeRwLayerUpdate(layerEntry, layerDb);
    } catch (err) {
        try {
            layerDb.run('ROLLBACK;');
        } catch {}
        console.error('Failed to add song to RW playlist:', err);
        return false;
    } finally {
        layerDb.close();
    }

    const existsLive = queryOneRow(
        db,
        'SELECT 1 AS ok FROM playlists_songs WHERE playlist_id = ? AND song_id = ? LIMIT 1;',
        [plRow.id, songId]
    );
    if (!existsLive) {
        db.run('INSERT INTO playlists_songs (playlist_id, song_id) VALUES (?, ?);', [
            plRow.id,
            songId,
        ]);
    }

    await persistStackAndLiveDb(nextStack, db);
    return true;
}

export async function removeSongFromUserPlaylist(rawPlaylistName, songId) {
    const cleanName = String(rawPlaylistName || '').trim();
    if (!cleanName || songId === undefined || songId === null) return false;

    const SQL = await getSqlEngine();
    const db = await initDatabase();
    let stack = await getDatabaseLayerStack();
    stack = await ensureStackPlaylistNames(SQL, stack);

    if (!isEditablePlaylistName(cleanName)) return false;

    const plRow = queryOneRow(
        db,
        'SELECT id, name FROM playlists WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1;',
        [cleanName]
    );
    if (!plRow) return false;

    const songDescriptor = queryOneRow(
        db,
        `SELECT songs.id, songs.content_hash, songs.name, bands.name AS band_name
         FROM songs
         INNER JOIN bands ON songs.band_id = bands.id
         WHERE songs.id = ? LIMIT 1;`,
        [songId]
    );

    const ownerIndices = findOwningRwLayerIndices(stack, cleanName);
    if (ownerIndices.length === 0) return false;

    const nextStack = [...stack];
    for (const idx of ownerIndices) {
        const layerEntry = nextStack[idx];
        const layerDb = ensureSchemaColumns(new SQL.Database(layerEntry.bytes));
        try {
            const layerPl = queryOneRow(
                layerDb,
                'SELECT id FROM playlists WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1;',
                [cleanName]
            );
            const layerSongId = findSongIdInLayerDb(layerDb, songDescriptor);
            if (layerPl?.id && layerSongId) {
                layerDb.run('BEGIN TRANSACTION;');
                layerDb.run(
                    'DELETE FROM playlists_songs WHERE playlist_id = ? AND song_id = ?;',
                    [layerPl.id, layerSongId]
                );
                layerDb.run('COMMIT;');
                nextStack[idx] = finalizeRwLayerUpdate(layerEntry, layerDb);
            }
        } catch (err) {
            try {
                layerDb.run('ROLLBACK;');
            } catch {}
            console.error('Failed to remove song from RW playlist:', err);
        } finally {
            layerDb.close();
        }
    }

    db.run('DELETE FROM playlists_songs WHERE playlist_id = ? AND song_id = ?;', [
        plRow.id,
        songId,
    ]);

    await persistStackAndLiveDb(nextStack, db);
    return true;
}

export async function reorderUserPlaylistSongs(rawPlaylistName, orderedSongIds = []) {
    const cleanName = String(rawPlaylistName || '').trim();
    if (!cleanName || !Array.isArray(orderedSongIds)) return false;

    const SQL = await getSqlEngine();
    const db = await initDatabase();
    let stack = await getDatabaseLayerStack();
    stack = await ensureStackPlaylistNames(SQL, stack);

    if (!isEditablePlaylistName(cleanName)) return false;

    const plRow = queryOneRow(
        db,
        'SELECT id, name FROM playlists WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1;',
        [cleanName]
    );
    if (!plRow) return false;

    const existingRows = queryAllRows(
        db,
        `SELECT songs.id, songs.content_hash, songs.name, bands.name AS band_name
         FROM playlists_songs
         INNER JOIN songs ON playlists_songs.song_id = songs.id
         INNER JOIN bands ON songs.band_id = bands.id
         WHERE playlists_songs.playlist_id = ?
         ORDER BY playlists_songs.id ASC;`,
        [plRow.id]
    );

    const rowById = new Map(existingRows.map((r) => [r.id, r]));
    const finalRows = [];
    const seenIds = new Set();

    for (const id of orderedSongIds) {
        if (rowById.has(id) && !seenIds.has(id)) {
            finalRows.push(rowById.get(id));
            seenIds.add(id);
        }
    }
    for (const r of existingRows) {
        if (!seenIds.has(r.id)) {
            finalRows.push(r);
            seenIds.add(r.id);
        }
    }

    const ownerIndices = findOwningRwLayerIndices(stack, cleanName);
    if (ownerIndices.length === 0) return false;

    const nextStack = [...stack];
    for (const idx of ownerIndices) {
        const layerEntry = nextStack[idx];
        const layerDb = ensureSchemaColumns(new SQL.Database(layerEntry.bytes));
        try {
            const layerPl = queryOneRow(
                layerDb,
                'SELECT id FROM playlists WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1;',
                [cleanName]
            );
            if (!layerPl?.id) continue;

            const layerExistingIds = queryAllRows(
                layerDb,
                'SELECT song_id FROM playlists_songs WHERE playlist_id = ? ORDER BY id ASC;',
                [layerPl.id]
            ).map((r) => r.song_id);
            const layerExistingSet = new Set(layerExistingIds);

            const orderedLayerIds = [];
            const seenLayerIds = new Set();
            for (const desc of finalRows) {
                const matchedId = findSongIdInLayerDb(layerDb, desc);
                if (matchedId && layerExistingSet.has(matchedId) && !seenLayerIds.has(matchedId)) {
                    orderedLayerIds.push(matchedId);
                    seenLayerIds.add(matchedId);
                }
            }
            for (const lid of layerExistingIds) {
                if (!seenLayerIds.has(lid)) {
                    orderedLayerIds.push(lid);
                    seenLayerIds.add(lid);
                }
            }

            layerDb.run('BEGIN TRANSACTION;');
            layerDb.run('DELETE FROM playlists_songs WHERE playlist_id = ?;', [layerPl.id]);
            for (const lid of orderedLayerIds) {
                layerDb.run(
                    'INSERT INTO playlists_songs (playlist_id, song_id) VALUES (?, ?);',
                    [layerPl.id, lid]
                );
            }
            layerDb.run('COMMIT;');
            nextStack[idx] = finalizeRwLayerUpdate(layerEntry, layerDb);
        } catch (err) {
            try {
                layerDb.run('ROLLBACK;');
            } catch {}
            console.error('Failed to reorder RW playlist songs:', err);
            return false;
        } finally {
            layerDb.close();
        }
    }

    try {
        db.run('BEGIN TRANSACTION;');
        db.run('DELETE FROM playlists_songs WHERE playlist_id = ?;', [plRow.id]);
        for (const r of finalRows) {
            db.run('INSERT INTO playlists_songs (playlist_id, song_id) VALUES (?, ?);', [
                plRow.id,
                r.id,
            ]);
        }
        db.run('COMMIT;');
    } catch (err) {
        try {
            db.run('ROLLBACK;');
        } catch {}
        console.error('Failed to reorder live playlist songs:', err);
        return false;
    }

    await persistStackAndLiveDb(nextStack, db);
    return true;
}

/**
 * Exports a single playlist (and all songs/bands it references, in exact order)
 * into a self-contained standard `.db` Uint8Array that can be re-imported directly
 * via the app's standard `.db` pack loader.
 */
export async function exportPlaylistToDb(playlistId) {
    const SQL = await getSqlEngine();
    const srcDb = await initDatabase();

    const plRow = queryOneRow(
        srcDb,
        'SELECT id, name, search_norm FROM playlists WHERE id = ? LIMIT 1;',
        [playlistId]
    );
    if (!plRow) {
        throw new Error('Playlist not found.');
    }

    const songs = queryAllRows(
        srcDb,
        `SELECT songs.id
         FROM playlists_songs
         INNER JOIN songs ON playlists_songs.song_id = songs.id
         WHERE playlists_songs.playlist_id = ?
         ORDER BY playlists_songs.id ASC;`,
        [plRow.id]
    );

    const outDb = new SQL.Database();
    try {
        outDb.run(SCHEMA_SQL);
        outDb.run('BEGIN TRANSACTION;');

        outDb.run('INSERT INTO playlists (name, search_norm) VALUES (?, ?);', [
            plRow.name,
            plRow.search_norm || normalizeSearchText(plRow.name),
        ]);
        const newPlId = queryOneRow(outDb, 'SELECT last_insert_rowid() AS id;')?.id;

        for (const s of songs) {
            const newSongId = copySongRowIntoLayerDb(srcDb, outDb, s.id);
            if (newSongId) {
                outDb.run('INSERT INTO playlists_songs (playlist_id, song_id) VALUES (?, ?);', [
                    newPlId,
                    newSongId,
                ]);
            }
        }

        outDb.run(INDEX_SQL);
        outDb.run(UPDATE_BANDS_HAS_CHORDS_SQL);
        populateDatabaseMeta(outDb, {
            layerId: `playlist-${normalizeSearchText(plRow.name).replace(/\s+/g, '-') || 'export'}`,
            packName: plRow.name,
            packType: isEditablePlaylistName(plRow.name) ? 'user_custom' : 'playlist_export',
        });
        outDb.run('COMMIT;');

        return {
            bytes: outDb.export(),
            playlistName: plRow.name,
            songCount: songs.length,
        };
    } finally {
        outDb.close();
    }
}

async function getSqlEngine() {
    if (!sqlPromise) {
        sqlPromise = initSqlJs({
            locateFile: () => sqlWasmUrl,
        });
    }
    return sqlPromise;
}

async function fetchDefaultDbBytes() {
    if (cachedDefaultBytes) {
        return cachedDefaultBytes;
    }
    const response = await fetch('/songs.db');
    if (!response.ok) {
        throw new Error(`Failed to load /songs.db: ${response.statusText}`);
    }
    const buffer = await response.arrayBuffer();
    cachedDefaultBytes = new Uint8Array(buffer);
    return cachedDefaultBytes;
}

function ensureSchemaColumns(db) {
    if (!db) return db;
    try {
        const stmt = db.prepare("SELECT value FROM meta WHERE key = 'schema_version';");
        const isCurrent = stmt.step() && stmt.getAsObject().value === DB_SCHEMA_VERSION;
        stmt.free();
        if (isCurrent) {
            return db;
        }
    } catch {}

    db.run('BEGIN TRANSACTION;');
    try {
        db.run('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);');
    } catch {}
    try {
        db.run('ALTER TABLE songs ADD COLUMN has_chords INTEGER NOT NULL DEFAULT 1;');
    } catch {}
    try {
        db.run('ALTER TABLE bands ADD COLUMN has_chords INTEGER NOT NULL DEFAULT 1;');
    } catch {}
    try {
        db.run('ALTER TABLE bands ADD COLUMN search_norm TEXT;');
    } catch {}
    try {
        db.run('ALTER TABLE playlists ADD COLUMN search_norm TEXT;');
    } catch {}
    try {
        db.run('ALTER TABLE songs ADD COLUMN search_norm TEXT;');
    } catch {}
    try {
        db.run('ALTER TABLE songs ADD COLUMN tuning TEXT;');
    } catch {}
    try {
        db.run('ALTER TABLE songs ADD COLUMN youtube TEXT;');
    } catch {}

    db.run(
        "UPDATE bands SET search_norm = REPLACE(LOWER(COALESCE(search_norm, name)), '''', '');"
    );
    db.run(
        "UPDATE playlists SET search_norm = REPLACE(LOWER(COALESCE(search_norm, name)), '''', '');"
    );
    db.run(
        "UPDATE songs SET search_norm = REPLACE(LOWER(COALESCE(search_norm, name)), '''', '');"
    );

    db.run(INDEX_SQL);
    db.run(UPDATE_BANDS_HAS_CHORDS_SQL);
    populateDatabaseMeta(db);
    db.run('COMMIT;');
    return db;
}

function computeStackLabel(stack) {
    const enabled = (stack || []).filter((l) => l.enabled);
    if (enabled.length === 0) {
        return 'None (All Layers Disabled)';
    }
    if (enabled.length === 1 && enabled[0].builtin) {
        return 'Default (Small Hotel Room)';
    }
    return enabled.map((l, idx) => `#${idx + 1} ${l.name}`).join(' + ');
}

export async function getDatabaseLayerStack() {
    let stack = await idbGet(IDB_KEY_STACK);

    if (!Array.isArray(stack) || stack.length === 0) {
        const SQL = await getSqlEngine();
        const defaultBytes = await fetchDefaultDbBytes();
        const tmpDb = new SQL.Database(defaultBytes);
        const stats = inspectDatabase(tmpDb, 'official');
        const playlistNames = getDbPlaylistNames(tmpDb);
        tmpDb.close();

        stack = [
            {
                id: 'builtin-official',
                name: 'Official (Small Hotel Room)',
                builtin: true,
                enabled: true,
                songCount: stats.songCount,
                chordSongCount: stats.chordSongCount,
                bandCount: stats.bandCount,
                chordBandCount: stats.chordBandCount,
                generatedAt: stats.generatedAt,
                gitCommit: stats.gitCommit,
                schemaVersion: stats.schemaVersion,
                playlistNames,
                bytes: null,
            },
        ];

        await idbSet(IDB_KEY_STACK, stack);
        await idbSet(IDB_KEY_ACTIVE_LABEL, computeStackLabel(stack));
    } else if (
        stack[0]?.builtin &&
        (!stack[0]?.generatedAt ||
            stack[0]?.schemaVersion !== DB_SCHEMA_VERSION ||
            !Array.isArray(stack[0]?.playlistNames))
    ) {
        const SQL = await getSqlEngine();
        const defaultBytes = await fetchDefaultDbBytes();
        const tmpDb = new SQL.Database(defaultBytes);
        const stats = inspectDatabase(tmpDb, 'official');
        const playlistNames = getDbPlaylistNames(tmpDb);
        tmpDb.close();
        stack[0] = {
            ...stack[0],
            songCount: stats.songCount,
            chordSongCount: stats.chordSongCount,
            bandCount: stats.bandCount,
            chordBandCount: stats.chordBandCount,
            generatedAt: stats.generatedAt,
            gitCommit: stats.gitCommit,
            schemaVersion: stats.schemaVersion,
            playlistNames,
        };
        await idbSet(IDB_KEY_STACK, stack);
    }

    return stack;
}

export async function getSavedDbLabel() {
    const cachedLabel = await idbGet(IDB_KEY_ACTIVE_LABEL);
    if (cachedLabel) {
        return cachedLabel;
    }
    const stack = await getDatabaseLayerStack();
    const label = computeStackLabel(stack);
    await idbSet(IDB_KEY_ACTIVE_LABEL, label);
    return label;
}

export async function rebuildMergedDatabase(providedStack = null) {
    const SQL = await getSqlEngine();
    let stack = providedStack || (await getDatabaseLayerStack());
    stack = await ensureStackPlaylistNames(SQL, stack);
    const enabledLayers = stack.filter((l) => l.enabled);

    await idbSet(IDB_KEY_ACTIVE_LABEL, computeStackLabel(stack));

    if (dbInstance) {
        dbInstance.close();
        dbInstance = null;
    }

    if (enabledLayers.length === 1 && enabledLayers[0].builtin) {
        await idbDelete(IDB_KEY_MERGED_CACHE);
        const defaultBytes = await fetchDefaultDbBytes();
        dbInstance = ensureSchemaColumns(new SQL.Database(defaultBytes));
        syncEditablePlaylistsCacheFromStack(stack);
        return dbInstance;
    }

    if (enabledLayers.length === 1 && !enabledLayers[0].builtin && enabledLayers[0].bytes) {
        const singleBytes = enabledLayers[0].bytes;
        dbInstance = ensureSchemaColumns(new SQL.Database(singleBytes));
        await idbSet(IDB_KEY_MERGED_CACHE, dbInstance.export());
        syncEditablePlaylistsCacheFromStack(stack);
        return dbInstance;
    }

    const openedDbs = [];
    try {
        for (const layer of enabledLayers) {
            const bytes = layer.builtin ? await fetchDefaultDbBytes() : layer.bytes;
            if (bytes) {
                openedDbs.push(new SQL.Database(bytes));
            }
        }
        dbInstance = mergeDatabasesInPriorityOrder(SQL, openedDbs, 'runtime-merged');
        const exportedMerged = dbInstance.export();
        await idbSet(IDB_KEY_MERGED_CACHE, exportedMerged);
    } finally {
        for (const d of openedDbs) {
            d.close();
        }
    }

    syncEditablePlaylistsCacheFromStack(stack);
    return dbInstance;
}

export async function initDatabase(customUint8Array = null) {
    const SQL = await getSqlEngine();

    if (customUint8Array) {
        if (dbInstance) {
            dbInstance.close();
        }
        dbInstance = ensureSchemaColumns(new SQL.Database(customUint8Array));
        return dbInstance;
    }

    if (dbInstance) {
        return dbInstance;
    }

    if (!initPromise) {
        initPromise = (async () => {
            await migrateLegacyLocalStoragePlaylists(SQL);

            let stack = await idbGet(IDB_KEY_STACK);
            if (Array.isArray(stack) && stack.length > 0) {
                stack = await ensureStackPlaylistNames(SQL, stack);
            }

            const cachedMergedBytes = await idbGet(IDB_KEY_MERGED_CACHE);
            if (cachedMergedBytes && cachedMergedBytes instanceof Uint8Array) {
                dbInstance = ensureSchemaColumns(new SQL.Database(cachedMergedBytes));
                if (Array.isArray(stack) && stack.length > 0) {
                    syncEditablePlaylistsCacheFromStack(stack);
                }
                return dbInstance;
            }

            if (Array.isArray(stack) && stack.length > 0) {
                const enabled = stack.filter((l) => l.enabled);
                if (enabled.length === 1 && enabled[0].builtin) {
                    const defaultBytes = await fetchDefaultDbBytes();
                    dbInstance = ensureSchemaColumns(new SQL.Database(defaultBytes));
                    syncEditablePlaylistsCacheFromStack(stack);
                    return dbInstance;
                }
                return await rebuildMergedDatabase(stack);
            }

            const defaultBytes = await fetchDefaultDbBytes();
            dbInstance = ensureSchemaColumns(new SQL.Database(defaultBytes));
            cachedBuiltinPlaylistNorms = new Set(
                getDbPlaylistNames(dbInstance).map((n) => normalizeSearchText(n))
            );
            cachedEditablePlaylists = [];
            return dbInstance;
        })().finally(() => {
            initPromise = null;
        });
    }

    return initPromise;
}

export async function loadExternalDatabaseBytes(bytes, fileName = 'shared-pack.db') {
    const SQL = await getSqlEngine();
    const testDb = ensureSchemaColumns(new SQL.Database(bytes));
    const stats = inspectDatabase(testDb, fileName);
    const playlistNames = getDbPlaylistNames(testDb);
    const upgradedBytes = testDb.export();
    testDb.close();

    const stack = await getDatabaseLayerStack();
    const existingIdx = stack.findIndex((l) => !l.builtin && l.name === fileName);

    const layerEntry = {
        id:
            existingIdx !== -1
                ? stack[existingIdx].id
                : `layer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: fileName,
        builtin: false,
        enabled: true,
        songCount: stats.songCount,
        chordSongCount: stats.chordSongCount,
        bandCount: stats.bandCount,
        chordBandCount: stats.chordBandCount,
        generatedAt: stats.generatedAt,
        gitCommit: stats.gitCommit,
        schemaVersion: stats.schemaVersion,
        playlistNames,
        bytes: upgradedBytes,
    };

    if (existingIdx !== -1) {
        stack[existingIdx] = layerEntry;
    } else {
        stack.push(layerEntry);
    }

    await idbSet(IDB_KEY_STACK, stack);
    await rebuildMergedDatabase(stack);
    return stack;
}

export async function loadExternalDatabaseFile(file) {
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    return await loadExternalDatabaseBytes(bytes, file.name);
}

export async function toggleDatabaseLayer(layerId) {
    const stack = await getDatabaseLayerStack();
    const nextStack = stack.map((l) =>
        l.id === layerId ? { ...l, enabled: !l.enabled } : l
    );
    await idbSet(IDB_KEY_STACK, nextStack);
    await rebuildMergedDatabase(nextStack);
    return nextStack;
}

export async function moveDatabaseLayer(layerId, direction) {
    const stack = await getDatabaseLayerStack();
    const idx = stack.findIndex((l) => l.id === layerId);
    if (idx === -1) {
        return stack;
    }
    const targetIdx = idx + direction;
    if (targetIdx < 0 || targetIdx >= stack.length) {
        return stack;
    }
    const nextStack = [...stack];
    const [moved] = nextStack.splice(idx, 1);
    nextStack.splice(targetIdx, 0, moved);

    await idbSet(IDB_KEY_STACK, nextStack);
    await rebuildMergedDatabase(nextStack);
    return nextStack;
}

export async function removeDatabaseLayer(layerId) {
    const stack = await getDatabaseLayerStack();
    const nextStack = stack.filter((l) => l.builtin || l.id !== layerId);
    await idbSet(IDB_KEY_STACK, nextStack);
    await rebuildMergedDatabase(nextStack);
    return nextStack;
}

export async function resetToDefaultDatabase() {
    await idbClear();
    if (dbInstance) {
        dbInstance.close();
        dbInstance = null;
    }
    cachedBuiltinPlaylistNorms = new Set();
    cachedEditablePlaylists = [];
    await initDatabase();
}

const executeQuery = async (sql, params = []) => {
    try {
        const db = await initDatabase();
        const stmt = db.prepare(sql);
        stmt.bind(params);

        const rowsArray = [];
        while (stmt.step()) {
            rowsArray.push(stmt.getAsObject());
        }
        stmt.free();

        return {
            rows: {
                length: rowsArray.length,
                _array: rowsArray,
                item: (index) => rowsArray[index],
            },
        };
    } catch (err) {
        console.error('SQLite executeQuery error:', sql, params, err);
        throw err;
    }
};

export default executeQuery;
