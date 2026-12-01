#!/usr/bin/env node
/**
 * @file scripts/import-gp.mjs
 * @version 1.1.0
 * CLI tool to convert Guitar Pro (.gp, .gp5, .gp4, .gp3, .gpx) files into
 * Small Hotel Room Markdown (.md) song files.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGpScore, listTracks, parseGpFile } from './gp/gpParser.mjs';
import { formatSongMarkdown } from './gp/mdFormatter.mjs';
import {
  parseFrontmatterFile,
  validateFrontmatter,
  validateMarkdownSections,
} from '../src/shared/songSchema.js';

export const __version__ = '1.1.0';

const GP_EXTENSIONS = new Set(['.gp', '.gp5', '.gp4', '.gp3', '.gpx']);

function getArgValue(args, flag) {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag && i + 1 < args.length) return args[i + 1];
    if (args[i].startsWith(`${flag}=`)) return args[i].slice(flag.length + 1);
  }
  return null;
}

function sanitizeFileSegment(str) {
  return String(str || '')
    .replace(/[<>:"/\\|?*]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function deriveOutputFilename(inputPath, metadata) {
  const base = path.basename(inputPath, path.extname(inputPath));
  if (base.includes(' - ')) return `${base}.md`;
  const artist = sanitizeFileSegment(metadata.artist);
  const title = sanitizeFileSegment(metadata.title);
  if (artist && title) return `${artist} - ${title}.md`;
  return `${base}.md`;
}

function printHelp() {
  console.log(`
Small Hotel Room — Guitar Pro Importer (v${__version__})

Usage:
  node scripts/import-gp.mjs <file-or-dir> [options]

Options:
  --list-tracks                  Inspect tracks in a GP file and exit
  --track <index|name>           Select a specific track (default: auto-detect rhythm guitar)
  --chord-source <auto|chords|tab>
                                 Where to read harmony from (default: auto)
                                   auto   = explicit GP 'A' chords, fallback to tab notes
                                   chords = only explicit GP 'A' chords (carried across non-rest bars)
                                   tab    = ignore GP chord labels, infer strictly from tab frets
  --output <file|dir>            Output .md file or directory (default: alongside input)
  --group-size <n>               Bars per (...) group (default: 4)
  --groups-per-line <n>          Chord groups per line (default: 2)
  --enable-sections              Emit [Section] markers from GP rehearsal marks (default: off)
  --no-lyrics                    Skip rough-draft lyrics extraction
  --stdout                       Print generated Markdown to stdout instead of writing a file
  -h, --help                     Show this help
`);
}

async function processSingleFile(filePath, opts) {
  if (opts.listTracks) {
    const score = await loadGpScore(filePath);
    const tracks = listTracks(score);
    console.log(`\nTracks in ${path.basename(filePath)}:`);
    for (const t of tracks) {
      console.log(
        `  [${t.index}] ${t.name} | ${t.stringCount} strings | capo:${t.capo} | chords:${t.chordCount} | polyBeats:${t.polyphonicBeats} | lyrics:${t.lyricCount} | ${t.tuning}`
      );
    }
    return;
  }

  const parsed = await parseGpFile(filePath, {
    trackSelector: opts.track,
    chordSource: opts.chordSource,
  });
  const md = formatSongMarkdown(parsed, {
    groupSize: opts.groupSize,
    groupsPerLine: opts.groupsPerLine,
    enableSections: opts.enableSections,
    includeLyrics: !opts.noLyrics,
  });

  // Self-validate against Small Hotel Room schema
  const { data, bodyStartLine, content } = parseFrontmatterFile(md);
  const outName = deriveOutputFilename(filePath, parsed.metadata);
  const fmErrors = validateFrontmatter(data, path.basename(outName, '.md'));
  const secErrors = validateMarkdownSections(content, bodyStartLine, data.tuning || null);

  if (opts.stdout) {
    process.stdout.write(md);
  } else {
    let targetPath;
    if (opts.output) {
      const resolvedOut = path.resolve(opts.output);
      if (opts.isBatch || (fs.existsSync(resolvedOut) && fs.statSync(resolvedOut).isDirectory())) {
        fs.mkdirSync(resolvedOut, { recursive: true });
        targetPath = path.join(resolvedOut, outName);
      } else {
        fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
        targetPath = resolvedOut;
      }
    } else {
      targetPath = path.join(path.dirname(filePath), outName);
    }

    fs.writeFileSync(targetPath, md, 'utf8');
    console.log(
      `✅ ${path.basename(filePath)} -> ${targetPath} (track: [${parsed.trackInfo.index}] ${parsed.trackInfo.name}, source: ${parsed.chordSource})`
    );
  }

  for (const err of fmErrors) {
    console.warn(`⚠️  [Frontmatter] ${err}`);
  }
  for (const err of secErrors) {
    console.warn(`⚠️  [Section L${err.line}] ${err.message}`);
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }

  const inputArg = args.find((a) => !a.startsWith('-'));
  if (!inputArg) {
    console.error('❌ Missing input file or directory.');
    process.exit(1);
  }

  const resolvedInput = path.resolve(inputArg);
  if (!fs.existsSync(resolvedInput)) {
    console.error(`❌ Input not found: ${resolvedInput}`);
    process.exit(1);
  }

  const opts = {
    listTracks: args.includes('--list-tracks'),
    track: getArgValue(args, '--track'),
    chordSource: getArgValue(args, '--chord-source') || 'auto',
    output: getArgValue(args, '--output'),
    groupSize: parseInt(getArgValue(args, '--group-size') || '4', 10),
    groupsPerLine: parseInt(getArgValue(args, '--groups-per-line') || '2', 10),
    enableSections: args.includes('--enable-sections'),
    noLyrics: args.includes('--no-lyrics'),
    stdout: args.includes('--stdout'),
    isBatch: false,
  };

  const stat = fs.statSync(resolvedInput);
  if (stat.isDirectory()) {
    opts.isBatch = true;
    const files = fs
      .readdirSync(resolvedInput)
      .filter((f) => GP_EXTENSIONS.has(path.extname(f).toLowerCase()))
      .sort();

    if (files.length === 0) {
      console.log(`ℹ️  No Guitar Pro files found in ${resolvedInput}`);
      return;
    }

    for (const f of files) {
      await processSingleFile(path.join(resolvedInput, f), opts);
    }
  } else {
    await processSingleFile(resolvedInput, opts);
  }
}

const __filename = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error(`❌ ${err.message || err}`);
    process.exit(1);
  });
}
