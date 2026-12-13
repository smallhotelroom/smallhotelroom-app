/**
 * @file src/components/SearchBar.jsx
 * @version 1.3.0
 * Shared accent-insensitive multi-token search bar with 120ms input debounce
 * and optional `?` search-dork helper bar with tappable filter chips.
 */
import React, { useEffect, useRef, useState } from 'react';
import { HelpCircle, X } from 'lucide-react';

export const __version__ = '1.3.0';

const DORK_CHIPS = [
    { insert: 'key:', label: 'key:G' },
    { insert: 'capo', label: 'capo' },
    { insert: '-capo', label: '-capo' },
    { insert: 'drop:', label: 'drop:2' },
    { insert: 'bpm:', label: 'bpm:90-120' },
    { insert: 'duration:<3:30', label: 'duration:<3:30' },
    { insert: 'tuning', label: 'tuning' },
    { insert: 'lang:', label: 'lang:es' },
    { insert: 'time:', label: 'time:3/4' },
    { insert: 'has:spotify', label: 'has:spotify' },
    { insert: 'lyrics:', label: 'lyrics:' },
];

export default function SearchBar({
    value,
    onChange,
    onClear,
    onClose,
    placeholder = 'Search...',
    showDorksHelp = false,
}) {
    const [localValue, setLocalValue] = useState(value);
    const [helpOpen, setHelpOpen] = useState(false);
    const inputRef = useRef(null);

    useEffect(() => {
        setLocalValue(value);
    }, [value]);

    useEffect(() => {
        if (localValue === value) {
            return;
        }
        // Clear immediately when emptied, otherwise debounce 120ms for smooth 60fps typing
        if (localValue === '') {
            onChange('');
            return;
        }
        const timer = setTimeout(() => {
            onChange(localValue);
        }, 120);
        return () => clearTimeout(timer);
    }, [localValue, value, onChange]);

    const handleClear = () => {
        if (localValue === '') {
            if (onClose) {
                setHelpOpen(false);
                onClose();
            }
            return;
        }
        setLocalValue('');
        if (onClear) {
            onClear();
        } else {
            onChange('');
        }
        if (inputRef.current) {
            inputRef.current.focus();
        }
    };

    const handleInsertChip = (snippet) => {
        const trimmed = localValue.trimEnd();
        const next = trimmed ? `${trimmed} ${snippet}` : snippet;
        setLocalValue(next);
        onChange(next);
        if (inputRef.current) {
            inputRef.current.focus();
        }
    };

    const isEmpty = localValue === '';

    return (
        <div style={{ flexShrink: 0 }}>
            <div className="search-bar" style={{ gap: 6 }}>
                <input
                    ref={inputRef}
                    className="search-input"
                    autoFocus
                    placeholder={placeholder}
                    value={localValue}
                    onChange={(e) => setLocalValue(e.target.value)}
                />
                {showDorksHelp && (
                    <button
                        type="button"
                        className="icon-btn"
                        title="Search filters & operators"
                        aria-label="Search filters"
                        onClick={() => setHelpOpen((prev) => !prev)}
                        style={{
                            color: helpOpen
                                ? 'var(--accent-color)'
                                : 'var(--text-secondary)',
                        }}>
                        <HelpCircle size={18} />
                    </button>
                )}
                <button
                    type="button"
                    className="icon-btn"
                    title={isEmpty && onClose ? 'Close search' : 'Clear search'}
                    aria-label={isEmpty && onClose ? 'Close search' : 'Clear search'}
                    onClick={handleClear}>
                    <X size={18} />
                </button>
            </div>

            {showDorksHelp && helpOpen && (
                <div
                    style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        gap: 6,
                        padding: '8px 12px',
                        borderBottom: '1px solid var(--border-color)',
                        background: 'var(--bg-surface)',
                        fontSize: '0.74rem',
                    }}>
                    <span
                        style={{
                            color: 'var(--text-secondary)',
                            fontWeight: 600,
                            marginRight: 2,
                        }}>
                        Filters (prefix - to exclude):
                    </span>
                    {DORK_CHIPS.map((chip) => (
                        <button
                            key={chip.label}
                            type="button"
                            onClick={() => handleInsertChip(chip.insert)}
                            style={{
                                padding: '3px 8px',
                                borderRadius: 999,
                                border: '1px solid var(--border-color)',
                                background: 'var(--bg-primary)',
                                color: 'var(--text-primary)',
                                fontWeight: 700,
                                fontSize: '0.72rem',
                                cursor: 'pointer',
                            }}>
                            {chip.label}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
