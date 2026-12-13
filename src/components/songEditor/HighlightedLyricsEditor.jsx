/**
 * @file src/components/songEditor/HighlightedLyricsEditor.jsx
 * @version 1.0.0
 * Native `<textarea>` layered over a scroll-synced syntax-highlighted `<pre>` backdrop.
 * Preserves 1:1 character metrics (color & background only, zero font-weight/padding shifts)
 * for accurate mobile IME & caret alignment across Android WebView and desktop browsers.
 */
import React, { forwardRef, useEffect, useMemo, useRef, useState } from 'react';
import {
    CHORD_GROUP_DELIMITER_REGEX,
    DIRECTIVE_PAREN_REGEX,
    FINGERING_SECTION_HEADER_REGEX,
    NOTES_SECTION_HEADER_REGEX,
    SECTION_HEADER_REGEX,
} from '../../shared/songSchema.js';
import {
    isValidParenChordGroup,
    parseChordToken,
} from '../../shared/chordTransposer';
import {
    isStandaloneChordLine,
    stripOuterPunctuation,
} from '../../shared/crawlerTransposer';
import { suggestDoubleSpaceChordFix } from '../../shared/songEditorUtils';

export const __version__ = '1.0.0';

function renderLyricSegmentWithChoir(text, choirColor, baseKey, choirState) {
    if (!text) return null;

    if (!choirState.inChoir && !text.includes('[')) {
        return <span key={baseKey}>{text}</span>;
    }

    const parts = [];
    let cursor = 0;
    let subIdx = 0;
    let inChoir = choirState.inChoir;

    while (cursor < text.length) {
        if (inChoir) {
            const closeIdx = text.indexOf(']', cursor);
            if (closeIdx === -1) {
                parts.push(
                    <span key={`${baseKey}-c-${subIdx++}`} style={{ color: choirColor }}>
                        {text.slice(cursor)}
                    </span>
                );
                cursor = text.length;
            } else {
                parts.push(
                    <span key={`${baseKey}-c-${subIdx++}`} style={{ color: choirColor }}>
                        {text.slice(cursor, closeIdx + 1)}
                    </span>
                );
                cursor = closeIdx + 1;
                inChoir = false;
            }
        } else {
            const openIdx = text.indexOf('[', cursor);
            if (openIdx === -1) {
                parts.push(
                    <span key={`${baseKey}-t-${subIdx++}`}>{text.slice(cursor)}</span>
                );
                cursor = text.length;
            } else {
                if (openIdx > cursor) {
                    parts.push(
                        <span key={`${baseKey}-t-${subIdx++}`}>
                            {text.slice(cursor, openIdx)}
                        </span>
                    );
                }
                cursor = openIdx;
                inChoir = true;
            }
        }
    }

    choirState.inChoir = inChoir;
    return <span key={baseKey}>{parts}</span>;
}

function renderStandaloneChordLine(lineText, palette, lineKey) {
    const nodes = [];
    const tokenRegex = /(\S+)|(\s+)/g;
    let match;
    let tokIdx = 0;

    while ((match = tokenRegex.exec(lineText)) !== null) {
        const [, rawWord, spaceRun] = match;
        if (spaceRun) {
            nodes.push(<span key={`${lineKey}-s-${tokIdx++}`}>{spaceRun}</span>);
        } else if (rawWord) {
            const { prefix, core, suffix } = stripOuterPunctuation(rawWord);
            if (
                core &&
                prefix + core + suffix === rawWord &&
                parseChordToken(core) !== null
            ) {
                if (prefix) {
                    nodes.push(<span key={`${lineKey}-p-${tokIdx++}`}>{prefix}</span>);
                }
                nodes.push(
                    <span
                        key={`${lineKey}-c-${tokIdx++}`}
                        style={{ color: palette.chord }}>
                        {core}
                    </span>
                );
                if (suffix) {
                    nodes.push(<span key={`${lineKey}-x-${tokIdx++}`}>{suffix}</span>);
                }
            } else {
                nodes.push(<span key={`${lineKey}-w-${tokIdx++}`}>{rawWord}</span>);
            }
        }
    }
    return nodes;
}

function renderFingeringLine(lineText, palette, lineKey) {
    if (/^\s*#/.test(lineText)) {
        return (
            <span key={lineKey} style={{ color: 'var(--text-secondary)' }}>
                {lineText}
            </span>
        );
    }

    let codePart = lineText;
    let commentPart = '';
    const commentMatch = /(\s+#.*)$/.exec(lineText);
    if (commentMatch) {
        codePart = lineText.slice(0, commentMatch.index);
        commentPart = commentMatch[1];
    }

    const colonIdx = codePart.indexOf(':');
    if (colonIdx === -1) {
        return (
            <span key={lineKey}>
                {codePart}
                {commentPart && (
                    <span style={{ color: 'var(--text-secondary)' }}>{commentPart}</span>
                )}
            </span>
        );
    }

    const left = codePart.slice(0, colonIdx);
    const right = codePart.slice(colonIdx + 1);

    const instMatch = /(\s+\((?:guitar|gtr|uke|ukulele)\)\s*)$/i.exec(left);
    const chordPart = instMatch ? left.slice(0, instMatch.index) : left;
    const instPart = instMatch ? instMatch[1] : '';

    const quoteMatch = /(\s+["'][^"']+["']\s*)$/.exec(right);
    const fretsPart = quoteMatch ? right.slice(0, quoteMatch.index) : right;
    const labelPart = quoteMatch ? quoteMatch[1] : '';

    return (
        <span key={lineKey}>
            <span style={{ color: palette.chord }}>{chordPart}</span>
            {instPart && <span style={{ color: palette.modifier }}>{instPart}</span>}
            <span style={{ color: palette.parenSymbol }}>:</span>
            {fretsPart && <span style={{ color: palette.modifier }}>{fretsPart}</span>}
            {labelPart && <span style={{ color: palette.choir }}>{labelPart}</span>}
            {commentPart && (
                <span style={{ color: 'var(--text-secondary)' }}>{commentPart}</span>
            )}
        </span>
    );
}

function renderParenChordGroup(chordGroup, palette, baseKey) {
    const innerTokens = [];
    let remaining = chordGroup;
    let innerDone = false;
    let tokIdx = 0;

    while (!innerDone) {
        const delimiter = CHORD_GROUP_DELIMITER_REGEX.exec(remaining);
        if (delimiter !== null) {
            const treatable = remaining.slice(0, delimiter.index);
            const delimStr = delimiter[0];
            remaining = remaining.slice(delimiter.index + delimStr.length);
            if (delimiter.index === 0) {
                innerTokens.push(
                    <span
                        key={`${baseKey}-m-${tokIdx++}`}
                        style={{ color: palette.modifier }}>
                        {delimStr}
                    </span>
                );
                continue;
            }
            innerTokens.push(
                <span key={`${baseKey}-c-${tokIdx++}`} style={{ color: palette.chord }}>
                    {treatable}
                </span>
            );
            innerTokens.push(
                <span
                    key={`${baseKey}-m-${tokIdx++}`}
                    style={{ color: palette.modifier }}>
                    {delimStr}
                </span>
            );
            continue;
        }
        if (remaining.length > 0) {
            innerTokens.push(
                <span key={`${baseKey}-c-${tokIdx++}`} style={{ color: palette.chord }}>
                    {remaining}
                </span>
            );
        }
        innerDone = true;
    }

    return (
        <span
            key={baseKey}
            style={{ backgroundColor: palette.parenBg, borderRadius: 3 }}>
            <span style={{ color: palette.parenSymbol }}>(</span>
            {innerTokens}
            <span style={{ color: palette.parenSymbol }}>)</span>
        </span>
    );
}

function buildHighlightedNodes(rawText, palette) {
    const normalized = String(rawText || '').replace(/\r\n/g, '\n');
    const lines = normalized.split('\n');
    const choirState = { inChoir: false };
    let sectionType = 'main';
    const output = [];

    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
        const lineText = lines[lineIdx];
        const lineKey = `el-${lineIdx}`;

        if (lineText.startsWith('##')) {
            choirState.inChoir = false;
            const headerMatch = SECTION_HEADER_REGEX.exec(lineText);
            if (headerMatch) {
                const title = headerMatch[1].trim();
                if (FINGERING_SECTION_HEADER_REGEX.test(title)) {
                    sectionType = 'fingerings';
                } else if (NOTES_SECTION_HEADER_REGEX.test(title)) {
                    sectionType = 'notes';
                } else {
                    sectionType = 'translation';
                }
            }
            output.push(
                <span key={lineKey} style={{ color: palette.directive }}>
                    {lineText}
                </span>
            );
        } else if (sectionType === 'fingerings') {
            output.push(renderFingeringLine(lineText, palette, lineKey));
        } else if (sectionType === 'notes') {
            output.push(<span key={lineKey}>{lineText}</span>);
        } else {
            if (!lineText.trim()) {
                choirState.inChoir = false;
            }

            if (!lineText.includes('(') && isStandaloneChordLine(lineText)) {
                output.push(
                    <span key={lineKey}>
                        {renderStandaloneChordLine(lineText, palette, lineKey)}
                    </span>
                );
            } else {
                const lineNodes = [];
                const re = /\((.+?)\)/g;
                let match;
                let outerLastIndex = 0;
                let segIdx = 0;

                while ((match = re.exec(lineText)) !== null) {
                    const chordGroup = match[1];
                    const isDirectiveGroup = DIRECTIVE_PAREN_REGEX.test(chordGroup);
                    const isValidChords =
                        !isDirectiveGroup && isValidParenChordGroup(chordGroup);
                    const hasSpacingIssue =
                        !isDirectiveGroup &&
                        !isValidChords &&
                        Boolean(suggestDoubleSpaceChordFix(chordGroup));

                    if (!isDirectiveGroup && !isValidChords && !hasSpacingIssue) {
                        continue;
                    }

                    const matchStart = re.lastIndex - match[0].length;
                    if (matchStart > outerLastIndex) {
                        lineNodes.push(
                            renderLyricSegmentWithChoir(
                                lineText.slice(outerLastIndex, matchStart),
                                palette.choir,
                                `${lineKey}-seg-${segIdx++}`,
                                choirState
                            )
                        );
                    }

                    if (isDirectiveGroup) {
                        lineNodes.push(
                            <span
                                key={`${lineKey}-dir-${segIdx++}`}
                                style={{ color: palette.directive }}>
                                ({chordGroup})
                            </span>
                        );
                    } else if (hasSpacingIssue) {
                        lineNodes.push(
                            <span
                                key={`${lineKey}-warn-${segIdx++}`}
                                style={{
                                    color: '#d97706',
                                    backgroundColor: 'rgba(245, 158, 11, 0.16)',
                                    textDecoration: 'underline wavy #f59e0b',
                                    borderRadius: 3,
                                }}>
                                ({chordGroup})
                            </span>
                        );
                    } else {
                        lineNodes.push(
                            renderParenChordGroup(
                                chordGroup,
                                palette,
                                `${lineKey}-grp-${segIdx++}`
                            )
                        );
                    }

                    outerLastIndex = re.lastIndex;
                }

                if (outerLastIndex < lineText.length) {
                    lineNodes.push(
                        renderLyricSegmentWithChoir(
                            lineText.slice(outerLastIndex),
                            palette.choir,
                            `${lineKey}-tail`,
                            choirState
                        )
                    );
                }

                output.push(<span key={lineKey}>{lineNodes}</span>);
            }
        }

        if (lineIdx < lines.length - 1) {
            output.push('\n');
        }
    }

    if (normalized.endsWith('\n')) {
        output.push(' ');
    }

    return output;
}

const HighlightedLyricsEditor = forwardRef(function HighlightedLyricsEditor(
    { value, onChange, palette, fontSize = 14, placeholder = '' },
    forwardedRef
) {
    const backdropRef = useRef(null);
    const localTextareaRef = useRef(null);
    const [focused, setFocused] = useState(false);

    const setTextareaRefs = (el) => {
        localTextareaRef.current = el;
        if (typeof forwardedRef === 'function') {
            forwardedRef(el);
        } else if (forwardedRef) {
            forwardedRef.current = el;
        }
    };

    const highlightedContent = useMemo(
        () => buildHighlightedNodes(value, palette),
        [value, palette]
    );

    const syncScroll = () => {
        if (backdropRef.current && localTextareaRef.current) {
            backdropRef.current.scrollTop = localTextareaRef.current.scrollTop;
            backdropRef.current.scrollLeft = localTextareaRef.current.scrollLeft;
        }
    };

    useEffect(() => {
        syncScroll();
    }, [value]);

    const sharedLayerStyle = {
        margin: 0,
        padding: '12px',
        border: 'none',
        width: '100%',
        minHeight: '42vh',
        fontFamily:
            'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
        fontSize: `${fontSize}px`,
        lineHeight: 1.5,
        letterSpacing: 'normal',
        tabSize: 4,
        whiteSpace: 'pre-wrap',
        wordWrap: 'break-word',
        overflowWrap: 'break-word',
        boxSizing: 'border-box',
        overflowY: 'scroll',
        overflowX: 'hidden',
    };

    return (
        <div
            style={{
                position: 'relative',
                width: '100%',
                borderRadius: 8,
                border: focused
                    ? '1px solid var(--accent-color)'
                    : '1px solid var(--border-color)',
                background: 'var(--bg-surface)',
                overflow: 'hidden',
                boxSizing: 'border-box',
            }}>
            <pre
                ref={backdropRef}
                aria-hidden="true"
                style={{
                    ...sharedLayerStyle,
                    position: 'absolute',
                    inset: 0,
                    height: '100%',
                    pointerEvents: 'none',
                    userSelect: 'none',
                    color: 'var(--text-primary)',
                    background: 'transparent',
                    zIndex: 1,
                }}>
                {value ? (
                    highlightedContent
                ) : (
                    <span style={{ color: 'var(--text-secondary)', opacity: 0.65 }}>
                        {placeholder}
                    </span>
                )}
            </pre>

            <textarea
                ref={setTextareaRefs}
                aria-label="Song lyrics and chords"
                value={value}
                onChange={(e) => onChange(e.target.value)}
                onScroll={syncScroll}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                spellCheck={false}
                style={{
                    ...sharedLayerStyle,
                    position: 'relative',
                    display: 'block',
                    background: 'transparent',
                    color: 'transparent',
                    caretColor: 'var(--text-primary)',
                    resize: 'vertical',
                    outline: 'none',
                    zIndex: 2,
                }}
            />
        </div>
    );
});

export default HighlightedLyricsEditor;
