import { cp, copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { version as ethersVersion } from 'ethers';
import { reownFrameCompatibility } from './scripts/reown-frame-compatibility.mjs';
import { inlineCriticalFirstPaint } from './scripts/critical-first-paint.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(root, 'dist');
const ethersAsset = `/assets/ethers-${ethersVersion}.min.js`;
const ethersPackage = path.join(root, 'node_modules/ethers');
const ethersBrowserFile = path.join(ethersPackage, 'dist/ethers.min.js');

const pageInputs = {
    index: 'index.html',
    gallery: 'gallery.html',
    artwork: 'artwork.html',
    profile: 'profile.html',
    upload: 'upload.html',
    'collection-builder': 'collection-builder.html',
    admin: 'admin.html',
    'docs-protocol': 'docs-protocol.html',
    'wallet-test': 'wallet-test.html',
    'visual-lab': 'visual-lab.html',
    'generate-favicon': 'generate-favicon.html'
};

const legacyRootAssets = [
    '1080x360.png',
    'ai-ui-styles.css',
    'artsoul-social-preview-v2.png',
    'ARTSOULlogo-clean.png',
    'ARTSOULlogo.png',
    'artwork-card-fixes.css',
    'avatar-dropdown.js',
    'header-prepaint.js',
    'data-prefetch.js',
    'storage-image.js',
    'base-network.js',
    'button-effects.css',
    'contracts-config.js',
    'contracts-integration.js',
    // default-avatar.png deliberately lives in publicDir instead of here. It is
    // the one neutral account avatar, referenced by the identical literal URL
    // '/default-avatar.png' from every static header shell AND from the legacy
    // avatar-dropdown.js. Copying it as a legacy root asset made Vite ALSO emit
    // a hashed /assets/default-avatar-<hash>.png and rewrite the HTML to it, so
    // the built pages and the component disagreed about the same picture: the
    // component saw a "different" src, rewrote the already-rendered image and
    // forced a second request plus a blank bitmap frame on every page load.
    // Seasonal visual preview, copied verbatim. No contract or wallet changes.
    'artsoul-seasonal-preview.css',
    'artsoul-seasonal-preview.js',
    'design-system.css',
    'favicon.jpg',
    'ipfs-client.js',
    'mobile-no-motion.css',
    'mobile-responsive.css',
    'modal-system.js',
    'oauth-integration.js',
    'performance-optimizations.css',
    'simplified-ui.css',
    'styles.css',
    // Compiled by `npm run build:css` before vite runs; replaces the Tailwind
    // Play CDN the pages used to load at runtime.
    'tailwind-build.css',
    'supabase-auth.js',
    // Agent tools. A classic deferred script like the other root assets, so it
    // is copied verbatim rather than bundled into a page entry.
    'webmcp-tools.js',
    // Voice commands. The same shape as the agent tools, which it drives.
    'voice-phrase-bank.js',
    'voice-commands.js',
    'theme-sync.js',
    'ui-core.css',
    'unified-styles.css'
];

const legacyClientTrees = [
    'src/ai',
    'src/config',
    'src/core',
    'src/features',
    'src/services',
    'src/ui'
];

const legacyClientFiles = [
    'src/index.js',
    'src/services-index.js'
];

async function copyRelative(relativePath) {
    const source = path.join(root, relativePath);
    const destination = path.join(outDir, relativePath);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(source, destination);
}

export function prioritizePublicPageEntry(html, page) {
    if (!['gallery.html', 'profile.html', 'artwork.html'].includes(page)) return html;
    const name = page.slice(0, -5);
    const entry = html.match(new RegExp(`<script type="module"[^>]*src="/assets/${name}-[^"<>]+\\.js"[^>]*><\\/script>`))?.[0];
    const legacy = html.match(/<script type="module"[^>]*src="\/(?:contracts-integration|src\/features\/discovery\/gallery-contract-runtime)\.js(?:\?[^"<>]*)?"[^>]*><\/script>/)?.[0];
    if (!entry || !legacy || html.indexOf(entry) < html.indexOf(legacy)) return html;
    // Public projections do not need the legacy ethers/service graph. Keep
    // earlier classic scripts in place and let the public page evaluate first.
    return html.replace(entry, '').replace(legacy, `${entry}\n    ${legacy}`);
}

// First paint must not depend on a 380KB shared CSS response, particularly on
// iOS tab restoration. This is a tiny build-time inline shell; no runtime fetch,
// duplicate theme hex or change to the full stylesheet.
function inlineCriticalFirstPaintPlugin() {
    return {
        name: 'inline-critical-first-paint',
        transformIndexHtml: {
            order: 'pre',
            async handler(html) {
                const shared = await readFile(path.join(root, 'unified-styles.css'), 'utf8');
                // Resolve the header before the first paint without a parser-blocking request.
                const bridge = /<script src="\/header-prepaint\.js\?v=\d+"><\/script>/;
                if (bridge.test(html)) {
                    const prepaint = await readFile(path.join(root, 'header-prepaint.js'), 'utf8');
                    html = html.replace(bridge, () => '<script data-header-prepaint>\n' + prepaint + '\n</script>');
                }
                return inlineCriticalFirstPaint(html, shared);
            }
        }
    };
}

function inlineSharedHeaderAvatar() {
    return {
        name: 'inline-shared-header-avatar',
        transformIndexHtml: {
            order: 'pre',
            async handler(html) {
                const source = '<img data-avatar-image src="/default-avatar.png"';
                if (!html.includes(source)) return html;
                // The guest shell must not wait for an image request on reload.
                // Keep the existing bitmap and its logical URL; only its delivery
                // changes. This hook runs in dev and build, before Vite parses HTML.
                const bitmap = await readFile(path.join(root, 'public/default-avatar.png'));
                return html.replace(source,
                    `<img data-avatar-image src="data:image/png;base64,${bitmap.toString('base64')}" data-avatar-source="/default-avatar.png"`);
            }
        }
    };
}

function keepLegacyRuntimeModulesSeparate() {
    return {
        name: 'keep-legacy-runtime-modules-separate',
        apply: 'build',
        transformIndexHtml: {
            order: 'pre',
            handler(html) {
                return html.replace(
                    /<script type="module"([^>]*)><\/script>/g,
                    (scriptTag, attributes) => {
                        // Wallet entry points must be processed by Vite so the
                        // pinned SDK graph ships as same-origin chunks instead
                        // of hundreds of runtime CDN module requests.
                        const isBundledEntry = /src="\/(?:src\/entries\/|appkit-init\.js|wallet-runtime-loader\.js|wallet-test\.js)/.test(attributes);
                        if (isBundledEntry) return scriptTag;
                        return `<script type="application/x-artsoul-module" data-artsoul-legacy-module${attributes}></script>`;
                    }
                );
            }
        },
        async closeBundle() {
            await Promise.all(Object.values(pageInputs).map(async (page) => {
                const outputPath = path.join(outDir, page);
                const output = await readFile(outputPath, 'utf8');
                await writeFile(
                    outputPath,
                    prioritizePublicPageEntry(output.replaceAll(
                        'type="application/x-artsoul-module" data-artsoul-legacy-module',
                        'type="module"'
                    ), page)
                );
            }));
        }
    };
}

function copyLegacyRuntimeAssets() {
    return {
        name: 'copy-legacy-runtime-assets',
        apply: 'build',
        async closeBundle() {
            await Promise.all([...legacyRootAssets, ...legacyClientFiles].map(copyRelative));
            await copyFile(ethersBrowserFile, path.join(outDir, ethersAsset));
            await copyFile(path.join(ethersPackage, 'LICENSE.md'), path.join(outDir, 'assets/ethers-' + ethersVersion + '-LICENSE.txt'));
            // Keep old shared links compatible without retaining a second banner source.
            await copyFile(path.join(root, 'artsoul-social-preview-v2.png'),
                path.join(outDir, 'artsoul-social-preview.png'));
            await copyFile(path.join(root, 'artsoul-social-preview-v2.png'),
                path.join(outDir, 'artsoul-social-preview-v3.png'));
            await Promise.all(legacyClientTrees.map(async (relativePath) => {
                const destination = path.join(outDir, relativePath);
                await mkdir(path.dirname(destination), { recursive: true });
                await cp(path.join(root, relativePath), destination, { recursive: true });
            }));

            const outputPages = new Set(await readdir(outDir));
            for (const page of Object.values(pageInputs)) {
                if (!outputPages.has(page)) throw new Error(`Missing built page: ${page}`);
            }
        }
    };
}

// Put social metadata ahead of the large inline first-paint stylesheet so
// crawlers that read only an initial HTML window can discover the full card.
// Keep the original image bytes and old URLs; use a fresh cache key for shares.
function socialPreviewMetadataPlugin() {
    return {
        name: 'artsoul-social-preview-metadata',
        apply: 'build',
        transformIndexHtml: {
            order: 'post',
            handler(html) {
                const headEnd = html.indexOf('</head>');
                if (headEnd < 0) throw new Error('Social metadata: missing head');
                const head = html.slice(0, headEnd);
                const tags = [];
                const rest = head.replace(/^[ \t]*(<meta\b[^>\r\n]*\b(?:property|name)=["'](?:og:|twitter:)[^>\r\n]*>)[ \t]*\r?$/gmi, (_, tag) => {
                    tags.push(tag.replace('https://artsoulprotocol.com/artsoul-social-preview-v2.png', 'https://artsoulprotocol.com/artsoul-social-preview-v3.png'));
                    return '';
                });
                if (!tags.length) return html;
                const charset = /<meta\s+charset=["']utf-8["'][^>]*>/i;
                if (!charset.test(rest)) throw new Error('Social metadata: missing UTF-8 declaration');
                return rest.replace(charset, match => match + '\n    ' + tags.join('\n    ')) + html.slice(headEnd);
            }
        }
    };
}

// An additive, build-only preview layer for all 11 multi-page entry points.
function seasonalPreviewOnlyPlugin() {
    // Include the light rail in the initial document so it paints with the header.
    const bulbs = Array.from({length: 30}, (_, index) => {
        const x = ((index + 0.5) * 100 / 30).toFixed(2);
        const delay = (-index * 0.21).toFixed(2);
        return `<span class="as-bulb" style="--x:${x}%;--bulb:var(--seasonal-bulb-${index % 5 + 1});--delay:${delay}s"></span>`;
    }).join('');
    const rail = `<div id="as-header-ornament" aria-hidden="true"><span class="as-wire"></span>${bulbs}</div>`;
    return {
        name: 'artsoul-solstice-preview-only',
        apply: 'build',
        transformIndexHtml: {
            order: 'post',
            handler(html) {
                if (!html.includes('</head>') || !html.includes('</body>')) {
                    throw new Error('Solstice preview: expected complete HTML document');
                }
                if (html.includes('artsoul-seasonal-preview.js')) return html;
                return html.replace('</head>',
                    '<link rel="stylesheet" href="/artsoul-seasonal-preview.css?v=93">\n</head>')
                    .replace('<div class="home-spotlight ', '<section id="as-solstice-scene" aria-label="ArtSoul New Year light installation"><div></div><canvas id="as-tree-canvas" aria-hidden="true" width="255" height="226"></canvas></section><div class="home-spotlight ')
                    .replace('</header>', rail + '</header><div id="as-countdown-ribbon" role="timer" aria-label="Countdown to New Year in Warsaw"></div>')
                    .replace(/<body\b[^>]*>(?:\s*<script>document\.body\.classList\.add\([^<]+<\/script>)?/i, body => body + '<script>(function(){var mode="newyear";try{var saved=localStorage.getItem("artsoul_seasonal_preview_mode");if(saved==="original"||saved==="winter")mode=saved}catch{}document.body.dataset.asSeason=document.documentElement.dataset.asSeason=mode})()</script>')
                    .replace('</body>',
                        '<script src="/artsoul-seasonal-preview.js?v=93" defer></script>\n</body>');
            }
        }
    };
}

// Match the hosted artwork route when serving the site locally.
function serveArtworkPage(server) {
    server.middlewares.use((request, _response, next) => {
        if (request.method === 'GET' || request.method === 'HEAD') {
            request.url = request.url?.replace(/^\/artwork\/[1-9]\d*\/?(?=\?|$)/, '/artwork.html');
        }
        next();
    });
}

export default defineConfig({
    appType: 'mpa',
    resolve: { alias: { [ethersAsset]: ethersBrowserFile } },
    optimizeDeps: { rolldownOptions: { plugins: [reownFrameCompatibility()] } },
    plugins: [
        reownFrameCompatibility(), react(),
        { name: 'local-artwork-route', configureServer: serveArtworkPage, configurePreviewServer: serveArtworkPage },
        inlineCriticalFirstPaintPlugin(), inlineSharedHeaderAvatar(), keepLegacyRuntimeModulesSeparate(), copyLegacyRuntimeAssets(), seasonalPreviewOnlyPlugin(), socialPreviewMetadataPlugin()
    ],
    build: {
        outDir,
        emptyOutDir: true,
        manifest: true,
        license: { fileName: 'third-party-licenses.txt' },
        sourcemap: false,
        target: 'es2020',
        rollupOptions: {
            input: {
                ...Object.fromEntries(Object.entries(pageInputs).map(([name, page]) => [name, path.join(root, page)])),
                'supabase-client': path.join(root, 'supabase-client.js')
            },
            output: {
                // Preserve the staff, collection and help pages' existing
                // module URL while Vite resolves its deferred authentication SDK.
                entryFileNames: chunk => chunk.name === 'supabase-client' ? 'supabase-client.js' : 'assets/[name]-[hash].js',
                manualChunks(id) {
                    if (id.includes('node_modules/react') || id.includes('node_modules/react-dom')) {
                        return 'vendor-react';
                    }
                }
            },
            onwarn(warning, warn) {
                if (warning.message.includes('can\'t be bundled without type="module" attribute')) return;
                warn(warning);
            }
        }
    }
});
