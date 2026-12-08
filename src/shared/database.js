/**
 * @file src/shared/database.js
 * @version 3.12.0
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

export const __version__ = '3.12.0';

const initSqlJs = sqlJsModule.default || sqlJsModule;

const IDB_NAME = 'shr_storage';
const IDB_STORE = 'db_packs';
const IDB_KEY_STACK = 'db_layer_stack_v1';
const IDB_KEY_MERGED_CACHE = 'db_merged_cache_v1';
const IDB_KEY_ACTIVE_LABEL = 'db_active_label_v1';

const USER_PLAYLISTS_STORAGE_KEY = 'shr_user_playlists_v1';
const PLAYLIST_ORDER_STORAGE_KEY = 'shr_playlist_order_v1';

let sqlPromise = null;
let dbInstance = null;
let initPromise = null;
let cachedDefaultBytes = null;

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

// --- User Playlists & Custom Manual Order (Persistent JSON layered onto SQLite) ---

export function getUserPlaylists() {
    if (typeof localStorage === 'undefined') return [];
    try {
        const raw = localStorage.getItem(USER_PLAYLISTS_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function saveUserPlaylists(list) {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(USER_PLAYLISTS_STORAGE_KEY, JSON.stringify(list));
}

export function isUserPlaylistName(name) {
    const target = normalizeSearchText(name);
    if (!target) return false;
    return getUserPlaylists().some((p) => normalizeSearchText(p.name) === target);
}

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

function songRefMatches(ref, songRow) {
    if (!ref || !songRow) return false;
    if (ref.content_hash && songRow.content_hash) {
        return ref.content_hash === songRow.content_hash;
    }
    return (
        normalizeSearchText(ref.name) === normalizeSearchText(songRow.name) &&
        normalizeSearchText(ref.band_name) === normalizeSearchText(songRow.band_name)
    );
}

function applyUserPlaylistsToDb(db) {
    if (!db) return db;
    const userPlaylists = getUserPlaylists();
    if (userPlaylists.length === 0) return db;

    try {
        db.run('BEGIN TRANSACTION;');
        for (const upl of userPlaylists) {
            const cleanName = String(upl?.name || '').trim();
            if (!cleanName) continue;
            const norm = normalizeSearchText(cleanName);

            let plRow = queryOneRow(
                db,
                'SELECT id FROM playlists WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1;',
                [cleanName]
            );
            let plId = plRow?.id;
            if (!plId) {
                db.run('INSERT INTO playlists (name, search_norm) VALUES (?, ?);', [
                    cleanName,
                    norm,
                ]);
                plId = queryOneRow(db, 'SELECT last_insert_rowid() AS id;')?.id;
            }
            if (!plId || !Array.isArray(upl.songRefs)) continue;

            for (const ref of upl.songRefs) {
                let songRow = null;
                if (ref.content_hash) {
                    songRow = queryOneRow(
                        db,
                        'SELECT id FROM songs WHERE content_hash = ? LIMIT 1;',
                        [ref.content_hash]
                    );
                }
                if (!songRow && ref.name && ref.band_name) {
                    songRow = queryOneRow(
                        `SELECT songs.id FROM songs
                         INNER JOIN bands ON songs.band_id = bands.id
                         WHERE LOWER(songs.name) = LOWER(?) AND LOWER(bands.name) = LOWER(?)
                         LIMIT 1;`,
                        [ref.name, ref.band_name]
                    );
                }
                if (!songRow) continue;

                const exists = queryOneRow(
                    db,
                    'SELECT 1 AS ok FROM playlists_songs WHERE playlist_id = ? AND song_id = ? LIMIT 1;',
                    [plId, songRow.id]
                );
                if (!exists) {
                    db.run(
                        'INSERT INTO playlists_songs (playlist_id, song_id) VALUES (?, ?);',
                        [plId, songRow.id]
                    );
                }
            }
        }
        db.run('COMMIT;');
    } catch (err) {
        try {
            db.run('ROLLBACK;');
        } catch {}
        console.error('Failed to hydrate user playlists:', err);
    }

    return db;
}

export async function createUserPlaylist(rawName) {
    const cleanName = String(rawName || '').trim();
    if (!cleanName) {
        throw new Error('Playlist name cannot be empty.');
    }

    const db = await initDatabase();
    const existing = queryOneRow(
        db,
        'SELECT id FROM playlists WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1;',
        [cleanName]
    );

    if (existing) {
        throw new Error(`A playlist named "${cleanName}" already exists.`);
    }

    const norm = normalizeSearchText(cleanName);
    db.run('INSERT INTO playlists (name, search_norm) VALUES (?, ?);', [cleanName, norm]);
    const newId = queryOneRow(db, 'SELECT last_insert_rowid() AS id;')?.id;

    const list = getUserPlaylists();
    list.push({
        id: `upl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: cleanName,
        songRefs: [],
    });
    saveUserPlaylists(list);

    const customOrder = getCustomPlaylistOrder();
    if (customOrder.length > 0 && !customOrder.includes(cleanName)) {
        saveCustomPlaylistOrder([...customOrder, cleanName]);
    }

    return { id: newId, name: cleanName };
}

export async function deleteUserPlaylist(rawName) {
    const cleanName = String(rawName || '').trim();
    if (!cleanName) return;

    const targetNorm = normalizeSearchText(cleanName);
    const list = getUserPlaylists().filter(
        (p) => normalizeSearchText(p.name) !== targetNorm
    );
    saveUserPlaylists(list);

    const customOrder = getCustomPlaylistOrder().filter(
        (n) => normalizeSearchText(n) !== targetNorm
    );
    if (customOrder.length > 0) {
        saveCustomPlaylistOrder(customOrder);
    }

    const db = await initDatabase();
    const row = queryOneRow(
        db,
        'SELECT id FROM playlists WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1;',
        [cleanName]
    );

    if (row?.id) {
        db.run('DELETE FROM playlists_songs WHERE playlist_id = ?;', [row.id]);
        db.run('DELETE FROM playlists WHERE id = ?;', [row.id]);
    }
}

export async function addSongToUserPlaylist(rawPlaylistName, songId) {
    const cleanName = String(rawPlaylistName || '').trim();
    if (!cleanName || songId === undefined || songId === null) return false;

    const db = await initDatabase();
    const plRow = queryOneRow(
        db,
        'SELECT id, name FROM playlists WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1;',
        [cleanName]
    );
    const songRow = queryOneRow(
        db,
        `SELECT songs.id, songs.content_hash, songs.name, bands.name AS band_name
         FROM songs
         INNER JOIN bands ON songs.band_id = bands.id
         WHERE songs.id = ? LIMIT 1;`,
        [songId]
    );
    if (!plRow || !songRow) return false;

    const targetNorm = normalizeSearchText(cleanName);
    const list = getUserPlaylists();
    const uplIdx = list.findIndex((p) => normalizeSearchText(p.name) === targetNorm);
    if (uplIdx === -1) return false;

    const exists = queryOneRow(
        db,
        'SELECT 1 AS ok FROM playlists_songs WHERE playlist_id = ? AND song_id = ? LIMIT 1;',
        [plRow.id, songRow.id]
    );
    if (!exists) {
        db.run('INSERT INTO playlists_songs (playlist_id, song_id) VALUES (?, ?);', [
            plRow.id,
            songRow.id,
        ]);
    }

    const songRefs = Array.isArray(list[uplIdx].songRefs) ? [...list[uplIdx].songRefs] : [];
    if (!songRefs.some((r) => songRefMatches(r, songRow))) {
        songRefs.push({
            content_hash: songRow.content_hash || null,
            name: songRow.name,
            band_name: songRow.band_name,
        });
        list[uplIdx] = { ...list[uplIdx], songRefs };
        saveUserPlaylists(list);
    }

    return true;
}

export async function removeSongFromUserPlaylist(rawPlaylistName, songId) {
    const cleanName = String(rawPlaylistName || '').trim();
    if (!cleanName || songId === undefined || songId === null) return false;

    const db = await initDatabase();
    const plRow = queryOneRow(
        db,
        'SELECT id, name FROM playlists WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1;',
        [cleanName]
    );
    const songRow = queryOneRow(
        db,
        `SELECT songs.id, songs.content_hash, songs.name, bands.name AS band_name
         FROM songs
         INNER JOIN bands ON songs.band_id = bands.id
         WHERE songs.id = ? LIMIT 1;`,
        [songId]
    );
    if (!plRow) return false;

    const targetNorm = normalizeSearchText(cleanName);
    const list = getUserPlaylists();
    const uplIdx = list.findIndex((p) => normalizeSearchText(p.name) === targetNorm);
    if (uplIdx === -1) return false;

    db.run('DELETE FROM playlists_songs WHERE playlist_id = ? AND song_id = ?;', [
        plRow.id,
        songId,
    ]);

    if (songRow && Array.isArray(list[uplIdx].songRefs)) {
        const nextRefs = list[uplIdx].songRefs.filter((r) => !songRefMatches(r, songRow));
        list[uplIdx] = { ...list[uplIdx], songRefs: nextRefs };
        saveUserPlaylists(list);
    }

    return true;
}

export async function reorderUserPlaylistSongs(rawPlaylistName, orderedSongIds = []) {
    const cleanName = String(rawPlaylistName || '').trim();
    if (!cleanName || !Array.isArray(orderedSongIds)) return false;

    const db = await initDatabase();
    const plRow = queryOneRow(
        db,
        'SELECT id, name FROM playlists WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1;',
        [cleanName]
    );
    if (!plRow) return false;

    const targetNorm = normalizeSearchText(cleanName);
    const list = getUserPlaylists();
    const uplIdx = list.findIndex((p) => normalizeSearchText(p.name) === targetNorm);
    if (uplIdx === -1) return false;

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
        console.error('Failed to reorder playlist songs:', err);
        return false;
    }

    const nextRefs = finalRows.map((r) => ({
        content_hash: r.content_hash || null,
        name: r.name,
        band_name: r.band_name,
    }));
    list[uplIdx] = { ...list[uplIdx], songRefs: nextRefs };
    saveUserPlaylists(list);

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
        `SELECT songs.*, bands.name AS primary_band_name
         FROM playlists_songs
         INNER JOIN songs ON playlists_songs.song_id = songs.id
         INNER JOIN bands ON songs.band_id = bands.id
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

        const bandNameToNewId = new Map();
        const getOrCreateBand = (bandName) => {
            const clean = String(bandName || 'Unknown').trim();
            const key = clean.toLowerCase();
            if (bandNameToNewId.has(key)) {
                return bandNameToNewId.get(key);
            }
            outDb.run('INSERT INTO bands (name, has_chords, search_norm) VALUES (?, 1, ?);', [
                clean,
                normalizeSearchText(clean),
            ]);
            const id = queryOneRow(outDb, 'SELECT last_insert_rowid() AS id;')?.id;
            bandNameToNewId.set(key, id);
            return id;
        };

        const srcSongIdToNewId = new Map();
        for (const s of songs) {
            let newSongId = srcSongIdToNewId.get(s.id);
            if (!newSongId) {
                const newBandId = getOrCreateBand(s.primary_band_name);
                const ftRows = queryAllRows(
                    srcDb,
                    `SELECT bands.name
                     FROM songs_ft_bands
                     INNER JOIN bands ON songs_ft_bands.ft_band_id = bands.id
                     WHERE songs_ft_bands.song_id = ?;`,
                    [s.id]
                );

                outDb.run(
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
                newSongId = queryOneRow(outDb, 'SELECT last_insert_rowid() AS id;')?.id;
                srcSongIdToNewId.set(s.id, newSongId);

                for (const ft of ftRows) {
                    const ftBandId = getOrCreateBand(ft.name);
                    outDb.run(
                        'INSERT INTO songs_ft_bands (song_id, ft_band_id) VALUES (?, ?);',
                        [newSongId, ftBandId]
                    );
                }
            }

            outDb.run('INSERT INTO playlists_songs (playlist_id, song_id) VALUES (?, ?);', [
                newPlId,
                newSongId,
            ]);
        }

        outDb.run(INDEX_SQL);
        outDb.run(UPDATE_BANDS_HAS_CHORDS_SQL);
        populateDatabaseMeta(outDb, {
            layerId: `playlist-${normalizeSearchText(plRow.name).replace(/\s+/g, '-') || 'export'}`,
            packName: plRow.name,
            packType: isUserPlaylistName(plRow.name) ? 'user_custom' : 'playlist_export',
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

function prepareActiveDatabase(db) {
    return applyUserPlaylistsToDb(ensureSchemaColumns(db));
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
                bytes: null,
            },
        ];

        await idbSet(IDB_KEY_STACK, stack);
        await idbSet(IDB_KEY_ACTIVE_LABEL, computeStackLabel(stack));
    } else if (
        stack[0]?.builtin &&
        (!stack[0]?.generatedAt || stack[0]?.schemaVersion !== DB_SCHEMA_VERSION)
    ) {
        const SQL = await getSqlEngine();
        const defaultBytes = await fetchDefaultDbBytes();
        const tmpDb = new SQL.Database(defaultBytes);
        const stats = inspectDatabase(tmpDb, 'official');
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
    const stack = providedStack || (await getDatabaseLayerStack());
    const enabledLayers = stack.filter((l) => l.enabled);

    await idbSet(IDB_KEY_ACTIVE_LABEL, computeStackLabel(stack));

    if (dbInstance) {
        dbInstance.close();
        dbInstance = null;
    }

    if (enabledLayers.length === 1 && enabledLayers[0].builtin) {
        await idbDelete(IDB_KEY_MERGED_CACHE);
        const defaultBytes = await fetchDefaultDbBytes();
        dbInstance = prepareActiveDatabase(new SQL.Database(defaultBytes));
        return dbInstance;
    }

    if (enabledLayers.length === 1 && !enabledLayers[0].builtin && enabledLayers[0].bytes) {
        const singleBytes = enabledLayers[0].bytes;
        const baseDb = ensureSchemaColumns(new SQL.Database(singleBytes));
        await idbSet(IDB_KEY_MERGED_CACHE, baseDb.export());
        dbInstance = applyUserPlaylistsToDb(baseDb);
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
        const mergedDb = mergeDatabasesInPriorityOrder(SQL, openedDbs, 'runtime-merged');
        const exportedMerged = mergedDb.export();
        await idbSet(IDB_KEY_MERGED_CACHE, exportedMerged);
        dbInstance = applyUserPlaylistsToDb(mergedDb);
    } finally {
        for (const d of openedDbs) {
            d.close();
        }
    }

    return dbInstance;
}

export async function initDatabase(customUint8Array = null) {
    const SQL = await getSqlEngine();

    if (customUint8Array) {
        if (dbInstance) {
            dbInstance.close();
        }
        dbInstance = prepareActiveDatabase(new SQL.Database(customUint8Array));
        return dbInstance;
    }

    if (dbInstance) {
        return dbInstance;
    }

    if (!initPromise) {
        initPromise = (async () => {
            const cachedMergedBytes = await idbGet(IDB_KEY_MERGED_CACHE);
            if (cachedMergedBytes && cachedMergedBytes instanceof Uint8Array) {
                dbInstance = prepareActiveDatabase(new SQL.Database(cachedMergedBytes));
                return dbInstance;
            }

            const stack = await idbGet(IDB_KEY_STACK);
            if (Array.isArray(stack) && stack.length > 0) {
                const enabled = stack.filter((l) => l.enabled);
                if (enabled.length === 1 && enabled[0].builtin) {
                    const defaultBytes = await fetchDefaultDbBytes();
                    dbInstance = prepareActiveDatabase(new SQL.Database(defaultBytes));
                    return dbInstance;
                }
                return await rebuildMergedDatabase(stack);
            }

            const defaultBytes = await fetchDefaultDbBytes();
            dbInstance = prepareActiveDatabase(new SQL.Database(defaultBytes));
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
