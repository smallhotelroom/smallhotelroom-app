/**
 * @file src/components/songEditor/EditorToolbarAndLinter.jsx
 * @version 1.1.0
 * Sticky mobile quick-insert bar, one-tap double-space Auto-Fix, and collapsible live linter hints.
 */
import React from 'react';
import {
    AlertTriangle,
    ChevronDown,
    ChevronUp,
    Sparkles,
} from 'lucide-react';

export const __version__ = '1.1.0';

const quickBtnStyle = {
    padding: '5px 9px',
    borderRadius: 6,
    border: '1px solid var(--border-color)',
    background: 'var(--bg-surface)',
    color: 'var(--text-primary)',
    fontFamily: 'monospace',
    fontWeight: 700,
    fontSize: '0.8rem',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
};

export default function EditorToolbarAndLinter({
    onInsertAtCursor,
    spacingIssueCount,
    onAutoFixSpacing,
    lintWarnings,
    lintExpanded,
    onToggleLintExpanded,
}) {
    return (
        <>
            {/* Sticky Quick-Insert Bar for Mobile & Double-Space Helper */}
            <div
                style={{
                    position: 'sticky',
                    top: 0,
                    zIndex: 10,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    overflowX: 'auto',
                    background: 'var(--bg-primary)',
                    marginLeft: -14,
                    marginRight: -14,
                    marginBottom: 8,
                    padding: '8px 14px',
                    borderTop: '1px solid var(--border-color)',
                    borderBottom: '1px solid var(--border-color)',
                }}>
                <button
                    type="button"
                    style={quickBtnStyle}
                    title="Insert chord block ()"
                    onClick={() => onInsertAtCursor('(', ')')}>
                    ( )
                </button>
                <button
                    type="button"
                    style={quickBtnStyle}
                    title="Insert double-space chord separator"
                    onClick={() => onInsertAtCursor('  ')}>
                    ␣␣
                </button>
                <button
                    type="button"
                    style={quickBtnStyle}
                    title="Insert choir / backing vocal []"
                    onClick={() => onInsertAtCursor('[', ']')}>
                    [ ]
                </button>
                <button
                    type="button"
                    style={quickBtnStyle}
                    title="Insert custom chord fingerings section"
                    onClick={() => onInsertAtCursor('\n\n## Chords\n')}>
                    ## Chords
                </button>
                <button
                    type="button"
                    style={quickBtnStyle}
                    title="Insert translation or notes section"
                    onClick={() => onInsertAtCursor('\n\n## ')}>
                    ## Section
                </button>
                {spacingIssueCount > 0 && (
                    <button
                        type="button"
                        onClick={onAutoFixSpacing}
                        style={{
                            ...quickBtnStyle,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            background: 'var(--accent-color)',
                            color: '#ffffff',
                            borderColor: 'var(--accent-color)',
                            marginLeft: 'auto',
                        }}>
                        <Sparkles size={13} /> Fix Spaces ({spacingIssueCount})
                    </button>
                )}
            </div>

            {/* Non-blocking Live Linter Notice Bar */}
            {lintWarnings.length > 0 && (
                <div
                    style={{
                        marginBottom: 10,
                        borderRadius: 8,
                        border: '1px solid #f59e0b',
                        background: 'rgba(245, 158, 11, 0.1)',
                        fontSize: '0.8rem',
                        overflow: 'hidden',
                    }}>
                    <button
                        type="button"
                        onClick={onToggleLintExpanded}
                        style={{
                            width: '100%',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '7px 10px',
                            border: 'none',
                            background: 'transparent',
                            color: 'var(--text-primary)',
                            fontWeight: 700,
                            fontSize: '0.8rem',
                            cursor: 'pointer',
                            textAlign: 'left',
                        }}>
                        <span
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 6,
                            }}>
                            <AlertTriangle size={14} color="#d97706" />
                            {lintWarnings.length} linter hint
                            {lintWarnings.length === 1 ? '' : 's'} (you can still save)
                        </span>
                        {lintExpanded ? (
                            <ChevronUp size={14} />
                        ) : (
                            <ChevronDown size={14} />
                        )}
                    </button>
                    {lintExpanded && (
                        <div
                            style={{
                                padding: '0 10px 8px 10px',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 4,
                                color: 'var(--text-secondary)',
                            }}>
                            {lintWarnings.map((w, i) => (
                                <div key={i}>
                                    {w.line ? <strong>L{w.line}: </strong> : null}
                                    {w.message}
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}
        </>
    );
}
