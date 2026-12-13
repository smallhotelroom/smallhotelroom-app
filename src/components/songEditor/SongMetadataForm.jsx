/**
 * @file src/components/songEditor/SongMetadataForm.jsx
 * @version 1.0.0
 * Memoized primary + collapsible extra metadata fields for SongEditorScreen.
 */
import React, { memo } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';

export const __version__ = '1.0.0';

const inputStyle = {
    width: '100%',
    padding: '8px 10px',
    borderRadius: 7,
    border: '1px solid var(--border-color)',
    background: 'var(--bg-primary)',
    color: 'var(--text-primary)',
    fontSize: '0.9rem',
    boxSizing: 'border-box',
};

const labelStyle = {
    display: 'block',
    fontSize: '0.75rem',
    fontWeight: 700,
    color: 'var(--text-secondary)',
    marginBottom: 4,
};

function SongMetadataForm({
    form,
    existingBands,
    moreMetaOpen,
    onToggleMoreMeta,
    onUpdateField,
}) {
    return (
        <>
            {/* Primary Metadata */}
            <div
                style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: 10,
                    marginBottom: 10,
                }}>
                <div>
                    <label style={labelStyle}>Song Title *</label>
                    <input
                        type="text"
                        placeholder="e.g. Small Hotel Room"
                        value={form.name}
                        onChange={(e) => onUpdateField('name', e.target.value)}
                        style={inputStyle}
                    />
                </div>
                <div>
                    <label style={labelStyle}>Band / Artist *</label>
                    <input
                        type="text"
                        list="shr-bands-datalist"
                        placeholder="e.g. Small Hotel Room"
                        value={form.band_name}
                        onChange={(e) => onUpdateField('band_name', e.target.value)}
                        style={inputStyle}
                    />
                    <datalist id="shr-bands-datalist">
                        {existingBands.map((b) => (
                            <option key={b} value={b} />
                        ))}
                    </datalist>
                </div>
            </div>

            <div
                style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(4, 1fr)',
                    gap: 8,
                    marginBottom: 10,
                }}>
                <div>
                    <label style={labelStyle}>Key</label>
                    <input
                        type="text"
                        placeholder="G / Em"
                        value={form.key}
                        onChange={(e) => onUpdateField('key', e.target.value)}
                        style={inputStyle}
                    />
                </div>
                <div>
                    <label style={labelStyle}>Capo / Drop</label>
                    <input
                        type="number"
                        placeholder="2 or -2"
                        value={form.capo}
                        onChange={(e) => onUpdateField('capo', e.target.value)}
                        style={inputStyle}
                    />
                </div>
                <div>
                    <label style={labelStyle}>BPM</label>
                    <input
                        type="number"
                        placeholder="120"
                        value={form.bpm}
                        onChange={(e) => onUpdateField('bpm', e.target.value)}
                        style={inputStyle}
                    />
                </div>
                <div>
                    <label style={labelStyle}>Tuning</label>
                    <input
                        type="text"
                        placeholder="D A D G B E"
                        value={form.tuning}
                        onChange={(e) => onUpdateField('tuning', e.target.value)}
                        style={inputStyle}
                    />
                </div>
            </div>

            {/* Collapsible Extra Metadata */}
            <button
                type="button"
                onClick={onToggleMoreMeta}
                style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '8px 10px',
                    marginBottom: moreMetaOpen ? 10 : 12,
                    borderRadius: 7,
                    border: '1px solid var(--border-color)',
                    background: 'var(--bg-surface)',
                    color: 'var(--text-secondary)',
                    fontSize: '0.82rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                }}>
                <span>More Metadata (Album, Duration, Links, Featuring...)</span>
                {moreMetaOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </button>

            {moreMetaOpen && (
                <div
                    style={{
                        display: 'grid',
                        gridTemplateColumns: '1fr 1fr',
                        gap: 10,
                        padding: 10,
                        marginBottom: 12,
                        borderRadius: 8,
                        border: '1px solid var(--border-color)',
                        background: 'var(--bg-surface)',
                    }}>
                    <div>
                        <label style={labelStyle}>Album</label>
                        <input
                            type="text"
                            value={form.album}
                            onChange={(e) => onUpdateField('album', e.target.value)}
                            style={inputStyle}
                        />
                    </div>
                    <div>
                        <label style={labelStyle}>Duration (M:SS)</label>
                        <input
                            type="text"
                            placeholder="3:45"
                            value={form.duration}
                            onChange={(e) => onUpdateField('duration', e.target.value)}
                            style={inputStyle}
                        />
                    </div>
                    <div>
                        <label style={labelStyle}>Time Signature</label>
                        <input
                            type="text"
                            placeholder="4/4"
                            value={form.time_signature}
                            onChange={(e) =>
                                onUpdateField('time_signature', e.target.value)
                            }
                            style={inputStyle}
                        />
                    </div>
                    <div>
                        <label style={labelStyle}>Language</label>
                        <input
                            type="text"
                            placeholder="en / es"
                            value={form.lang}
                            onChange={(e) => onUpdateField('lang', e.target.value)}
                            style={inputStyle}
                        />
                    </div>
                    <div>
                        <label style={labelStyle}>Author</label>
                        <input
                            type="text"
                            value={form.author}
                            onChange={(e) => onUpdateField('author', e.target.value)}
                            style={inputStyle}
                        />
                    </div>
                    <div>
                        <label style={labelStyle}>Writer</label>
                        <input
                            type="text"
                            value={form.writer}
                            onChange={(e) => onUpdateField('writer', e.target.value)}
                            style={inputStyle}
                        />
                    </div>
                    <div>
                        <label style={labelStyle}>Featuring (; separated)</label>
                        <input
                            type="text"
                            placeholder="Artist A; Artist B"
                            value={form.featuring}
                            onChange={(e) => onUpdateField('featuring', e.target.value)}
                            style={inputStyle}
                        />
                    </div>
                    <div>
                        <label style={labelStyle}>Init Note</label>
                        <input
                            type="text"
                            placeholder="G4"
                            value={form.init_note}
                            onChange={(e) => onUpdateField('init_note', e.target.value)}
                            style={inputStyle}
                        />
                    </div>
                    <div>
                        <label style={labelStyle}>Spotify URL or ID</label>
                        <input
                            type="text"
                            value={form.spotify}
                            onChange={(e) => onUpdateField('spotify', e.target.value)}
                            style={inputStyle}
                        />
                    </div>
                    <div>
                        <label style={labelStyle}>YouTube URL or ID</label>
                        <input
                            type="text"
                            value={form.youtube}
                            onChange={(e) => onUpdateField('youtube', e.target.value)}
                            style={inputStyle}
                        />
                    </div>
                    <div>
                        <label style={labelStyle}>Track #</label>
                        <input
                            type="number"
                            value={form.track}
                            onChange={(e) => onUpdateField('track', e.target.value)}
                            style={inputStyle}
                        />
                    </div>
                    <div>
                        <label style={labelStyle}>License</label>
                        <input
                            type="text"
                            value={form.license}
                            onChange={(e) => onUpdateField('license', e.target.value)}
                            style={inputStyle}
                        />
                    </div>
                </div>
            )}
        </>
    );
}

export default memo(SongMetadataForm);
