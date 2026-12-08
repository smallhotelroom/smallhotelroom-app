/**
 * @file src/shared/fileExport.js
 * @version 1.0.0
 * Cross-platform file export helper for binary (.db) and text (.json) exports.
 * Uses Capacitor Filesystem + native Share Sheet on Android/iOS, and Blob download on Web/Desktop.
 */
import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

export const __version__ = '1.0.0';

function uint8ArrayToBase64(bytes) {
    const chunkSize = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunkSize) {
        const slice = bytes.subarray(i, i + chunkSize);
        binary += String.fromCharCode.apply(null, slice);
    }
    return btoa(binary);
}

export function sanitizeExportFileName(rawName, extension = '.db') {
    const cleaned = String(rawName || 'playlist')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64);
    const base = cleaned || 'playlist';
    const ext = extension.startsWith('.') ? extension : `.${extension}`;
    return base.toLowerCase().endsWith(ext.toLowerCase()) ? base : `${base}${ext}`;
}

export async function saveOrShareBinaryFile(
    bytes,
    fileName,
    {
        title = fileName,
        dialogTitle = `Export ${fileName}`,
        mimeType = 'application/x-sqlite3',
    } = {}
) {
    if (!(bytes instanceof Uint8Array)) {
        throw new Error('Export payload must be a Uint8Array.');
    }

    if (Capacitor.isNativePlatform()) {
        const base64Data = uint8ArrayToBase64(bytes);
        const written = await Filesystem.writeFile({
            path: fileName,
            data: base64Data,
            directory: Directory.Cache,
        });

        await Share.share({
            title,
            url: written.uri,
            dialogTitle,
        });
        return;
    }

    const blob = new Blob([bytes], { type: mimeType });
    const url = URL.createObjectURL(blob);
    try {
        const link = document.createElement('a');
        link.href = url;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
}
