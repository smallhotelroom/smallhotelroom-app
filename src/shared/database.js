/**
 * @file src/shared/database.js
 * @version 4.2.0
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
    readOverrideHashes,
} from './dbMerger';
import {
    LEGACY_USER_PLAYLISTS_KEY,
    PLAYLIST_ORDER_STORAGE_KEY,
} from './storageKeys';

export const __version__ = '4.2.0';

const initSqlJs = sqlJsModule.default || sqlJsModule;

const IDB_NAME = 'shr_storage';
const IDB_STORE = 'db_packs';
const IDB_KEY_STACK = 'db_layer_stack_v1';
const IDB_KEY_MERGED_CACHE = 'db_merged_cache_v1';
const IDB_KEY_ACTIVE_LABEL = 'db_active_label_v1';

export const PERSONAL_LAYER_ID = 'user-my-songbook';
export const PERSONAL_LAYER_NAME = 'My Songbook';

const SQLITE_HEADER_MAGIC = 'SQLite format 3\0';

let sqlPromise = null;
let dbInstance = null;
let initPromise = null;
let cachedDefaultBytes = null;

// Synchronous caches kept in sync with the active layer stack
let cachedBuiltinPlaylistNorms = new Set();
let cachedEditablePlaylists = [];

function isGzipBytes(bytes) {
    return (
        bytes instanceof Uint8Array &&
        bytes.length >= 2 &&
        bytes[0] === 0x1f &&
        bytes[1] === 0x8b
    );
}

function isSqliteBytes(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length < SQLITE_HEADER_MAGIC.length) {
        return false;
    }
    for (let i = 0; i < SQLITE_HEADER_MAGIC.length; i++) {
        if (bytes[i] !== SQLITE_HEADER_MAGIC.charCodeAt(i)) {
            return false;
        }
    }
    return true;
}

async function decompressGzipStream(readableStream) {
    if (typeof DecompressionStream === 'undefined') {
        throw new Error(
            'This browser/WebView does not support native gzip decompression (DecompressionStream).'
        );
    }
    const ds = new DecompressionStream('gzip');
    const decompressedStream = readableStream.pipeThrough(ds);
    const buffer = await new Response(decompressedStream).arrayBuffer();
    return new Uint8Array(buffer);
}

async function maybeGunzipBytes(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (!isGzipBytes(u8)) {
        return u8;
    }
    return await decompressGzipStream(new Blob([u8]).stream());
}

// Pure-JS SHA-256 fallback (used only when Web Crypto `crypto.subtle` is unavailable, e.g. HTTP LAN)
const SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function sha256HexSync(str) {
    const bytes = new TextEncoder().encode(str);
    const bitLen = bytes.length * 8;
    const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
    const buf = new Uint8Array(paddedLen);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    const dv = new DataView(buf.buffer);
    dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    dv.setUint32(paddedLen - 4, bitLen >>> 0, false);

    let h0 = 0x6a09e667,
        h1 = 0xbb67ae85,
        h2 = 0x3c6ef372,
        h3 = 0xa54ff53a,
        h4 = 0x510e527f,
        h5 = 0x9b05688c,
        h6 = 0x1f83d9ab,
        h7 = 0x5be0cd19;
    const w = new Uint32Array(64);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));

    for (let i = 0; i < paddedLen; i += 64) {
        for (let j = 0; j < 16; j++) w[j] = dv.getUint32(i + j * 4, false);
        for (let j = 16; j < 64; j++) {
            const s0 = rotr(w[j - 15], 7) ^ rotr(w[j - 15], 18) ^ (w[j - 15] >>> 3);
            const s1 = rotr(w[j - 2], 17) ^ rotr(w[j - 2], 19) ^ (w[j - 2] >>> 10);
            w[j] = (w[j - 16] + s0 + w[j - 7] + s1) >>> 0;
        }
        let a = h0,
            b = h1,
            c = h2,
            d = h3,
            e = h4,
            f = h5,
            g = h6,
            h = h7;
        for (let j = 0; j < 64; j++) {
            const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
            const ch = (e & f) ^ (~e & g);
            const t1 = (h + S1 + ch + SHA256_K[j] + w[j]) >>> 0;
            const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const t2 = (S0 + maj) >>> 0;
            h = g;
            g = f;
            f = e;
            e = (d + t1) >>> 0;
            d = c;
            c = b;
            b = a;
            a = (t1 + t2) >>> 0;
        }
        h0 = (h0 + a) >>> 0;
        h1 = (h1 + b) >>> 0;
        h2 = (h2 + c) >>> 0;
        h3 = (h3 + d) >>> 0;
        h4 = (h4 + e) >>> 0;
        h5 = (h5 + f) >>> 0;
        h6 = (h6 + g) >>> 0;
        h7 = (h7 + h) >>> 0;
    }

    return [h0, h1, h2, h3, h4, h5, h6, h7]
        .map((n) => n.toString(16).padStart(8, '0'))
        .join('');
}

/**
 * Computes the canonical 16-char SHA-256 `content_hash`, 1:1 identical to `scripts/build-db.mjs`.
 */
export async function computeSongContentHash(bandName, songName, contents) {
    const cleanedContents = String(contents || '')
        .replace(/\r\n/g, '\n')
        .replace(/[\s\n]+$/, '');
    const rawHashInput = `${String(bandName || '').trim()}|${String(songName || '').trim()}|${cleanedContents}`;

    if (typeof crypto !== 'undefined' && crypto.subtle?.digest) {
        try {
            const encoded = new TextEncoder().encode(rawHashInput);
            const digest = await crypto.subtle.digest('SHA-256', encoded);
            const hex = Array.from(new Uint8Array(digest))
                .map((b) => b.toString(16).padStart(2, '0'))
                .join('');
            return hex.slice(0, 16);
        } catch {}
    }

    return sha256HexSync(rawHashInput).slice(0, 16);
}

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

function upsertSongFieldsIntoDb(targetDb, fields, existingSongId = null) {
    const bandId = getOrCreateBandInDb(targetDb, fields.band_name);
    const ftNames = (fields.featuring_names || [])
        .map((n) => String(n || '').trim())
        .filter(Boolean);
    const searchNorm = normalizeSearchText(
        `${fields.band_name} ${ftNames.join(' ')} ${fields.name} ${fields.album || ''}`
    );

    const colValues = [
        fields.content_hash,
        fields.name,
        bandId,
        fields.origin_id ?? 0,
        fields.has_chords ?? 1,
        searchNorm,
        fields.album ?? null,
        fields.author ?? null,
        fields.bpm ?? null,
        fields.capo ?? null,
        fields.duration ?? null,
        fields.falsetto ?? null,
        fields.highest ?? null,
        fields.init_note ?? null,
        fields.isrc ?? null,
        fields.key ?? null,
        fields.lang ?? null,
        fields.license ?? null,
        fields.musicians ?? null,
        fields.spotify ?? null,
        fields.time_signature ?? null,
        fields.track ?? null,
        fields.tuning ?? null,
        fields.url ?? null,
        fields.writer ?? null,
        fields.youtube ?? null,
        fields.contents ?? '',
    ];

    let songId = existingSongId;
    if (songId) {
        targetDb.run(
            `UPDATE songs SET
                content_hash = ?, name = ?, band_id = ?, origin_id = ?, has_chords = ?,
                search_norm = ?, album = ?, author = ?, bpm = ?, capo = ?, duration = ?,
                falsetto = ?, highest = ?, init_note = ?, isrc = ?, key = ?, lang = ?,
                license = ?, musicians = ?, spotify = ?, time_signature = ?, track = ?,
                tuning = ?, url = ?, writer = ?, youtube = ?, contents = ?
             WHERE id = ?;`,
            [...colValues, songId]
        );
        targetDb.run('DELETE FROM songs_ft_bands WHERE song_id = ?;', [songId]);
    } else {
        targetDb.run(
            `INSERT INTO songs (
                content_hash, name, band_id, origin_id, has_chords, search_norm, album, author, bpm, capo,
                duration, falsetto, highest, init_note, isrc, key, lang, license, musicians,
                spotify, time_signature, track, tuning, url, writer, youtube, contents
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
            colValues
        );
        songId = queryOneRow(targetDb, 'SELECT last_insert_rowid() AS id;')?.id;
    }

    for (const ftName of ftNames) {
        const ftBandId = getOrCreateBandInDb(targetDb, ftName);
        targetDb.run('INSERT INTO songs_ft_bands (song_id, ft_band_id) VALUES (?, ?);', [
            songId,
            ftBandId,
        ]);
    }

    return songId;
}

function pruneOrphanBandsInDb(targetDb) {
    targetDb.run(
        `DELETE FROM bands
         WHERE id NOT IN (SELECT band_id FROM songs)
           AND id NOT IN (SELECT ft_band_id FROM songs_ft_bands);`
    );
}

function finalizeRwLayerUpdate(layerEntry, layerDb, overrideHashes = null) {
    const activeOverrides =
        overrideHashes !== null ? overrideHashes : readOverrideHashes(layerDb);
    layerDb.run(INDEX_SQL);
    layerDb.run(UPDATE_BANDS_HAS_CHORDS_SQL);
    populateDatabaseMeta(layerDb, {
        layerId: layerEntry.id,
        packName: layerEntry.name,
        packType: layerEntry.isPersonal ? 'user_custom' : 'rw_layer',
        overrideHashes: [...activeOverrides],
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
            freshDb,
            new Set()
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

// --- Public RW Song Mutations (Create / Edit / Revert / Delete / Export) ---

export async function getSongEditStatus(songId) {
    if (songId === undefined || songId === null) {
        return { existsInBuiltin: false, hasRwOverride: false, isCustomOnly: false };
    }
    const SQL = await getSqlEngine();
    const db = await initDatabase();
    const songRow = queryOneRow(
        db,
        `SELECT songs.id, songs.content_hash, songs.name, bands.name AS band_name
         FROM songs
         INNER JOIN bands ON songs.band_id = bands.id
         WHERE songs.id = ? LIMIT 1;`,
        [songId]
    );
    if (!songRow) {
        return { existsInBuiltin: false, hasRwOverride: false, isCustomOnly: false };
    }

    let existsInBuiltin = false;
    const defaultBytes = await fetchDefaultDbBytes();
    const builtinDb = new SQL.Database(defaultBytes);
    try {
        const match = findSongIdInLayerDb(builtinDb, {
            name: songRow.name,
            band_name: songRow.band_name,
        });
        existsInBuiltin = Boolean(match);
    } finally {
        builtinDb.close();
    }

    let hasRwOverride = false;
    const stack = await getDatabaseLayerStack();
    for (const layer of stack) {
        if (layer.builtin || !layer.enabled || !layer.bytes) continue;
        const ldb = new SQL.Database(layer.bytes);
        try {
            const overrides = readOverrideHashes(ldb);
            if (songRow.content_hash && overrides.has(songRow.content_hash)) {
                hasRwOverride = true;
                break;
            }
        } finally {
            ldb.close();
        }
    }

    return {
        existsInBuiltin,
        hasRwOverride,
        isCustomOnly: !existsInBuiltin,
    };
}

export async function saveCustomSong(payload) {
    const cleanName = String(payload?.name || '').trim();
    const cleanBand = String(payload?.band_name || '').trim();
    if (!cleanName) throw new Error('Song title cannot be empty.');
    if (!cleanBand) throw new Error('Band / artist name cannot be empty.');

    const cleanContents = String(payload?.contents || '')
        .replace(/\r\n/g, '\n')
        .replace(/[\s\n]+$/, '');

    const contentHash = await computeSongContentHash(cleanBand, cleanName, cleanContents);

    const SQL = await getSqlEngine();
    const db = await initDatabase();

    let stack = await getDatabaseLayerStack();
    const { stack: nextStack, layerIdx, needsFullRebuild } = ensurePersonalLayerInStack(
        SQL,
        stack
    );
    stack = nextStack;

    const editingSongId =
        payload?.songId !== undefined && payload?.songId !== null ? payload.songId : null;
    let prevSongRow = null;
    let prevExistsInBuiltin = false;

    if (editingSongId !== null) {
        prevSongRow = queryOneRow(
            db,
            `SELECT songs.id, songs.content_hash, songs.name, bands.name AS band_name
             FROM songs
             INNER JOIN bands ON songs.band_id = bands.id
             WHERE songs.id = ? LIMIT 1;`,
            [editingSongId]
        );
        if (prevSongRow) {
            const defaultBytes = await fetchDefaultDbBytes();
            const builtinDb = new SQL.Database(defaultBytes);
            try {
                prevExistsInBuiltin = Boolean(
                    findSongIdInLayerDb(builtinDb, {
                        name: prevSongRow.name,
                        band_name: prevSongRow.band_name,
                    })
                );
            } finally {
                builtinDb.close();
            }
        }
    }

    const renamed =
        prevSongRow &&
        (prevSongRow.name.trim().toLowerCase() !== cleanName.toLowerCase() ||
            prevSongRow.band_name.trim().toLowerCase() !== cleanBand.toLowerCase());

    // Forking an Official song under a new title/band leaves the original Official song untouched
    const inPlaceUpdate = Boolean(prevSongRow && (!prevExistsInBuiltin || !renamed));

    const fields = {
        content_hash: contentHash,
        name: cleanName,
        band_name: cleanBand,
        origin_id: 0,
        has_chords: 1,
        album: payload.album?.trim() || null,
        author: payload.author?.trim() || null,
        bpm: payload.bpm ? Number(payload.bpm) : null,
        capo:
            payload.capo !== undefined && payload.capo !== null && payload.capo !== ''
                ? Number(payload.capo)
                : null,
        duration:
            payload.duration !== undefined && payload.duration !== null && payload.duration !== ''
                ? Number(payload.duration)
                : null,
        falsetto: payload.falsetto?.trim() || null,
        highest: payload.highest?.trim() || null,
        init_note: payload.init_note?.trim() || null,
        isrc: payload.isrc?.trim() || null,
        key: payload.key?.trim() || null,
        lang: payload.lang?.trim() || null,
        license: payload.license?.trim() || null,
        musicians: payload.musicians?.trim() || null,
        spotify: payload.spotify?.trim() || null,
        time_signature: payload.time_signature?.trim() || null,
        track: payload.track ? Number(payload.track) : null,
        tuning: payload.tuning?.trim() || null,
        url: payload.url?.trim() || null,
        writer: payload.writer?.trim() || null,
        youtube: payload.youtube?.trim() || null,
        featuring_names: Array.isArray(payload.featuring_names)
            ? payload.featuring_names
            : String(payload.featuring || '')
                  .split(';')
                  .map((s) => s.trim())
                  .filter(Boolean),
        contents: cleanContents,
    };

    const personalEntry = stack[layerIdx];
    const personalDb = ensureSchemaColumns(new SQL.Database(personalEntry.bytes));

    try {
        const overrides = readOverrideHashes(personalDb);
        personalDb.run('BEGIN TRANSACTION;');

        let existingLayerSongId = null;
        if (inPlaceUpdate && prevSongRow) {
            existingLayerSongId = findSongIdInLayerDb(personalDb, {
                content_hash: prevSongRow.content_hash,
                name: prevSongRow.name,
                band_name: prevSongRow.band_name,
            });
            if (prevSongRow.content_hash && prevSongRow.content_hash !== contentHash) {
                overrides.delete(prevSongRow.content_hash);
            }
        }
        if (!existingLayerSongId) {
            existingLayerSongId = findSongIdInLayerDb(personalDb, {
                content_hash: contentHash,
                name: cleanName,
                band_name: cleanBand,
            });
        }

        upsertSongFieldsIntoDb(personalDb, fields, existingLayerSongId);
        overrides.add(contentHash);
        pruneOrphanBandsInDb(personalDb);
        personalDb.run('COMMIT;');

        stack[layerIdx] = finalizeRwLayerUpdate(personalEntry, personalDb, overrides);
    } catch (err) {
        try {
            personalDb.run('ROLLBACK;');
        } catch {}
        throw err;
    } finally {
        personalDb.close();
    }

    let finalLiveSongId = null;
    if (needsFullRebuild) {
        await idbSet(IDB_KEY_STACK, stack);
        const rebuilt = await rebuildMergedDatabase(stack);
        finalLiveSongId = findSongIdInLayerDb(rebuilt, {
            content_hash: contentHash,
            name: cleanName,
            band_name: cleanBand,
        });
    } else {
        db.run('BEGIN TRANSACTION;');
        try {
            const targetLiveId = inPlaceUpdate
                ? prevSongRow.id
                : findSongIdInLayerDb(db, {
                      content_hash: contentHash,
                      name: cleanName,
                      band_name: cleanBand,
                  });
            finalLiveSongId = upsertSongFieldsIntoDb(db, fields, targetLiveId);
            db.run(UPDATE_BANDS_HAS_CHORDS_SQL);
            const liveOverrides = readOverrideHashes(db);
            if (inPlaceUpdate && prevSongRow?.content_hash) {
                liveOverrides.delete(prevSongRow.content_hash);
            }
            liveOverrides.add(contentHash);
            db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?);', [
                'override_hashes',
                JSON.stringify([...liveOverrides]),
            ]);
            db.run('COMMIT;');
        } catch (err) {
            try {
                db.run('ROLLBACK;');
            } catch {}
            throw err;
        }
        await persistStackAndLiveDb(stack, db);
    }

    return {
        id: finalLiveSongId,
        name: cleanName,
        band_name: cleanBand,
        content_hash: contentHash,
        forked: Boolean(editingSongId !== null && !inPlaceUpdate),
    };
}

export async function revertOrDeleteSong(songId) {
    if (songId === undefined || songId === null) {
        return { action: 'none' };
    }
    const SQL = await getSqlEngine();
    const db = await initDatabase();
    const songRow = queryOneRow(
        db,
        `SELECT songs.id, songs.content_hash, songs.name, bands.name AS band_name
         FROM songs
         INNER JOIN bands ON songs.band_id = bands.id
         WHERE songs.id = ? LIMIT 1;`,
        [songId]
    );
    if (!songRow) return { action: 'none' };

    const defaultBytes = await fetchDefaultDbBytes();
    const builtinDb = new SQL.Database(defaultBytes);
    let builtinSongId = null;
    try {
        builtinSongId = findSongIdInLayerDb(builtinDb, {
            name: songRow.name,
            band_name: songRow.band_name,
        });
    } finally {
        builtinDb.close();
    }

    const stack = await getDatabaseLayerStack();
    const nextStack = [...stack];
    let mutated = false;

    for (let i = 0; i < nextStack.length; i++) {
        const layer = nextStack[i];
        if (layer.builtin || !layer.enabled || !layer.bytes) continue;

        const ldb = ensureSchemaColumns(new SQL.Database(layer.bytes));
        try {
            const overrides = readOverrideHashes(ldb);
            const matchedId = findSongIdInLayerDb(ldb, {
                content_hash: songRow.content_hash,
                name: songRow.name,
                band_name: songRow.band_name,
            });
            if (!matchedId && !(songRow.content_hash && overrides.has(songRow.content_hash))) {
                continue;
            }

            ldb.run('BEGIN TRANSACTION;');
            if (songRow.content_hash) {
                overrides.delete(songRow.content_hash);
            }

            if (matchedId) {
                if (builtinSongId) {
                    // Reverting to Official: keep custom playlist links intact by restoring Official copy if referenced
                    const refCount =
                        queryOneRow(
                            ldb,
                            'SELECT COUNT(*) AS c FROM playlists_songs WHERE song_id = ?;',
                            [matchedId]
                        )?.c || 0;
                    if (refCount > 0) {
                        const tmpBuiltin = new SQL.Database(defaultBytes);
                        try {
                            const bSong = queryOneRow(
                                tmpBuiltin,
                                `SELECT songs.*, bands.name AS band_name
                                 FROM songs
                                 INNER JOIN bands ON songs.band_id = bands.id
                                 WHERE songs.id = ? LIMIT 1;`,
                                [builtinSongId]
                            );
                            const ftRows = queryAllRows(
                                tmpBuiltin,
                                `SELECT bands.name
                                 FROM songs_ft_bands
                                 INNER JOIN bands ON songs_ft_bands.ft_band_id = bands.id
                                 WHERE songs_ft_bands.song_id = ?;`,
                                [builtinSongId]
                            );
                            if (bSong) {
                                upsertSongFieldsIntoDb(
                                    ldb,
                                    {
                                        ...bSong,
                                        featuring_names: ftRows.map((r) => r.name),
                                    },
                                    matchedId
                                );
                            }
                        } finally {
                            tmpBuiltin.close();
                        }
                    } else {
                        ldb.run('DELETE FROM songs_ft_bands WHERE song_id = ?;', [matchedId]);
                        ldb.run('DELETE FROM songs WHERE id = ?;', [matchedId]);
                    }
                } else {
                    // Custom-only song: delete cleanly
                    ldb.run('DELETE FROM playlists_songs WHERE song_id = ?;', [matchedId]);
                    ldb.run('DELETE FROM songs_ft_bands WHERE song_id = ?;', [matchedId]);
                    ldb.run('DELETE FROM songs WHERE id = ?;', [matchedId]);
                }
                pruneOrphanBandsInDb(ldb);
            }

            ldb.run('COMMIT;');
            nextStack[i] = finalizeRwLayerUpdate(layer, ldb, overrides);
            mutated = true;
        } catch (err) {
            try {
                ldb.run('ROLLBACK;');
            } catch {}
            console.error('Failed to revert/delete song:', err);
        } finally {
            ldb.close();
        }
    }

    if (mutated) {
        await idbSet(IDB_KEY_STACK, nextStack);
        const rebuilt = await rebuildMergedDatabase(nextStack);
        if (builtinSongId) {
            const restoredId = findSongIdInLayerDb(rebuilt, {
                name: songRow.name,
                band_name: songRow.band_name,
            });
            return { action: 'reverted', songId: restoredId };
        }
        return { action: 'deleted', songId: null };
    }

    return { action: 'none' };
}

/**
 * Exports a single song (plus its bands and override_hashes tag) into a tiny,
 * self-contained `.db` file ready to share via Telegram / Android Share Sheet.
 */
export async function exportSongToDb(songId) {
    const SQL = await getSqlEngine();
    const srcDb = await initDatabase();

    const s = queryOneRow(
        srcDb,
        `SELECT songs.*, bands.name AS primary_band_name
         FROM songs
         INNER JOIN bands ON songs.band_id = bands.id
         WHERE songs.id = ? LIMIT 1;`,
        [songId]
    );
    if (!s) {
        throw new Error('Song not found.');
    }

    const outDb = new SQL.Database();
    try {
        outDb.run(SCHEMA_SQL);
        outDb.run('BEGIN TRANSACTION;');
        copySongRowIntoLayerDb(srcDb, outDb, s.id);

        outDb.run(INDEX_SQL);
        outDb.run(UPDATE_BANDS_HAS_CHORDS_SQL);
        populateDatabaseMeta(outDb, {
            layerId: `song-${normalizeSearchText(`${s.primary_band_name}-${s.name}`).replace(/\s+/g, '-') || 'export'}`,
            packName: `${s.primary_band_name} - ${s.name}`,
            packType: 'song_patch',
            overrideHashes: s.content_hash ? [s.content_hash] : [],
        });
        outDb.run('COMMIT;');

        return {
            bytes: outDb.export(),
            songName: s.name,
            bandName: s.primary_band_name,
        };
    } finally {
        outDb.close();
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
        `SELECT songs.id, songs.content_hash
         FROM playlists_songs
         INNER JOIN songs ON playlists_songs.song_id = songs.id
         WHERE playlists_songs.playlist_id = ?
         ORDER BY playlists_songs.id ASC;`,
        [plRow.id]
    );

    const liveOverrides = readOverrideHashes(srcDb);
    const exportedOverrides = songs
        .map((s) => s.content_hash)
        .filter((h) => h && liveOverrides.has(h));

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
            overrideHashes: exportedOverrides,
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
    const candidates = ['/songs.db.gz', '/songs.db'];
    let lastError = null;
    for (const url of candidates) {
        try {
            const response = await fetch(url);
            if (!response.ok) {
                lastError = new Error(`Failed to load ${url}: ${response.statusText}`);
                continue;
            }
            const buffer = await response.arrayBuffer();
            const rawBytes = await maybeGunzipBytes(new Uint8Array(buffer));
            if (!isSqliteBytes(rawBytes)) {
                lastError = new Error(`${url} did not return a valid SQLite database`);
                continue;
            }
            cachedDefaultBytes = rawBytes;
            return cachedDefaultBytes;
        } catch (err) {
            lastError = err;
        }
    }
    throw lastError || new Error('Failed to load built-in database (/songs.db.gz or /songs.db)');
}

function hasCurrentSchemaVersion(db) {
    if (!db) return false;
    try {
        const stmt = db.prepare("SELECT value FROM meta WHERE key = 'schema_version';");
        const isCurrent = stmt.step() && stmt.getAsObject().value === DB_SCHEMA_VERSION;
        stmt.free();
        return isCurrent;
    } catch {
        return false;
    }
}

function ensureSchemaColumns(db) {
    if (!db) return db;
    if (hasCurrentSchemaVersion(db)) {
        return db;
    }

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
        const rawBytes = await maybeGunzipBytes(customUint8Array);
        if (dbInstance) {
            dbInstance.close();
        }
        dbInstance = ensureSchemaColumns(new SQL.Database(rawBytes));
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
    const rawBytes = await maybeGunzipBytes(bytes);
    if (!isSqliteBytes(rawBytes)) {
        throw new Error(`"${fileName}" is not a valid SQLite database file.`);
    }

    const normalizedName = String(fileName || 'shared-pack.db').replace(/\.gz$/i, '');
    const SQL = await getSqlEngine();
    const testDb = new SQL.Database(rawBytes);
    let stats;
    let playlistNames;
    let upgradedBytes;
    try {
        const alreadyCurrent = hasCurrentSchemaVersion(testDb);
        if (!alreadyCurrent) {
            ensureSchemaColumns(testDb);
        }
        stats = inspectDatabase(testDb, normalizedName);
        playlistNames = getDbPlaylistNames(testDb);
        upgradedBytes = alreadyCurrent ? rawBytes : testDb.export();
    } finally {
        testDb.close();
    }

    const stack = await getDatabaseLayerStack();
    const existingIdx = stack.findIndex(
        (l) => !l.builtin && l.name.replace(/\.gz$/i, '') === normalizedName
    );

    const layerEntry = {
        id:
            existingIdx !== -1
                ? stack[existingIdx].id
                : `layer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: normalizedName,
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
    const headBuf = await file.slice(0, 2).arrayBuffer();
    const head = new Uint8Array(headBuf);
    let bytes;
    if (isGzipBytes(head) && typeof file.stream === 'function') {
        bytes = await decompressGzipStream(file.stream());
    } else {
        const buffer = await file.arrayBuffer();
        bytes = await maybeGunzipBytes(new Uint8Array(buffer));
    }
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
