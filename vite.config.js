/**
 * @file vite.config.js
 * @version 1.3.0
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export const __version__ = '1.3.0';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export default defineConfig({
    plugins: [react()],
    resolve: {
        alias: {
            '@shr-shared': path.resolve(__dirname, 'src/shared'),
        },
    },
    build: {
        rollupOptions: {
            output: {
                manualChunks(id) {
                    if (!id.includes('node_modules')) {
                        return undefined;
                    }
                    if (
                        id.includes('/node_modules/react/') ||
                        id.includes('/node_modules/react-dom/') ||
                        id.includes('/node_modules/scheduler/')
                    ) {
                        return 'react-vendor';
                    }
                    if (id.includes('/node_modules/sql.js/')) {
                        return 'sql-vendor';
                    }
                    if (
                        id.includes('/node_modules/lucide-react/') ||
                        id.includes('/node_modules/react-icons/')
                    ) {
                        return 'icons-vendor';
                    }
                    if (id.includes('/node_modules/@capacitor/')) {
                        return 'capacitor-vendor';
                    }
                    return undefined;
                },
            },
        },
    },
});
