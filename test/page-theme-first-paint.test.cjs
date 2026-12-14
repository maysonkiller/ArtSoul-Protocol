const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

const pages = ['index', 'gallery', 'artwork', 'profile', 'upload', 'collection-builder', 'admin', 'docs-protocol'];

test('both creation routes identify the Create section before scripts or wallet login', () => {
    for (const page of ['upload', 'collection-builder']) {
        const html = fs.readFileSync(`${page}.html`, 'utf8');
        const nav = html.match(/<nav[^>]*site-primary-nav[\s\S]*?<\/nav>/)?.[0];
        assert.ok(nav, `${page} has native primary navigation`);
        const current = [...nav.matchAll(/<a\b([^>]*\baria-current="(?:page|location)"[^>]*)>(.*?)<\/a>/g)];
        assert.equal(current.length, 1, `${page} marks one section`);
        assert.equal(current[0][2], 'Create');
        assert.match(current[0][1], /href="\/upload"/);
    }
});
function element(...initial) {
    const classes = new Set(initial);
    return { classList: {
        add: (...names) => names.forEach(name => classes.add(name)),
        remove: (...names) => names.forEach(name => classes.delete(name)),
        contains: name => classes.has(name)
    } };
}

for (const page of pages) {
    test(`${page} paints its saved theme before any visible body content or deferred runtime`, () => {
        const html = fs.readFileSync(`${page}.html`, 'utf8');
        const headScript = html.match(/<script>([\s\S]*?)<\/script>/)[1];
        const bodyStart = html.indexOf('>', html.indexOf('<body')) + 1;
        const firstBodyScript = html.slice(bodyStart).match(/^\s*<script>([\s\S]*?)<\/script>/)?.[1];
        assert.ok(firstBodyScript, 'the body must inherit the selected theme before its header is parsed');
        for (const saved of ['classic', 'future', 'invalid', null, 'storage-denied']) {
            const document = {
                documentElement: element('wallet-state-resolving'),
                body: element('protocol-admin-page')
            };
            const context = vm.createContext({ document, localStorage: {
                getItem: key => {
                    if (saved === 'storage-denied') throw new Error('Storage unavailable');
                    return key === 'artsoul_theme' ? saved : null;
                }
            } });
            vm.runInContext(headScript, context);
            vm.runInContext(firstBodyScript, context);
            const expected = saved === 'future' ? 'future' : 'classic';
            assert.equal(document.body.classList.contains(expected), true);
            assert.equal(document.documentElement.classList.contains(expected), true);
            assert.equal(document.body.classList.contains('protocol-admin-page'), true);
            assert.equal(document.documentElement.classList.contains('wallet-state-resolving'), true);
        }
    });
}

test('a page entry reads the prepaint theme while DOMContentLoaded is still waiting', () => {
    const listeners = {};
    const document = {
        readyState: 'loading', documentElement: element('future'),
        body: element('future', 'protocol-admin-page'),
        addEventListener: (name, listener) => { listeners[name] = listener; },
        getElementById: () => null
    };
    const window = {};
    vm.runInNewContext(fs.readFileSync('src/ui/theme-manager.js', 'utf8'), {
        document, window, console: { log() {}, error() {} },
        localStorage: { getItem: () => 'future', setItem() {} }
    });
    assert.equal(window.ThemeManager.getTheme(), 'future', 'initial React render must not use Classic');
    assert.equal(window.ThemeSync.getTheme(), 'future');
    listeners.DOMContentLoaded();
    assert.equal(window.ThemeManager.getTheme(), 'future');
    assert.equal(document.body.classList.contains('protocol-admin-page'), true);
    window.ThemeManager.setTheme('classic');
    assert.equal(window.ThemeManager.getTheme(), 'classic', 'explicit theme changes still take effect');
});

test('theme-dependent React entries initialize from the prepaint theme', () => {
    for (const page of ['gallery', 'artwork', 'profile']) {
        const entry = fs.readFileSync(`src/entries/${page}.jsx`, 'utf8');
        assert.match(entry, /const \[theme, setTheme\] = useState\(\(\) => window\.ThemeSync\?\.getTheme\(\) \|\| 'classic'\)/, page);
    }
});

test('page fonts do not replace already painted fallback text after a slow download', () => {
    const fontCss = fs.readFileSync('src/styles/inter.css', 'utf8');
    const faces = [...fontCss.matchAll(/@font-face\s*\{([^}]+)\}/g)];
    assert.equal(faces.length, 7);
    for (const [, face] of faces) {
        assert.match(face, /font-weight: 300 700;/);
        assert.match(face, /font-display: optional;/);
        const path = face.match(/url\((\/fonts\/inter-v21\/inter-[a-z-]+\.woff2)\)/)[1];
        assert.equal(fs.readFileSync('public' + path).toString('ascii', 0, 4), 'wOF2', path);
    }
    for (const page of [...pages, 'visual-lab']) {
        const html = fs.readFileSync(`${page}.html`, 'utf8');
        assert.doesNotMatch(html, /fonts\.(googleapis|gstatic)\.com/, page);
        assert.equal((html.match(/href="\/src\/styles\/inter\.css"/g) || []).length, 1, page);
        assert.match(html, /rel="preload" href="\/fonts\/inter-v21\/inter-latin\.woff2" as="font" type="font\/woff2" crossorigin/, page);
    }
});

test('the first paint already has seasonal controls and a reserved countdown slot', () => {
    const vite = fs.readFileSync('vite.config.js', 'utf8');
    const js = fs.readFileSync('artsoul-seasonal-preview.js', 'utf8');
    const css = fs.readFileSync('artsoul-seasonal-preview.css', 'utf8');
    assert.match(vite, /<script data-header-prepaint>/);
    assert.match(vite, /<\/header><div id="as-countdown-ribbon"/);
    assert.match(js, /DOC\.getElementById\('as-countdown-ribbon'\)/);
    assert.doesNotMatch(js.match(/const selectors=\[([\s\S]*?)\];/)[1], /site-header|site-primary-nav/);
    assert.doesNotMatch(js, /syncAccount\(|as-living-account-host/);
    assert.match(css, /\.site-header-actions :is\(\.site-search-button,\.artsoul-voice-button,\.notification-inbox > \.notification-toggle,\.site-theme-toggle\)/);
    assert.match(css, /@media \(min-width:1001px\) and \(hover:hover\) and \(pointer:fine\) \{\s*body\[data-as-season="newyear"\] \.site-header \.site-header-shell/);
    assert.doesNotMatch(css, /#as-scene-button\s*\{[^}]*position:\s*fixed/, 'The seasonal control must not cover artwork cards or their controls');
    assert.match(css, /#as-scene-panel\s*\{[^}]*max-height:[^}]*overflow-y: auto/, 'Panel contents remain reachable in landscape');
    assert.doesNotMatch(css, /\.site-header-shell\{padding-top:(?:29|38)px/);
});

test('slow routes paint the real heading before the module without enabling placeholder actions', () => {
    for (const [page, text] of [['profile', 'Connect your wallet to view your profile'], ['docs-protocol', 'How it works'], ['admin', 'Admin panel']]) {
        const html = fs.readFileSync(page + '.html', 'utf8');
        const entry = fs.readFileSync('src/entries/' + page + '.jsx', 'utf8');
        const early = html.split('/src/entries/' + page + '.jsx')[0].split('id="app"')[1];
        assert.ok(early.includes(text + '</h1>') && entry.includes(text + '</h1>'), page);
        assert.match(early, /aria-busy="true"/);
        if (page === 'profile') {
            const guest = early.split('id="profileGuestFrame"')[1].split('</template>')[0];
            assert.match(guest, /<button [^>]+disabled>Connect Wallet<\/button>/);
            assert.match(early, /viewAddress \|\| walletHint[\s\S]*else if \(app\)[\s\S]*getElementById\('profileGuestFrame'\)/);
        } else assert.doesNotMatch(early, /<button|<input|<form/);
    }
});
