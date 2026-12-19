#!/usr/bin/env node
/**
 * @file scripts/build-db.mjs
 * @version 5.8.0
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import initSqlJs from 'sql.js';
import * as schemaMod from '../src/shared/songSchema.js';
import {
    SCHEMA_SQL,
    INDEX_SQL,
    UPDATE_BANDS_HAS_CHORDS_SQL,
    normalizeSearchText,
    wildcardToRegExp,
    sortPlaylistsAndSongsAlphabetically,
    populateDatabaseMeta,
    mergeDatabasesInPriorityOrder,
} from '../src/shared/dbMerger.js';
import { parseShrConfigYaml } from '../src/shared/shrConfig.js';
import { hasCrawlerSongAndChords } from '../src/shared/crawlerTransposer.js';

export const __version__ = '5.8.0';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function ensureGzPath(relPath) {
    if (!relPath) {
        return null;
    }
    return relPath.endsWith('.gz') ? relPath : `${relPath}.gz`;
}

function formatByteSize(byteLength) {
    if (byteLength >= 1024 * 1024) {
        return `${(byteLength / (1024 * 1024)).toFixed(2)} MB`;
    }
    return `${(byteLength / 1024).toFixed(1)} KB`;
}

function getGitShortCommit() {
    try {
        const res = spawnSync('git', ['rev-parse', '--short', 'HEAD'], {
            cwd: ROOT_DIR,
            encoding: 'utf8',
        });
        if (res.status === 0 && res.stdout) {
            return res.stdout.trim();
        }
    } catch {}
    return null;
}

function cleanSongContents(rawContent) {
    return String(rawContent || '')
        .replace(/\r\n/g, '\n')
        .replace(/[\s\n]+$/, '');
}

function formatClickableLocation(fullPath, line = 1, col = 1) {
    const encodedPath = fullPath.split(path.sep).map(encodeURIComponent).join('/');
    return `"${fullPath}:${line}:${col}" ( vscode://file${encodedPath}:${line}:${col} )`;
}

function validateSongFrontmatterAndSections(
    frontmatterData,
    keyLines,
    bodyContent,
    bodyStartLine,
    rawFileName,
    fullPath,
    isOfficialLayer = false
) {
    const errors = [];
    const keys = Object.keys(frontmatterData);

    if (keys.length > 0 || isOfficialLayer) {
        if (isOfficialLayer) {
            const missing = schemaMod.getMissingKeys(frontmatterData, rawFileName);
            if (missing.length > 0) {
                errors.push(
                    `${formatClickableLocation(fullPath, 1, 1)} — Missing required keys: ${missing.join(', ')}`
                );
            }
        }

        const { isValid, expected } = schemaMod.validateAlphabeticalOrder(keys);
        if (!isValid) {
            for (let i = 0; i < keys.length; i++) {
                if (keys[i] !== expected[i]) {
                    const offendingKey = keys[i];
                    const expectedKey = expected[i];
                    const lineNum = keyLines[expectedKey] || keyLines[offendingKey] || 1;
                    errors.push(
                        `${formatClickableLocation(fullPath, lineNum, 1)} — Frontmatter keys are not in alphabetical order: found '${offendingKey}' where '${expectedKey}' was expected.\n    Found order:    [${keys.join(', ')}]\n    Expected order: [${expected.join(', ')}]`
                    );
                    break;
                }
            }
        }
    }

    if (
        frontmatterData.duration !== undefined &&
        frontmatterData.duration !== null &&
        typeof schemaMod.parseDurationSeconds === 'function'
    ) {
        const dRes = schemaMod.parseDurationSeconds(frontmatterData.duration);
        if (!dRes.valid) {
            const dLine = keyLines.duration || 1;
            errors.push(`${formatClickableLocation(fullPath, dLine, 1)} — ${dRes.error}`);
        }
    }

    const customTuningStr =
        frontmatterData.tuning !== undefined && frontmatterData.tuning !== null
            ? String(frontmatterData.tuning)
            : null;

    if (customTuningStr && typeof schemaMod.parseInstrumentTuning === 'function') {
        const tRes = schemaMod.parseInstrumentTuning(customTuningStr, 'guitar');
        if (!tRes.valid) {
            const tLine = keyLines.tuning || 1;
            errors.push(`${formatClickableLocation(fullPath, tLine, 1)} — ${tRes.error}`);
        }
    }

    if (typeof schemaMod.validateMarkdownSections === 'function') {
        const secDiagnostics = schemaMod.validateMarkdownSections(
            bodyContent,
            bodyStartLine,
            customTuningStr
        );
        for (const diag of secDiagnostics) {
            errors.push(
                `${formatClickableLocation(fullPath, diag.line, 1)} — ${diag.message}`
            );
        }
    }

    return errors;
}

function loadDotEnv() {
    const envPath = path.join(ROOT_DIR, '.env');
    if (!fs.existsSync(envPath)) {
        return;
    }
    const content = fs.readFileSync(envPath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) {
            continue;
        }
        const eqIdx = line.indexOf('=');
        if (eqIdx === -1) {
            continue;
        }
        const key = line.slice(0, eqIdx).trim();
        let val = line.slice(eqIdx + 1).trim();
        if (
            (val.startsWith('"') && val.endsWith('"')) ||
            (val.startsWith("'") && val.endsWith("'"))
        ) {
            val = val.slice(1, -1);
        }
        if (process.env[key] === undefined) {
            process.env[key] = val;
        }
    }
}

function resolveConfigPath(rawStr) {
    if (!rawStr || typeof rawStr !== 'string') {
        return null;
    }
    let missingVar = false;
    const expanded = rawStr.replace(/\$\{([^}:]+)(?::-([^}]*))?\}/g, (_, varName, defVal) => {
        const envVal = process.env[varName];
        if (envVal !== undefined && envVal !== '') {
            return envVal;
        }
        if (defVal !== undefined) {
            return defVal;
        }
        missingVar = true;
        return '';
    });

    if (missingVar || !expanded.trim()) {
        return null;
    }

    let normalized = expanded.trim();
    if (normalized === '~') {
        normalized = os.homedir();
    } else if (normalized.startsWith('~/') || normalized.startsWith('~\\')) {
        normalized = path.join(os.homedir(), normalized.slice(2));
    }

    return path.resolve(ROOT_DIR, normalized);
}

function resolveCliPath(rawStr) {
    if (!rawStr || typeof rawStr !== 'string') {
        return null;
    }
    let normalized = rawStr.trim();
    if (normalized === '~') {
        normalized = os.homedir();
    } else if (normalized.startsWith('~/') || normalized.startsWith('~\\')) {
        normalized = path.join(os.homedir(), normalized.slice(2));
    }
    return path.resolve(process.cwd(), normalized);
}

function getCliArgValue(args, flagName) {
    for (let i = 0; i < args.length; i++) {
        if (args[i] === flagName && i + 1 < args.length) {
            return args[i + 1];
        }
        if (args[i].startsWith(`${flagName}=`)) {
            return args[i].slice(flagName.length + 1);
        }
    }
    return null;
}

function expandEnvString(rawStr) {
    if (!rawStr || typeof rawStr !== 'string') {
        return '';
    }
    let missingVar = false;
    const expanded = rawStr.replace(/\$\{([^}:]+)(?::-([^}]*))?\}/g, (_, varName, defVal) => {
        const envVal = process.env[varName];
        if (envVal !== undefined && envVal !== '') {
            return envVal;
        }
        if (defVal !== undefined) {
            return defVal;
        }
        missingVar = true;
        return '';
    });
    return missingVar ? '' : expanded.trim();
}

function serializeField(val) {
    if (val === undefined || val === null) {
        return null;
    }
    if (typeof val === 'object') {
        return JSON.stringify(val);
    }
    return String(val);
}

const NAMED_HTML_ENTITIES = {
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&apos;': "'",
    '&nbsp;': ' ',
    '&lsquo;': "'",
    '&rsquo;': "'",
    '&sbquo;': "'",
    '&ldquo;': '"',
    '&rdquo;': '"',
    '&ndash;': '-',
    '&mdash;': '-',
    '&hellip;': '...',
    '&aacute;': 'á',
    '&eacute;': 'é',
    '&iacute;': 'í',
    '&oacute;': 'ó',
    '&uacute;': 'ú',
    '&Aacute;': 'Á',
    '&Eacute;': 'É',
    '&Iacute;': 'Í',
    '&Oacute;': 'Ó',
    '&Uacute;': 'Ú',
    '&ntilde;': 'ñ',
    '&Ntilde;': 'Ñ',
    '&uuml;': 'ü',
    '&Uuml;': 'Ü',
    '&iexcl;': '¡',
    '&iquest;': '¿',
};

function decodeHtmlEntities(str) {
    if (!str || typeof str !== 'string') {
        return '';
    }
    let out = str.replace(/&amp;(#?[a-zA-Z0-9]+;)/g, '&$1');

    out = out.replace(/&#0*(\d+);/g, (full, dec) => {
        const code = parseInt(dec, 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    });

    out = out.replace(/&#[xX]0*([0-9a-fA-F]+);/g, (full, hex) => {
        const code = parseInt(hex, 16);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    });

    out = out.replace(/&[a-zA-Z]+;/g, (entity) => NAMED_HTML_ENTITIES[entity] ?? entity);

    return out.replace(/[\u2018\u2019\u201B\u2032]/g, "'");
}

function stripHtmlTags(html) {
    return decodeHtmlEntities(html.replace(/<[^>]*>/g, ''));
}

function walkFilesSorted(dirPath) {
    const results = [];
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    const files = entries
        .filter((e) => e.isFile())
        .map((e) => e.name)
        .sort();
    const dirs = entries
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort();

    for (const f of files) {
        results.push(path.join(dirPath, f));
    }
    for (const d of dirs) {
        results.push(...walkFilesSorted(path.join(dirPath, d)));
    }
    return results;
}

function queryAll(db, sql, params = []) {
    const stmt = db.prepare(sql);
    stmt.bind(params);
    const out = [];
    while (stmt.step()) {
        out.push(stmt.getAsObject());
    }
    stmt.free();
    return out;
}

function buildLayerDatabase(
    SQL,
    layerConfig,
    { noCache = false, gitCommit = null } = {}
) {
    console.log(`\n========================================`);
    console.log(`Building Layer: ${layerConfig.id}`);
    console.log(`========================================`);

    const db = new SQL.Database();
    db.run(SCHEMA_SQL);

    const bandCache = new Map();
    const playlistCache = new Map();
    let insertedSongsCount = 0;
    const isOfficialLayer = layerConfig.id === 'official';
    const treatedKeysSet = new Set(schemaMod.TREATED_KEYS || []);

    const getOrCreateBand = (bandName) => {
        const clean = bandName.trim();
        if (bandCache.has(clean)) {
            return bandCache.get(clean);
        }
        db.run('INSERT INTO bands (name, has_chords, search_norm) VALUES (?, 1, ?);', [
            clean,
            normalizeSearchText(clean),
        ]);
        const id = queryAll(db, 'SELECT last_insert_rowid() AS id;')[0].id;
        bandCache.set(clean, id);
        return id;
    };

    const getOrCreatePlaylist = (playlistName) => {
        const clean = playlistName.trim();
        if (playlistCache.has(clean)) {
            return playlistCache.get(clean);
        }
        db.run('INSERT INTO playlists (name, search_norm) VALUES (?, ?);', [
            clean,
            normalizeSearchText(clean),
        ]);
        const id = queryAll(db, 'SELECT last_insert_rowid() AS id;')[0].id;
        playlistCache.set(clean, id);
        return id;
    };

    db.run('BEGIN TRANSACTION;');

    for (const src of layerConfig.sources || []) {
        const srcType = src.type || 'markdown_dir';
        const srcPath = resolveConfigPath(src.path);
        if (!srcPath || !fs.existsSync(srcPath)) {
            console.log(
                `⚠️  [SKIP] Source in layer '${layerConfig.id}': path not found or env unset (${src.path})`
            );
            continue;
        }

        if (srcType === 'markdown_dir') {
            console.log(`-> Ingesting markdown_dir: ${srcPath} -> Playlist "${src.playlist}"`);
            const files = walkFilesSorted(srcPath);

            for (const fullPath of files) {
                const filename = path.basename(fullPath);
                if (!filename.endsWith('.md') && !filename.endsWith('.txt')) {
                    continue;
                }
                const ext = path.extname(filename);
                const baseName = filename.slice(0, -ext.length);
                console.log('* ' + baseName);

                const splitIdx = baseName.indexOf(' - ');
                let bandName;
                let songName;
                if (splitIdx === -1) {
                    if (src.defaultBand) {
                        bandName = src.defaultBand;
                        songName = baseName;
                    } else {
                        console.log(
                            `** Skipping ${formatClickableLocation(fullPath, 1, 1)} — Invalid filename format (missing ' - ')`
                        );
                        continue;
                    }
                } else {
                    bandName = baseName.slice(0, splitIdx);
                    songName = baseName.slice(splitIdx + 3);
                }

                const rawText = fs.readFileSync(fullPath, 'utf8');
                const {
                    data: song,
                    keyLines,
                    bodyStartLine,
                    content: rawContent,
                } = schemaMod.parseFrontmatterFile(rawText);
                const content = cleanSongContents(rawContent);

                // Optional frontmatter `artist:` overrides the filename-derived band name
                // (e.g. "cancionesdejuan", "AC/DC")
                if (
                    song.artist !== undefined &&
                    song.artist !== null &&
                    String(song.artist).trim() !== ''
                ) {
                    bandName = String(song.artist).trim();
                }

                const schemaErrors = validateSongFrontmatterAndSections(
                    song,
                    keyLines,
                    content,
                    bodyStartLine || 1,
                    baseName,
                    fullPath,
                    isOfficialLayer
                );
                if (schemaErrors.length > 0) {
                    if (isOfficialLayer) {
                        throw new Error(
                            `\n❌ Schema validation failed:\n  ${schemaErrors.join('\n  ')}\n`
                        );
                    } else {
                        for (const errStr of schemaErrors) {
                            console.log(`** [Schema Notice] ${errStr}`);
                        }
                    }
                }

                const bandId = getOrCreateBand(bandName);
                const playlistId = getOrCreatePlaylist(src.playlist);

                const album = song.album ?? null;
                const author = song.author ?? null;
                const bpm = song.bpm ?? null;
                let capo = song.capo ?? null;
                if (song.drop !== undefined && song.drop !== null) {
                    capo = -Number(song.drop);
                }
                const durationRes =
                    typeof schemaMod.parseDurationSeconds === 'function'
                        ? schemaMod.parseDurationSeconds(song.duration)
                        : { valid: true, seconds: null };
                const duration = durationRes.valid ? durationRes.seconds : null;

                const falsetto = song.falsetto ?? null;
                const highest = song.highest ?? null;
                const initNote =
                    song.initNote !== undefined && song.initNote !== null
                        ? String(song.initNote)
                        : null;
                const isrc = song.isrc ?? null;
                const songKey = song.key ?? null;
                const lang = song.lang ?? null;
                const licenseStr = song.license ?? null;
                const musicians = serializeField(song.musicians);
                const spotify = song.spotify ?? null;
                const timeSig =
                    song.time_signature !== undefined && song.time_signature !== null
                        ? String(song.time_signature)
                        : null;
                const track = song.track ?? null;
                const tuning =
                    song.tuning !== undefined && song.tuning !== null
                        ? String(song.tuning)
                        : null;
                const url = song.url ?? null;
                const writer = song.writer ?? author;
                const youtube = song.youtube ?? null;

                const rawHashInput = `${bandName.trim()}|${songName.trim()}|${content}`;
                const contentHash = crypto
                    .createHash('sha256')
                    .update(rawHashInput, 'utf8')
                    .digest('hex')
                    .slice(0, 16);

                const searchNorm = normalizeSearchText(
                    `${bandName} ${song.featuring || ''} ${songName} ${album || ''}`
                );

                db.run(
                    `INSERT INTO songs (
                        content_hash, name, band_id, origin_id, has_chords, search_norm, album, author, bpm, capo,
                        duration, falsetto, highest, init_note, isrc, key, lang, license, musicians,
                        spotify, time_signature, track, tuning, url, writer, youtube, contents
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
                    [
                        contentHash,
                        songName,
                        bandId,
                        0,
                        1,
                        searchNorm,
                        album,
                        author,
                        bpm,
                        capo,
                        duration,
                        falsetto,
                        highest,
                        initNote,
                        isrc,
                        songKey,
                        lang,
                        licenseStr,
                        musicians,
                        spotify,
                        timeSig,
                        track,
                        tuning,
                        url,
                        writer,
                        youtube,
                        content,
                    ]
                );

                const songId = queryAll(db, 'SELECT last_insert_rowid() AS id;')[0].id;
                insertedSongsCount++;

                const untreatedKeys = Object.keys(song).filter((k) => !treatedKeysSet.has(k));
                if (untreatedKeys.length > 0) {
                    console.log(`** untreatedKeys in ${filename}:`, untreatedKeys);
                }

                if (song.featuring) {
                    console.log("** song['featuring']:", song.featuring);
                    for (const part of String(song.featuring).split(';')) {
                        const ftBandName = part.trim();
                        if (!ftBandName) {
                            continue;
                        }
                        console.log('*** featuringBandName:', ftBandName);
                        const ftBandId = getOrCreateBand(ftBandName);
                        db.run(
                            'INSERT INTO songs_ft_bands (song_id, ft_band_id) VALUES (?, ?);',
                            [songId, ftBandId]
                        );
                    }
                }

                db.run('INSERT INTO playlists_songs (playlist_id, song_id) VALUES (?, ?);', [
                    playlistId,
                    songId,
                ]);
            }
        } else if (srcType === 'dataset_zk' || srcType === 'dataset_lk') {
            const subDirName = expandEnvString(src.subdir);
            const cacheRoot = resolveConfigPath(src.cache);
            if (!subDirName) {
                console.log(`⚠️  [SKIP] Crawler source '${srcType}': subdir env var not set`);
                continue;
            }

            const cacheTypeDir = cacheRoot ? path.join(cacheRoot, subDirName) : null;
            if (noCache && cacheTypeDir && fs.existsSync(cacheTypeDir)) {
                console.log(`🧹 [--no-cache] Removing cached directory: ${cacheTypeDir}`);
                fs.rmSync(cacheTypeDir, { recursive: true, force: true });
            }

            const playlistName =
                src.playlist || (srcType === 'dataset_zk' ? 'OrigenZK' : 'OrigenLK');
            const maxErrors = Number(src.max_errors || 5);
            let errorCount = 0;

            const bandEntries = fs
                .readdirSync(srcPath, { withFileTypes: true })
                .filter((e) => e.isDirectory())
                .map((e) => e.name)
                .sort();

            for (const bandName of bandEntries) {
                const inputDirectory = path.join(srcPath, bandName, subDirName);
                if (!fs.existsSync(inputDirectory) || !fs.statSync(inputDirectory).isDirectory()) {
                    continue;
                }

                console.log('* ' + bandName);

                if (srcType === 'dataset_zk') {
                    const files = walkFilesSorted(inputDirectory);
                    for (const fullFileName of files) {
                        const filename = path.basename(fullFileName);
                        const ext = path.extname(filename);
                        const name = filename.slice(0, -ext.length);

                        let songName = null;
                        let songContent = null;

                        const cacheBandDir = cacheTypeDir ? path.join(cacheTypeDir, bandName) : null;
                        const cacheFilePath = cacheBandDir
                            ? path.join(cacheBandDir, `${name}.json`)
                            : null;

                        const useCache =
                            !noCache &&
                            cacheFilePath &&
                            fs.existsSync(cacheFilePath) &&
                            fs.statSync(cacheFilePath).mtimeMs >=
                                fs.statSync(fullFileName).mtimeMs;

                        if (useCache) {
                            const cachedData = JSON.parse(fs.readFileSync(cacheFilePath, 'utf8'));
                            songName = cachedData.name;
                            songContent = cleanSongContents(cachedData.content);
                            console.log(`** (cached) ${bandName} - ${songName}`);
                        } else {
                            const html = fs.readFileSync(fullFileName, 'utf8');
                            const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
                            const rawTitle = titleMatch
                                ? decodeHtmlEntities(titleMatch[1].trim())
                                : '';

                            if (rawTitle.includes('Página no encontrada')) {
                                console.log('** Skipping (404 Page): ' + fullFileName);
                                continue;
                            }
                            if (rawTitle.includes('tu sitio de cifrados y tablaturas')) {
                                console.log('** Skipping (Homepage Redirect): ' + fullFileName);
                                continue;
                            }

                            songName = `${rawTitle.split(' - ')[0]} (${playlistName})`;
                            const preMatch = html.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i);
                            if (!preMatch) {
                                console.log(
                                    '** Skipping (Unknown error, no <pre> tag): ' + fullFileName
                                );
                                errorCount++;
                                if (errorCount > maxErrors) {
                                    throw new Error(
                                        `CRITICAL ERROR: Exceeded ${maxErrors} malformed files in ${srcType}.`
                                    );
                                }
                                continue;
                            }

                            songContent = cleanSongContents(stripHtmlTags(preMatch[1]));
                            console.log(`** ${bandName} - ${songName}`);

                            if (cacheBandDir && cacheFilePath) {
                                fs.mkdirSync(cacheBandDir, { recursive: true });
                                fs.writeFileSync(
                                    cacheFilePath,
                                    JSON.stringify({ name: songName, content: songContent })
                                );
                            }
                        }

                        if (songName && songContent !== null) {
                            const bandId = getOrCreateBand(bandName);
                            const playlistId = getOrCreatePlaylist(playlistName);
                            const searchNorm = normalizeSearchText(`${bandName} ${songName}`);
                            const hasChords = hasCrawlerSongAndChords(songContent) ? 1 : 0;
                            db.run(
                                'INSERT INTO songs (name, band_id, origin_id, has_chords, search_norm, contents) VALUES (?, ?, ?, ?, ?, ?);',
                                [songName, bandId, 1, hasChords, searchNorm, songContent]
                            );
                            const songId = queryAll(db, 'SELECT last_insert_rowid() AS id;')[0].id;
                            db.run(
                                'INSERT INTO playlists_songs (playlist_id, song_id) VALUES (?, ?);',
                                [playlistId, songId]
                            );
                            insertedSongsCount++;
                        }
                    }
                } else if (srcType === 'dataset_lk') {
                    const subDirs = fs
                        .readdirSync(inputDirectory, { withFileTypes: true })
                        .filter((e) => e.isDirectory())
                        .map((e) => e.name)
                        .sort();

                    for (const songDirName of subDirs) {
                        const fullFileName = path.join(
                            inputDirectory,
                            songDirName,
                            `${songDirName}.shtml`
                        );
                        if (!fs.existsSync(fullFileName) || !fs.statSync(fullFileName).isFile()) {
                            continue;
                        }

                        let songName = null;
                        let songContent = null;

                        const cacheBandDir = cacheTypeDir ? path.join(cacheTypeDir, bandName) : null;
                        const cacheFilePath = cacheBandDir
                            ? path.join(cacheBandDir, `${songDirName}.json`)
                            : null;

                        const useCache =
                            !noCache &&
                            cacheFilePath &&
                            fs.existsSync(cacheFilePath) &&
                            fs.statSync(cacheFilePath).mtimeMs >=
                                fs.statSync(fullFileName).mtimeMs;

                        if (useCache) {
                            const cachedData = JSON.parse(fs.readFileSync(cacheFilePath, 'utf8'));
                            songName = cachedData.name;
                            songContent = cleanSongContents(cachedData.content);
                            console.log(`** (cached) ${bandName} - ${songName}`);
                        } else {
                            const htmlContent = fs.readFileSync(fullFileName, 'utf8');
                            const titleMatch = htmlContent.match(
                                /<title[^>]*>([\s\S]*?)<\/title>/i
                            );
                            const rawTitle = titleMatch
                                ? decodeHtmlEntities(titleMatch[1].trim())
                                : '';
                            const rawPrefix = rawTitle.split(', ')[0] || songDirName;
                            const titleCased = rawPrefix.replace(
                                /\w\S*/g,
                                (txt) => txt.charAt(0).toUpperCase() + txt.slice(1).toLowerCase()
                            );
                            songName = `${titleCased} (${playlistName})`;

                            const resBodyMatches = [
                                ...htmlContent.matchAll(/res\.body\s*\+=\s*'(.*)';/g),
                            ].map((m) => m[1]);

                            if (resBodyMatches.length > 0) {
                                const joined = resBodyMatches
                                    .join('')
                                    .replace(/\\'/g, "'")
                                    .replace(/\\n/g, '\n');
                                songContent = cleanSongContents(stripHtmlTags(joined));
                            } else {
                                const preMatches = [
                                    ...htmlContent.matchAll(/<pre[^>]*>([\s\S]*?)<\/pre>/gi),
                                ];
                                if (preMatches.length < 2) {
                                    console.log(
                                        `** Skipping (Expected JS res.body or 2 <pre> tags, found ${preMatches.length}): ${rawTitle}`
                                    );
                                    errorCount++;
                                    if (errorCount > maxErrors) {
                                        throw new Error(
                                            `CRITICAL ERROR: Exceeded ${maxErrors} malformed files in ${srcType}.`
                                        );
                                    }
                                    continue;
                                }
                                songContent = cleanSongContents(stripHtmlTags(preMatches[1][1]));
                            }

                            console.log(`** ${bandName} - ${songName}`);

                            if (cacheBandDir && cacheFilePath) {
                                fs.mkdirSync(cacheBandDir, { recursive: true });
                                fs.writeFileSync(
                                    cacheFilePath,
                                    JSON.stringify({ name: songName, content: songContent })
                                );
                            }
                        }

                        if (songName && songContent !== null) {
                            const bandId = getOrCreateBand(bandName);
                            const playlistId = getOrCreatePlaylist(playlistName);
                            const searchNorm = normalizeSearchText(`${bandName} ${songName}`);
                            const hasChords = hasCrawlerSongAndChords(songContent) ? 1 : 0;
                            db.run(
                                'INSERT INTO songs (name, band_id, origin_id, has_chords, search_norm, contents) VALUES (?, ?, ?, ?, ?, ?);',
                                [songName, bandId, 2, hasChords, searchNorm, songContent]
                            );
                            const songId = queryAll(db, 'SELECT last_insert_rowid() AS id;')[0].id;
                            db.run(
                                'INSERT INTO playlists_songs (playlist_id, song_id) VALUES (?, ?);',
                                [playlistId, songId]
                            );
                            insertedSongsCount++;
                        }
                    }
                }
            }
        }
    }

    for (const plRule of layerConfig.playlists || []) {
        if (!plRule.name) {
            continue;
        }

        if (plRule.match) {
            const regex = wildcardToRegExp(plRule.match);
            const allSongs = queryAll(
                db,
                'SELECT songs.id AS id, songs.name AS sname, bands.name AS bname FROM songs JOIN bands ON songs.band_id = bands.id;'
            );
            const matchingIds = allSongs
                .filter((row) => regex.test(`${row.bname} - ${row.sname}`))
                .map((row) => row.id);

            if (matchingIds.length > 0) {
                const playlistId = getOrCreatePlaylist(plRule.name);
                for (const sId of matchingIds) {
                    db.run(
                        'INSERT INTO playlists_songs (playlist_id, song_id) VALUES (?, ?);',
                        [playlistId, sId]
                    );
                }
            }
        } else if (plRule.from_file) {
            const listPath = resolveConfigPath(plRule.from_file);
            if (!listPath || !fs.existsSync(listPath)) {
                console.log(
                    `⚠️  [SKIP] Playlist file for '${plRule.name}' not found (${plRule.from_file})`
                );
                continue;
            }
            const lines = fs.readFileSync(listPath, 'utf8').split(/\r?\n/);
            const playlistId = getOrCreatePlaylist(plRule.name);
            db.run('DELETE FROM playlists_songs WHERE playlist_id = ?;', [playlistId]);

            for (const rawLine of lines) {
                const line = rawLine.trim();
                if (!line) {
                    continue;
                }
                const splitIdx = line.indexOf(' - ');
                if (splitIdx === -1) {
                    continue;
                }
                const bandName = line.slice(0, splitIdx);
                const songName = line.slice(splitIdx + 3);
                const found = queryAll(
                    db,
                    `SELECT songs.id AS id FROM songs
                     JOIN bands ON songs.band_id = bands.id
                     WHERE LOWER(bands.name) = LOWER(?) AND LOWER(songs.name) = LOWER(?)
                     LIMIT 1;`,
                    [bandName, songName]
                );
                if (found.length > 0) {
                    db.run(
                        'INSERT INTO playlists_songs (playlist_id, song_id) VALUES (?, ?);',
                        [playlistId, found[0].id]
                    );
                } else {
                    console.log(`⚠️  [WARN] Playlist '${plRule.name}': Song not found (${line})`);
                }
            }
        }
    }

    sortPlaylistsAndSongsAlphabetically(db);
    db.run(INDEX_SQL);
    db.run(UPDATE_BANDS_HAS_CHORDS_SQL);
    populateDatabaseMeta(db, {
        layerId: layerConfig.id,
        packName: layerConfig.id,
        gitCommit,
    });
    db.run('COMMIT;');

    if (insertedSongsCount === 0) {
        console.log(`ℹ️  Layer '${layerConfig.id}' produced 0 songs — skipping file output.`);
        db.close();
        return null;
    }

    try {
        db.run('VACUUM;');
    } catch (err) {
        console.warn(`⚠️  VACUUM skipped for layer '${layerConfig.id}':`, err.message || err);
    }

    const exportedBytes = db.export();
    const gzippedBytes = zlib.gzipSync(Buffer.from(exportedBytes), { level: 9 });
    const writeTarget = (relPath) => {
        const gzRelPath = ensureGzPath(relPath);
        if (!gzRelPath) {
            return;
        }
        const fullOut = path.resolve(ROOT_DIR, gzRelPath);
        fs.mkdirSync(path.dirname(fullOut), { recursive: true });
        fs.writeFileSync(fullOut, gzippedBytes);
        console.log(
            `✅ Wrote ${gzRelPath} (${insertedSongsCount} songs, ${formatByteSize(gzippedBytes.length)} gz / ${formatByteSize(exportedBytes.length)} raw)`
        );
    };

    writeTarget(layerConfig.output);
    writeTarget(layerConfig.also_copy_to);

    return db;
}

async function main() {
    loadDotEnv();
    const args = process.argv.slice(2);
    const noCache = args.includes('--no-cache') || args.includes('--clean-cache');
    const shouldMerge = args.includes('--merge');
    const gitCommit = getGitShortCommit();

    const inputArg = getCliArgValue(args, '--input');
    const outputArg = getCliArgValue(args, '--output');

    if (inputArg) {
        const resolvedInput = resolveCliPath(inputArg);
        if (!resolvedInput || !fs.existsSync(resolvedInput) || !fs.statSync(resolvedInput).isDirectory()) {
            console.error(`Error: Input directory not found: ${inputArg}`);
            process.exit(1);
        }

        const folderName = path.basename(resolvedInput);
        const outputPath = outputArg || path.join('dist-dbs', `songs-${folderName}.db.gz`);

        const SQL = await initSqlJs();
        const customLayer = {
            id: folderName,
            output: outputPath,
            sources: [
                {
                    type: 'markdown_dir',
                    path: resolvedInput,
                    playlist: folderName,
                    defaultBand: folderName,
                },
            ],
        };

        const db = buildLayerDatabase(SQL, customLayer, { noCache, gitCommit });
        if (db) {
            db.close();
        }
        return;
    }

    const configPath = path.join(ROOT_DIR, 'shr-config.yaml');
    if (!fs.existsSync(configPath)) {
        console.error(`Error: shr-config.yaml not found at ${configPath}`);
        process.exit(1);
    }

    const config = parseShrConfigYaml(fs.readFileSync(configPath, 'utf8'));
    const SQL = await initSqlJs();

    const builtDbs = [];
    for (const layer of config.layers) {
        const db = buildLayerDatabase(SQL, layer, { noCache, gitCommit });
        if (db) {
            builtDbs.push(db);
        }
    }

    if (shouldMerge && builtDbs.length > 1 && config.merged_output) {
        console.log(`\n========================================`);
        console.log(`Merging ${builtDbs.length} active layers in priority order...`);
        console.log(`========================================`);
        const mergedDb = mergeDatabasesInPriorityOrder(SQL, builtDbs, 'merged-all', {
            applyRules: false,
            sortAlphabetically: false,
        });

        // Evaluate config wildcard playlist rules at build time only (never persisted to DB)
        const matchRules = (config.layers || []).flatMap((l) =>
            (l.playlists || []).filter((p) => p.name && p.match)
        );
        if (matchRules.length > 0) {
            const allMergedSongs = queryAll(
                mergedDb,
                'SELECT songs.id AS id, songs.name AS sname, bands.name AS bname FROM songs JOIN bands ON songs.band_id = bands.id;'
            );
            mergedDb.run('BEGIN TRANSACTION;');
            for (const rule of matchRules) {
                const regex = wildcardToRegExp(rule.match);
                const matchedSongs = allMergedSongs.filter((row) =>
                    regex.test(`${row.bname} - ${row.sname}`)
                );
                if (matchedSongs.length === 0) continue;

                let plRow = queryAll(
                    mergedDb,
                    'SELECT id FROM playlists WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1;',
                    [rule.name]
                )[0];
                if (!plRow) {
                    mergedDb.run('INSERT INTO playlists (name, search_norm) VALUES (?, ?);', [
                        rule.name.trim(),
                        normalizeSearchText(rule.name),
                    ]);
                    plRow = queryAll(mergedDb, 'SELECT last_insert_rowid() AS id;')[0];
                }
                for (const m of matchedSongs) {
                    const exists = queryAll(
                        mergedDb,
                        'SELECT 1 AS ok FROM playlists_songs WHERE playlist_id = ? AND song_id = ? LIMIT 1;',
                        [plRow.id, m.id]
                    )[0];
                    if (!exists) {
                        mergedDb.run(
                            'INSERT INTO playlists_songs (playlist_id, song_id) VALUES (?, ?);',
                            [plRow.id, m.id]
                        );
                    }
                }
            }
            mergedDb.run('COMMIT;');
        }

        mergedDb.run('BEGIN TRANSACTION;');
        sortPlaylistsAndSongsAlphabetically(mergedDb);
        populateDatabaseMeta(mergedDb, {
            layerId: 'merged-all',
            packName: 'merged-all',
            gitCommit,
        });
        mergedDb.run('COMMIT;');

        try {
            mergedDb.run('VACUUM;');
        } catch (err) {
            console.warn('⚠️  VACUUM skipped for merged database:', err.message || err);
        }

        const totalSongs = queryAll(mergedDb, 'SELECT COUNT(*) AS c FROM songs;')[0].c;
        const totalBands = queryAll(mergedDb, 'SELECT COUNT(*) AS c FROM bands;')[0].c;
        const mergedRawBytes = mergedDb.export();
        const mergedGzBytes = zlib.gzipSync(Buffer.from(mergedRawBytes), { level: 9 });
        const mergedOutRel = ensureGzPath(config.merged_output);
        const fullMergedPath = path.resolve(ROOT_DIR, mergedOutRel);
        fs.mkdirSync(path.dirname(fullMergedPath), { recursive: true });
        fs.writeFileSync(fullMergedPath, mergedGzBytes);
        console.log(
            `✅ Wrote merged database ${mergedOutRel} (${totalSongs} unique songs across ${totalBands} bands, ${formatByteSize(mergedGzBytes.length)} gz / ${formatByteSize(mergedRawBytes.length)} raw)`
        );
        mergedDb.close();
    }

    for (const db of builtDbs) {
        db.close();
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
    main().catch((err) => {
        console.error(err.message || err);
        process.exit(1);
    });
}
