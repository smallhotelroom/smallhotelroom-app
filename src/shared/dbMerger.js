/**
 * @file src/shared/dbMerger.js
 * @version 1.17.0
 */
import { hasCrawlerSongAndChords } from './crawlerTransposer.js';

export const __version__ = '1.17.0';

export const DB_SCHEMA_VERSION = '5';

const PRIORITY_PLAYLIST_ORDER = ['small hotel room', 'cancionesdejuan'];

function getPlaylistPriorityIndex(nameOrNorm) {
    const norm = normalizeSearchText(nameOrNorm);
    const idx = PRIORITY_PLAYLIST_ORDER.indexOf(norm);
    return idx === -1 ? PRIORITY_PLAYLIST_ORDER.length : idx;
}

/**
 * Strips diacritics/accents (e.g. "Leãozinho" -> "leaozinho", "Español" -> "espanol"),
 * removes apostrophes ("Don't" -> "dont"), and normalizes whitespace to lowercase
 * for instant accent- and apostrophe-insensitive multi-token search.
 */
export function normalizeSearchText(str) {
    return String(str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/['’‘`ʼ\u2018\u2019\u201B\u2032]/g, '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Splits a user's search query into normalized diacritic-free, apostrophe-free tokens.
 */
export function tokenizeSearchQuery(queryStr) {
    const norm = normalizeSearchText(queryStr);
    return norm ? norm.split(' ').filter(Boolean) : [];
}

const NOTE_BASE_PC = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

function parseKeyToMajorPitchClass(rawVal) {
    const str = String(rawVal || '').trim();
    const match = str.match(/^([a-g])([#b]?)(m|min|minor|maj|major)?$/i);
    if (!match) return null;

    let pc = NOTE_BASE_PC[match[1].toLowerCase()];
    if (match[2] === '#') pc += 1;
    else if (match[2] === 'b') pc -= 1;

    const qual = (match[3] || '').toLowerCase();
    if (qual === 'm' || qual === 'min' || qual === 'minor') {
        pc += 3;
    }

    return ((pc % 12) + 12) % 12;
}

const SONG_KEY_MAJOR_PC_SQL = `CASE LOWER(TRIM(COALESCE(songs.key, '')))
    WHEN 'c' THEN 0 WHEN 'cmaj' THEN 0 WHEN 'b#' THEN 0 WHEN 'am' THEN 0 WHEN 'amin' THEN 0
    WHEN 'c#' THEN 1 WHEN 'db' THEN 1 WHEN 'c#maj' THEN 1 WHEN 'dbmaj' THEN 1 WHEN 'a#m' THEN 1 WHEN 'bbm' THEN 1 WHEN 'a#min' THEN 1 WHEN 'bbmin' THEN 1
    WHEN 'd' THEN 2 WHEN 'dmaj' THEN 2 WHEN 'bm' THEN 2 WHEN 'cbm' THEN 2 WHEN 'bmin' THEN 2
    WHEN 'd#' THEN 3 WHEN 'eb' THEN 3 WHEN 'd#maj' THEN 3 WHEN 'ebmaj' THEN 3 WHEN 'cm' THEN 3 WHEN 'b#m' THEN 3 WHEN 'cmin' THEN 3
    WHEN 'e' THEN 4 WHEN 'fb' THEN 4 WHEN 'emaj' THEN 4 WHEN 'c#m' THEN 4 WHEN 'dbm' THEN 4 WHEN 'c#min' THEN 4 WHEN 'dbmin' THEN 4
    WHEN 'f' THEN 5 WHEN 'e#' THEN 5 WHEN 'fmaj' THEN 5 WHEN 'dm' THEN 5 WHEN 'dmin' THEN 5
    WHEN 'f#' THEN 6 WHEN 'gb' THEN 6 WHEN 'f#maj' THEN 6 WHEN 'gbmaj' THEN 6 WHEN 'd#m' THEN 6 WHEN 'ebm' THEN 6 WHEN 'd#min' THEN 6 WHEN 'ebmin' THEN 6
    WHEN 'g' THEN 7 WHEN 'gmaj' THEN 7 WHEN 'em' THEN 7 WHEN 'fbm' THEN 7 WHEN 'emin' THEN 7
    WHEN 'g#' THEN 8 WHEN 'ab' THEN 8 WHEN 'g#maj' THEN 8 WHEN 'abmaj' THEN 8 WHEN 'fm' THEN 8 WHEN 'e#m' THEN 8 WHEN 'fmin' THEN 8
    WHEN 'a' THEN 9 WHEN 'amaj' THEN 9 WHEN 'f#m' THEN 9 WHEN 'gbm' THEN 9 WHEN 'f#min' THEN 9 WHEN 'gbmin' THEN 9
    WHEN 'a#' THEN 10 WHEN 'bb' THEN 10 WHEN 'a#maj' THEN 10 WHEN 'bbmaj' THEN 10 WHEN 'gm' THEN 10 WHEN 'gmin' THEN 10
    WHEN 'b' THEN 11 WHEN 'cb' THEN 11 WHEN 'bmaj' THEN 11 WHEN 'g#m' THEN 11 WHEN 'abm' THEN 11 WHEN 'g#min' THEN 11 WHEN 'abmin' THEN 11
    ELSE NULL
END`;

const CONCERT_KEY_PC_SQL = `((((${SONG_KEY_MAJOR_PC_SQL}) + COALESCE(songs.capo, 0)) % 12) + 12) % 12`;

function parseDorkDurationToSec(rawStr) {
    const str = String(rawStr || '').trim();
    if (!str) return null;
    if (/^\d+$/.test(str)) return parseInt(str, 10);
    const parts = str.split(':');
    if (parts.length === 2 && /^\d+$/.test(parts[0]) && /^\d{1,2}$/.test(parts[1])) {
        return parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10);
    }
    if (
        parts.length === 3 &&
        /^\d+$/.test(parts[0]) &&
        /^\d{1,2}$/.test(parts[1]) &&
        /^\d{1,2}$/.test(parts[2])
    ) {
        return (
            parseInt(parts[0], 10) * 3600 +
            parseInt(parts[1], 10) * 60 +
            parseInt(parts[2], 10)
        );
    }
    return null;
}

function buildNumericFilterSql(columnSql, rawVal, parseNum, negated) {
    const val = String(rawVal || '').trim();
    if (!val) return null;

    const rangeMatch = val.match(/^([0-9:]+)-([0-9:]+)$/);
    if (rangeMatch) {
        const lo = parseNum(rangeMatch[1]);
        const hi = parseNum(rangeMatch[2]);
        if (lo !== null && hi !== null) {
            const minV = Math.min(lo, hi);
            const maxV = Math.max(lo, hi);
            return negated
                ? {
                      sql: `(${columnSql} IS NULL OR ${columnSql} < ? OR ${columnSql} > ?)`,
                      params: [minV, maxV],
                  }
                : {
                      sql: `(${columnSql} >= ? AND ${columnSql} <= ?)`,
                      params: [minV, maxV],
                  };
        }
    }

    const cmpMatch = val.match(/^(>=|<=|>|<|=)?([0-9:]+)$/);
    if (cmpMatch) {
        const op = cmpMatch[1] || '=';
        const num = parseNum(cmpMatch[2]);
        if (num !== null) {
            return negated
                ? {
                      sql: `(${columnSql} IS NULL OR NOT (${columnSql} ${op} ?))`,
                      params: [num],
                  }
                : {
                      sql: `(${columnSql} ${op} ?)`,
                      params: [num],
                  };
        }
    }

    return null;
}

function parseSearchDorkTokens(rawQuery) {
    const prepped = String(rawQuery || '')
        .trim()
        .replace(/(^|\s)(-?[a-zA-Z_]+):[ \t]+(?=\S)/g, '$1$2:');

    const tokens = [];
    const regex = /(-?[a-zA-Z_]+:"[^"]*"|-?"[^"]*"|\S+)/g;
    let match;
    while ((match = regex.exec(prepped)) !== null) {
        tokens.push(match[1]);
    }
    return tokens;
}

export function buildMultiTokenSearchClause(
    rawQuery,
    normColumn = 'songs.search_norm',
    includeLyrics = false
) {
    const rawTokens = parseSearchDorkTokens(rawQuery);
    if (rawTokens.length === 0) {
        return { sqlCondition: '', params: [] };
    }

    const isSongsSearch = normColumn.startsWith('songs.');
    const clauses = [];
    const params = [];

    const pushTextClause = (rawWord, negated, forceLyrics = false) => {
        const cleaned = rawWord.replace(/^"|"$/g, '');
        const norm = normalizeSearchText(cleaned);
        const rawLower = cleaned.toLowerCase().trim();
        if (!norm && !rawLower) return;

        const normLike = `%${norm}%`;
        const rawLike = `%${rawLower || norm}%`;

        if (isSongsSearch && (forceLyrics || includeLyrics)) {
            const expr = forceLyrics
                ? `(REPLACE(LOWER(COALESCE(songs.contents, '')), '''', '') LIKE ? OR LOWER(COALESCE(songs.contents, '')) LIKE ?)`
                : `(${normColumn} LIKE ? OR REPLACE(LOWER(COALESCE(songs.contents, '')), '''', '') LIKE ? OR LOWER(COALESCE(songs.contents, '')) LIKE ?)`;
            clauses.push(negated ? `NOT ${expr}` : expr);
            if (forceLyrics) {
                params.push(normLike, rawLike);
            } else {
                params.push(normLike, normLike, rawLike);
            }
        } else {
            clauses.push(
                negated ? `COALESCE(${normColumn}, '') NOT LIKE ?` : `(${normColumn} LIKE ?)`
            );
            params.push(normLike);
        }
    };

    for (const rawTok of rawTokens) {
        const negated = rawTok.startsWith('-') && rawTok.length > 1;
        const body = negated ? rawTok.slice(1) : rawTok;
        const bodyLower = body.toLowerCase();

        if (isSongsSearch && !body.includes(':')) {
            if (bodyLower === 'capo') {
                clauses.push(
                    negated ? '(COALESCE(songs.capo, 0) <= 0)' : '(COALESCE(songs.capo, 0) > 0)'
                );
                continue;
            }
            if (bodyLower === 'drop') {
                clauses.push(
                    negated ? '(COALESCE(songs.capo, 0) >= 0)' : '(COALESCE(songs.capo, 0) < 0)'
                );
                continue;
            }
            if (bodyLower === 'tuning') {
                clauses.push(
                    negated
                        ? "(songs.tuning IS NULL OR TRIM(songs.tuning) = '')"
                        : "(songs.tuning IS NOT NULL AND TRIM(songs.tuning) != '')"
                );
                continue;
            }
        }

        const colonIdx = body.indexOf(':');
        if (isSongsSearch && colonIdx > 0) {
            const key = body.slice(0, colonIdx).toLowerCase();
            const rawVal = body.slice(colonIdx + 1).replace(/^"|"$/g, '').trim();

            if (!rawVal) {
                continue;
            }

            if (key === 'lyrics' || key === 'lyric' || key === 'l') {
                pushTextClause(rawVal, negated, true);
                continue;
            }

            if (key === 'key') {
                const targetPc = parseKeyToMajorPitchClass(rawVal);
                if (targetPc !== null) {
                    clauses.push(
                        negated
                            ? `(${CONCERT_KEY_PC_SQL} IS NULL OR ${CONCERT_KEY_PC_SQL} != ?)`
                            : `(${CONCERT_KEY_PC_SQL} = ?)`
                    );
                    params.push(targetPc);
                } else {
                    clauses.push(
                        negated
                            ? "(songs.key IS NULL OR LOWER(TRIM(songs.key)) != LOWER(?))"
                            : "(LOWER(TRIM(COALESCE(songs.key, ''))) = LOWER(?))"
                    );
                    params.push(rawVal);
                }
                continue;
            }

            if (key === 'capo') {
                const filter = buildNumericFilterSql(
                    'songs.capo',
                    rawVal,
                    (s) => (/^\d+$/.test(s) ? parseInt(s, 10) : null),
                    negated
                );
                if (filter) {
                    clauses.push(filter.sql);
                    params.push(...filter.params);
                    continue;
                }
            }

            if (key === 'drop') {
                const filter = buildNumericFilterSql(
                    '(-songs.capo)',
                    rawVal,
                    (s) => (/^\d+$/.test(s) ? parseInt(s, 10) : null),
                    negated
                );
                if (filter) {
                    clauses.push(filter.sql);
                    params.push(...filter.params);
                    continue;
                }
            }

            if (key === 'bpm') {
                const filter = buildNumericFilterSql(
                    'songs.bpm',
                    rawVal,
                    (s) => (/^\d+$/.test(s) ? parseInt(s, 10) : null),
                    negated
                );
                if (filter) {
                    clauses.push(filter.sql);
                    params.push(...filter.params);
                    continue;
                }
            }

            if (key === 'duration' || key === 'dur') {
                const filter = buildNumericFilterSql(
                    'songs.duration',
                    rawVal,
                    parseDorkDurationToSec,
                    negated
                );
                if (filter) {
                    clauses.push(filter.sql);
                    params.push(...filter.params);
                    continue;
                }
            }

            if (key === 'tuning') {
                const likeVal = `%${rawVal.toLowerCase()}%`;
                clauses.push(
                    negated
                        ? "(songs.tuning IS NULL OR LOWER(songs.tuning) NOT LIKE ?)"
                        : "(LOWER(COALESCE(songs.tuning, '')) LIKE ?)"
                );
                params.push(likeVal);
                continue;
            }

            if (key === 'lang') {
                const likeVal = `%${rawVal.toLowerCase()}%`;
                clauses.push(
                    negated
                        ? "(songs.lang IS NULL OR LOWER(songs.lang) NOT LIKE ?)"
                        : "(LOWER(COALESCE(songs.lang, '')) LIKE ?)"
                );
                params.push(likeVal);
                continue;
            }

            if (key === 'time' || key === 'sig') {
                clauses.push(
                    negated
                        ? "(songs.time_signature IS NULL OR LOWER(TRIM(songs.time_signature)) != LOWER(?))"
                        : "(LOWER(TRIM(COALESCE(songs.time_signature, ''))) = LOWER(?))"
                );
                params.push(rawVal);
                continue;
            }

            if (key === 'album' || key === 'author' || key === 'writer') {
                const likeVal = `%${rawVal.toLowerCase()}%`;
                clauses.push(
                    negated
                        ? `(songs.${key} IS NULL OR LOWER(songs.${key}) NOT LIKE ?)`
                        : `(LOWER(COALESCE(songs.${key}, '')) LIKE ?)`
                );
                params.push(likeVal);
                continue;
            }

            if (key === 'has') {
                const target = rawVal.toLowerCase();
                const presenceMap = {
                    spotify: "(songs.spotify IS NOT NULL AND TRIM(songs.spotify) != '')",
                    youtube: "(songs.youtube IS NOT NULL AND TRIM(songs.youtube) != '')",
                    chords: '(COALESCE(songs.has_chords, 0) = 1)',
                    tuning: "(songs.tuning IS NOT NULL AND TRIM(songs.tuning) != '')",
                    capo: '(COALESCE(songs.capo, 0) > 0)',
                    drop: '(COALESCE(songs.capo, 0) < 0)',
                    bpm: '(songs.bpm IS NOT NULL AND songs.bpm > 0)',
                    duration: '(songs.duration IS NOT NULL AND songs.duration > 0)',
                    key: "(songs.key IS NOT NULL AND TRIM(songs.key) != '')",
                };
                if (presenceMap[target]) {
                    clauses.push(
                        negated ? `(NOT ${presenceMap[target]})` : presenceMap[target]
                    );
                    continue;
                }
            }
        }

        pushTextClause(body, negated, false);
    }

    return {
        sqlCondition: clauses.join(' AND '),
        params,
    };
}

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT
);
CREATE TABLE IF NOT EXISTS bands (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    has_chords INTEGER NOT NULL DEFAULT 1,
    search_norm TEXT
);
CREATE TABLE IF NOT EXISTS playlists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    search_norm TEXT
);
CREATE TABLE IF NOT EXISTS playlist_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    playlist_name TEXT NOT NULL,
    match_pattern TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS songs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    content_hash TEXT,
    name TEXT NOT NULL,
    band_id INTEGER NOT NULL,
    origin_id INTEGER NOT NULL,
    has_chords INTEGER NOT NULL DEFAULT 1,
    search_norm TEXT,
    album TEXT,
    author TEXT,
    bpm INTEGER,
    capo INTEGER,
    duration INTEGER,
    falsetto TEXT,
    highest TEXT,
    init_note TEXT,
    isrc TEXT,
    key TEXT,
    lang TEXT,
    license TEXT,
    musicians TEXT,
    spotify TEXT,
    time_signature TEXT,
    track INTEGER,
    tuning TEXT,
    url TEXT,
    writer TEXT,
    youtube TEXT,
    contents TEXT,
    FOREIGN KEY (band_id) REFERENCES bands (id)
);
CREATE TABLE IF NOT EXISTS songs_ft_bands (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    song_id INTEGER NOT NULL,
    ft_band_id INTEGER NOT NULL,
    FOREIGN KEY (song_id) REFERENCES songs (id),
    FOREIGN KEY (ft_band_id) REFERENCES bands (id)
);
CREATE TABLE IF NOT EXISTS playlists_songs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    playlist_id INTEGER NOT NULL,
    song_id INTEGER NOT NULL,
    FOREIGN KEY (playlist_id) REFERENCES playlists (id),
    FOREIGN KEY (song_id) REFERENCES songs (id)
);
`;

export const INDEX_SQL = `
CREATE INDEX IF NOT EXISTS idx_bands_name ON bands (name);
CREATE INDEX IF NOT EXISTS idx_bands_has_chords ON bands (has_chords);
CREATE INDEX IF NOT EXISTS idx_bands_search_norm ON bands (search_norm);
CREATE INDEX IF NOT EXISTS idx_playlists_name ON playlists (name);
CREATE INDEX IF NOT EXISTS idx_playlists_search_norm ON playlists (search_norm);
CREATE INDEX IF NOT EXISTS idx_songs_name ON songs (name);
CREATE INDEX IF NOT EXISTS idx_songs_band_id ON songs (band_id);
CREATE INDEX IF NOT EXISTS idx_songs_hash ON songs (content_hash);
CREATE INDEX IF NOT EXISTS idx_songs_has_chords ON songs (has_chords);
CREATE INDEX IF NOT EXISTS idx_songs_search_norm ON songs (search_norm);
CREATE INDEX IF NOT EXISTS idx_playlists_songs_playlist_id ON playlists_songs (playlist_id);
CREATE INDEX IF NOT EXISTS idx_playlists_songs_song_id ON playlists_songs (song_id);
CREATE INDEX IF NOT EXISTS idx_songs_ft_bands_song_id ON songs_ft_bands (song_id);
CREATE INDEX IF NOT EXISTS idx_songs_ft_bands_ft_band_id ON songs_ft_bands (ft_band_id);
`;

export const UPDATE_BANDS_HAS_CHORDS_SQL = `
UPDATE bands SET has_chords = CASE
    WHEN id IN (SELECT band_id FROM songs WHERE has_chords = 1)
      OR id IN (
          SELECT songs_ft_bands.ft_band_id
          FROM songs_ft_bands
          INNER JOIN songs ON songs_ft_bands.song_id = songs.id
          WHERE songs.has_chords = 1
      )
    THEN 1
    ELSE 0
END;
`;

function queryObjects(db, sql, params = []) {
    const stmt = db.prepare(sql);
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) {
        rows.push(stmt.getAsObject());
    }
    stmt.free();
    return rows;
}

function execPrepared(stmt, params) {
    stmt.bind(params);
    stmt.step();
    stmt.reset();
}

function normalizeTextKey(str) {
    return (str || '').trim().toLowerCase();
}

export function wildcardToRegExp(pattern) {
    const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp(`^${escaped}$`, 'i');
}

export function readOverrideHashes(db) {
    const result = new Set();
    if (!db) return result;
    try {
        const rows = queryObjects(
            db,
            "SELECT value FROM meta WHERE key = 'override_hashes' LIMIT 1;"
        );
        if (rows.length > 0 && rows[0].value) {
            const parsed = JSON.parse(rows[0].value);
            if (Array.isArray(parsed)) {
                for (const h of parsed) {
                    if (typeof h === 'string' && h.trim()) {
                        result.add(h.trim());
                    }
                }
            }
        }
    } catch {}
    return result;
}

export function sortPlaylistsAndSongsAlphabetically(db) {
    const playlists = queryObjects(db, 'SELECT id, name, search_norm FROM playlists;');
    if (playlists.length === 0) {
        return;
    }

    playlists.sort((a, b) => {
        const pa = getPlaylistPriorityIndex(a.search_norm || a.name);
        const pb = getPlaylistPriorityIndex(b.search_norm || b.name);
        if (pa !== pb) return pa - pb;

        const na = normalizeSearchText(a.search_norm || a.name);
        const nb = normalizeSearchText(b.search_norm || b.name);
        if (na !== nb) return na.localeCompare(nb);
        return String(a.name || '').localeCompare(String(b.name || ''));
    });

    const rels = queryObjects(
        db,
        `SELECT
            ps.playlist_id AS playlist_id,
            ps.song_id AS song_id,
            b.name AS band_name,
            s.name AS song_name
         FROM playlists_songs ps
         INNER JOIN songs s ON ps.song_id = s.id
         INNER JOIN bands b ON s.band_id = b.id;`
    );

    db.run('DELETE FROM playlists_songs;');
    db.run('DELETE FROM playlists;');
    try {
        db.run("DELETE FROM sqlite_sequence WHERE name IN ('playlists', 'playlists_songs');");
    } catch {}

    const oldToNewPlaylistId = new Map();
    for (const pl of playlists) {
        db.run('INSERT INTO playlists (name, search_norm) VALUES (?, ?);', [
            pl.name,
            pl.search_norm || normalizeSearchText(pl.name),
        ]);
        const newId = queryObjects(db, 'SELECT last_insert_rowid() AS id;')[0].id;
        oldToNewPlaylistId.set(pl.id, newId);
    }

    const mappedRels = [];
    for (const r of rels) {
        const newPlId = oldToNewPlaylistId.get(r.playlist_id);
        if (newPlId === undefined) continue;
        mappedRels.push({
            playlist_id: newPlId,
            song_id: r.song_id,
            band_norm: normalizeSearchText(r.band_name),
            song_norm: normalizeSearchText(r.song_name),
            band_name: String(r.band_name || ''),
            song_name: String(r.song_name || ''),
        });
    }

    mappedRels.sort((a, b) => {
        if (a.playlist_id !== b.playlist_id) return a.playlist_id - b.playlist_id;
        if (a.band_norm !== b.band_norm) return a.band_norm.localeCompare(b.band_norm);
        if (a.song_norm !== b.song_norm) return a.song_norm.localeCompare(b.song_norm);
        if (a.band_name !== b.band_name) return a.band_name.localeCompare(b.band_name);
        return a.song_name.localeCompare(b.song_name);
    });

    const seen = new Set();
    const insertPlSongStmt = db.prepare(
        'INSERT INTO playlists_songs (playlist_id, song_id) VALUES (?, ?);'
    );
    try {
        for (const r of mappedRels) {
            const key = `${r.playlist_id}:${r.song_id}`;
            if (seen.has(key)) continue;
            seen.add(key);
            execPrepared(insertPlSongStmt, [r.playlist_id, r.song_id]);
        }
    } finally {
        insertPlSongStmt.free();
    }
}

export function populateDatabaseMeta(
    db,
    {
        layerId = 'custom',
        packName = null,
        gitCommit = null,
        generatedAt = new Date().toISOString(),
        packType = null,
        overrideHashes = null,
    } = {}
) {
    const songCount = queryObjects(db, 'SELECT COUNT(*) AS c FROM songs;')[0]?.c || 0;
    const chordSongCount =
        queryObjects(db, 'SELECT COUNT(*) AS c FROM songs WHERE has_chords = 1;')[0]?.c || 0;
    const bandCount = queryObjects(db, 'SELECT COUNT(*) AS c FROM bands;')[0]?.c || 0;
    const chordBandCount =
        queryObjects(db, 'SELECT COUNT(*) AS c FROM bands WHERE has_chords = 1;')[0]?.c || 0;

    const entries = [
        ['schema_version', DB_SCHEMA_VERSION],
        ['layer_id', layerId],
        ['pack_name', packName || layerId],
        ['generated_at', generatedAt],
        ['song_count', String(songCount)],
        ['chord_song_count', String(chordSongCount)],
        ['band_count', String(bandCount)],
        ['chord_band_count', String(chordBandCount)],
    ];
    if (gitCommit) {
        entries.push(['git_commit', gitCommit]);
    }
    if (packType) {
        entries.push(['pack_type', packType]);
    }

    for (const [k, v] of entries) {
        db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?);', [k, String(v)]);
    }

    if (overrideHashes !== null) {
        const arr = Array.from(new Set(overrideHashes)).filter(Boolean);
        if (arr.length > 0) {
            db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?);', [
                'override_hashes',
                JSON.stringify(arr),
            ]);
        } else {
            db.run("DELETE FROM meta WHERE key = 'override_hashes';");
        }
    }
}

export function inspectDatabase(db, fallbackName = 'custom') {
    const metaMap = {};
    try {
        const metaRows = queryObjects(db, 'SELECT key, value FROM meta;');
        for (const r of metaRows) {
            if (r.key) {
                metaMap[r.key] = r.value;
            }
        }
    } catch {}

    const layerId = metaMap.layer_id || fallbackName;
    const packName = metaMap.pack_name || layerId;
    const schemaVersion = metaMap.schema_version || '1';
    const generatedAt = metaMap.generated_at || null;
    const gitCommit = metaMap.git_commit || null;
    const packType = metaMap.pack_type || null;

    let songCount = metaMap.song_count !== undefined ? Number(metaMap.song_count) : null;
    let chordSongCount =
        metaMap.chord_song_count !== undefined ? Number(metaMap.chord_song_count) : null;
    let bandCount = metaMap.band_count !== undefined ? Number(metaMap.band_count) : null;
    let chordBandCount =
        metaMap.chord_band_count !== undefined ? Number(metaMap.chord_band_count) : null;

    if (songCount === null || bandCount === null) {
        try {
            songCount = queryObjects(db, 'SELECT COUNT(*) AS c FROM songs;')[0]?.c || 0;
            bandCount = queryObjects(db, 'SELECT COUNT(*) AS c FROM bands;')[0]?.c || 0;
        } catch {
            songCount = 0;
            bandCount = 0;
        }
    }
    if (chordSongCount === null) {
        chordSongCount = songCount;
    }
    if (chordBandCount === null) {
        chordBandCount = bandCount;
    }

    return {
        layerId,
        packName,
        schemaVersion,
        generatedAt,
        gitCommit,
        packType,
        songCount,
        chordSongCount,
        bandCount,
        chordBandCount,
    };
}

export function mergeDatabasesInPriorityOrder(
    SQL,
    sourceDbs,
    mergedId = 'merged',
    { applyRules = false, sortAlphabetically = false } = {}
) {
    const outDb = new SQL.Database();
    outDb.run(SCHEMA_SQL);

    const bandNameToId = new Map();
    const playlistNameToId = new Map();
    const songKeyToNewSongId = new Map();
    const songKeyIsOverride = new Map();
    const contentHashToNewSongId = new Map();
    const mergedOverrideHashes = new Set();
    const seenPlaylistSongs = new Set();
    const collectedRules = [];
    const seenRules = new Set();

    let nextBandId = 1;
    let nextPlaylistId = 1;
    let nextSongId = 1;

    const insertBandStmt = outDb.prepare(
        'INSERT INTO bands (id, name, has_chords, search_norm) VALUES (?, ?, 1, ?);'
    );
    const insertPlaylistStmt = outDb.prepare(
        'INSERT INTO playlists (id, name, search_norm) VALUES (?, ?, ?);'
    );
    const insertPlSongStmt = outDb.prepare(
        'INSERT INTO playlists_songs (playlist_id, song_id) VALUES (?, ?);'
    );
    const insertSongStmt = outDb.prepare(
        `INSERT INTO songs (
            id, content_hash, name, band_id, origin_id, has_chords, search_norm, album, author, bpm, capo,
            duration, falsetto, highest, init_note, isrc, key, lang, license, musicians,
            spotify, time_signature, track, tuning, url, writer, youtube, contents
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
    );
    const updateSongStmt = outDb.prepare(
        `UPDATE songs SET
            content_hash = ?, name = ?, band_id = ?, origin_id = ?, has_chords = ?,
            search_norm = ?, album = ?, author = ?, bpm = ?, capo = ?, duration = ?,
            falsetto = ?, highest = ?, init_note = ?, isrc = ?, key = ?, lang = ?,
            license = ?, musicians = ?, spotify = ?, time_signature = ?, track = ?,
            tuning = ?, url = ?, writer = ?, youtube = ?, contents = ?
         WHERE id = ?;`
    );
    const deleteFtBandsStmt = outDb.prepare(
        'DELETE FROM songs_ft_bands WHERE song_id = ?;'
    );
    const insertFtBandStmt = outDb.prepare(
        'INSERT INTO songs_ft_bands (song_id, ft_band_id) VALUES (?, ?);'
    );

    const getOrCreateBandId = (name) => {
        const clean = (name || '').trim();
        const key = normalizeTextKey(clean);
        if (bandNameToId.has(key)) {
            return bandNameToId.get(key);
        }
        const newId = nextBandId++;
        execPrepared(insertBandStmt, [newId, clean, normalizeSearchText(clean)]);
        bandNameToId.set(key, newId);
        return newId;
    };

    const getOrCreatePlaylistId = (name) => {
        const clean = (name || '').trim();
        const key = normalizeTextKey(clean);
        if (playlistNameToId.has(key)) {
            return playlistNameToId.get(key);
        }
        const newId = nextPlaylistId++;
        execPrepared(insertPlaylistStmt, [newId, clean, normalizeSearchText(clean)]);
        playlistNameToId.set(key, newId);
        return newId;
    };

    const addSongToPlaylist = (playlistId, songId) => {
        const relKey = `${playlistId}:${songId}`;
        if (seenPlaylistSongs.has(relKey)) {
            return;
        }
        seenPlaylistSongs.add(relKey);
        execPrepared(insertPlSongStmt, [playlistId, songId]);
    };

    outDb.run('BEGIN TRANSACTION;');

    try {
        for (const srcDb of sourceDbs) {
            const srcOverrideHashes = readOverrideHashes(srcDb);

            if (applyRules) {
                try {
                    const rules = queryObjects(
                        srcDb,
                        'SELECT playlist_name, match_pattern FROM playlist_rules;'
                    );
                    for (const r of rules) {
                        const rk = `${normalizeTextKey(r.playlist_name)}|${r.match_pattern}`;
                        if (!seenRules.has(rk)) {
                            seenRules.add(rk);
                            collectedRules.push(r);
                            outDb.run(
                                'INSERT INTO playlist_rules (playlist_name, match_pattern) VALUES (?, ?);',
                                [r.playlist_name, r.match_pattern]
                            );
                        }
                    }
                } catch {}
            }

            const srcPlaylists = queryObjects(
                srcDb,
                'SELECT id, name FROM playlists ORDER BY id ASC;'
            );
            const srcPlaylistIdToName = new Map();
            for (const pl of srcPlaylists) {
                srcPlaylistIdToName.set(pl.id, pl.name);
                getOrCreatePlaylistId(pl.name);
            }

            const srcBands = queryObjects(srcDb, 'SELECT id, name FROM bands;');
            const srcBandIdToName = new Map();
            for (const b of srcBands) {
                srcBandIdToName.set(b.id, b.name);
            }

            const srcFtRels = queryObjects(
                srcDb,
                'SELECT song_id, ft_band_id FROM songs_ft_bands;'
            );
            const songIdToFtBandNames = new Map();
            for (const rel of srcFtRels) {
                const ftName = srcBandIdToName.get(rel.ft_band_id);
                if (!ftName) continue;
                if (!songIdToFtBandNames.has(rel.song_id)) {
                    songIdToFtBandNames.set(rel.song_id, []);
                }
                songIdToFtBandNames.get(rel.song_id).push(ftName);
            }

            // Stream songs row-by-row to avoid holding a massive JS array of all lyrics in RAM
            const srcSongIdToNewSongId = new Map();
            const srcSongsStmt = srcDb.prepare('SELECT * FROM songs;');
            try {
                while (srcSongsStmt.step()) {
                    const s = srcSongsStmt.getAsObject();
                    const bandName = srcBandIdToName.get(s.band_id) || 'Unknown';
                    const dedupeKey = `${normalizeTextKey(bandName)}::${normalizeTextKey(s.name)}`;
                    const isSrcOverride = Boolean(
                        s.content_hash && srcOverrideHashes.has(s.content_hash)
                    );
                    const ftNames = songIdToFtBandNames.get(s.id) || [];
                    const songSearchNorm =
                        s.search_norm && String(s.search_norm).trim()
                            ? s.search_norm
                            : normalizeSearchText(
                                  `${bandName} ${ftNames.join(' ')} ${s.name} ${s.album || ''}`
                              );
                    const originId = s.origin_id ?? 0;
                    const hasChords =
                        s.has_chords !== undefined && s.has_chords !== null
                            ? Number(s.has_chords)
                            : originId > 0
                              ? hasCrawlerSongAndChords(s.contents ?? '')
                                  ? 1
                                  : 0
                              : 1;

                    const existingByHash = s.content_hash
                        ? contentHashToNewSongId.get(s.content_hash)
                        : null;
                    if (existingByHash) {
                        srcSongIdToNewSongId.set(s.id, existingByHash);
                        if (isSrcOverride) {
                            songKeyIsOverride.set(dedupeKey, true);
                            mergedOverrideHashes.add(s.content_hash);
                        }
                        continue;
                    }

                    const existingByKey = songKeyToNewSongId.get(dedupeKey);
                    if (existingByKey) {
                        if (isSrcOverride && !songKeyIsOverride.get(dedupeKey)) {
                            const newBandId = getOrCreateBandId(bandName);
                            execPrepared(updateSongStmt, [
                                s.content_hash ?? null,
                                s.name,
                                newBandId,
                                originId,
                                hasChords,
                                songSearchNorm,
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
                                existingByKey,
                            ]);
                            execPrepared(deleteFtBandsStmt, [existingByKey]);
                            for (const ftName of ftNames) {
                                const newFtBandId = getOrCreateBandId(ftName);
                                execPrepared(insertFtBandStmt, [existingByKey, newFtBandId]);
                            }
                            contentHashToNewSongId.set(s.content_hash, existingByKey);
                            songKeyIsOverride.set(dedupeKey, true);
                            mergedOverrideHashes.add(s.content_hash);
                        }
                        srcSongIdToNewSongId.set(s.id, existingByKey);
                        continue;
                    }

                    const newBandId = getOrCreateBandId(bandName);
                    const newSongId = nextSongId++;

                    execPrepared(insertSongStmt, [
                        newSongId,
                        s.content_hash ?? null,
                        s.name,
                        newBandId,
                        originId,
                        hasChords,
                        songSearchNorm,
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
                    ]);

                    songKeyToNewSongId.set(dedupeKey, newSongId);
                    if (isSrcOverride) {
                        songKeyIsOverride.set(dedupeKey, true);
                        mergedOverrideHashes.add(s.content_hash);
                    }
                    if (s.content_hash) {
                        contentHashToNewSongId.set(s.content_hash, newSongId);
                    }
                    srcSongIdToNewSongId.set(s.id, newSongId);

                    for (const ftName of ftNames) {
                        const newFtBandId = getOrCreateBandId(ftName);
                        execPrepared(insertFtBandStmt, [newSongId, newFtBandId]);
                    }
                }
            } finally {
                srcSongsStmt.free();
            }

            const srcPlRelsStmt = srcDb.prepare(
                'SELECT playlist_id, song_id FROM playlists_songs ORDER BY id ASC;'
            );
            try {
                while (srcPlRelsStmt.step()) {
                    const rel = srcPlRelsStmt.getAsObject();
                    const plName = srcPlaylistIdToName.get(rel.playlist_id);
                    const newSongId = srcSongIdToNewSongId.get(rel.song_id);
                    if (!plName || !newSongId) continue;
                    const targetPlId = getOrCreatePlaylistId(plName);
                    addSongToPlaylist(targetPlId, newSongId);
                }
            } finally {
                srcPlRelsStmt.free();
            }
        }

        if (applyRules && collectedRules.length > 0) {
            const allMergedSongs = queryObjects(
                outDb,
                'SELECT songs.id AS id, songs.name AS sname, bands.name AS bname FROM songs JOIN bands ON songs.band_id = bands.id;'
            );
            for (const rule of collectedRules) {
                const regex = wildcardToRegExp(rule.match_pattern);
                const matchedSongs = allMergedSongs.filter((row) =>
                    regex.test(`${row.bname} - ${row.sname}`)
                );
                if (matchedSongs.length > 0) {
                    const plId = getOrCreatePlaylistId(rule.playlist_name);
                    for (const m of matchedSongs) {
                        addSongToPlaylist(plId, m.id);
                    }
                }
            }
        }
    } finally {
        insertBandStmt.free();
        insertPlaylistStmt.free();
        insertPlSongStmt.free();
        insertSongStmt.free();
        updateSongStmt.free();
        deleteFtBandsStmt.free();
        insertFtBandStmt.free();
    }

    if (sortAlphabetically) {
        sortPlaylistsAndSongsAlphabetically(outDb);
    }

    outDb.run(INDEX_SQL);
    outDb.run(UPDATE_BANDS_HAS_CHORDS_SQL);
    populateDatabaseMeta(outDb, {
        layerId: mergedId,
        packName: mergedId,
        overrideHashes: [...mergedOverrideHashes],
    });
    outDb.run('COMMIT;');

    return outDb;
}
