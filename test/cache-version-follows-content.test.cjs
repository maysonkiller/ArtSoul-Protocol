const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');

/**
 * Classic runtime files are served from the site root with a hand-written
 * ?v=<n>, so a browser holds the previous copy until that number changes.
 *
 * avatar-dropdown.js and header-prepaint.js were edited five times in one day
 * while ?v= stayed at 48 and 2. Every one of those fixes was deployed and none
 * of them reached a browser that had already loaded the page - the fixes were
 * reported as not working, and they were not, because the old file was still
 * being executed.
 *
 * This pins each file's content to the version it is served under. Editing one
 * of them fails here until both the recorded hash and the ?v= in every page are
 * updated together, which is the only way the two can stay honest.
 */
const RUNTIME = {
  'src/features/discovery/discovery-service.js': { version: 3, sha256: 'd210af43c20e4f65' },
  'src/features/discovery/gallery-contract-runtime.js': { version: 7, sha256: 'f9a7d7e76d3c16c9' },
  'src/features/discovery/public-contract-runtime.js': { version: 5, sha256: '969682634ac69e29' },
  'unified-styles.css': { version: 111, sha256: 'e13479644238c4a4' },
  'mobile-no-motion.css': { version: 8, sha256: 'a537e6e853a4ab94' },
  'src/ui/themed-selects.js': { version: 3, sha256: '4bd40279cb547f54' },
  'src/ui/theme-manager.js': { version: 1, sha256: 'aba43648758927f8' },
  'src/ui/navigation-manager.js': { version: 8, sha256: '618e006edefcf241' },
  'src/ui/artwork-url.js': { version: 4, sha256: '48e73eece04d475c' },
  'src/ui/components/artwork-card.js': { version: 56, sha256: 'f6e7af1919bfe2f9' },
  'contracts-integration.js': { version: 26, sha256: '5ecf1e56e69c3e1a' },
  'modal-system.js': { version: 2, sha256: 'dc931033974954d0' },
  'webmcp-tools.js': { version: 51, sha256: '03c77ef1ca040fba' },
  'voice-phrase-bank.js': { version: 3, sha256: 'b0d57226d19bbb01' },
  'voice-commands.js': { version: 25, sha256: '70c350a91e8e2f9e' },
  'avatar-dropdown.js': { version: 77, sha256: '92f69d296aaa73b1' },
  'header-prepaint.js': { version: 12, sha256: '13b9bd8192b2ce51' },
  'data-prefetch.js': { version: 8, sha256: 'd4e86ec4413887b4' },
  'base-network.js': { version: 2, sha256: 'bc527f32ea3df5f9' },
  'storage-image.js': { version: 3, sha256: '99078de8e41f962d' }
};

const PAGES = fs.readdirSync('.').filter((n) => n.endsWith('.html'));

// Line endings are normalised before hashing. The repository stores these files
// with CRLF and a Linux checkout can present them as LF, so hashing the raw
// bytes passed on Windows and failed in CI for a file nobody had touched.
const CR = String.fromCharCode(13);

function shortHash(file) {
  const normalised = fs.readFileSync(file, 'utf8').split(CR).join('');
  return crypto.createHash('sha256').update(normalised, 'utf8').digest('hex').slice(0, 16);
}

function runtimeVersions(html, file) {
  const escaped = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const attribute = file.endsWith('.css') ? 'href' : 'src';
  const references = new RegExp(String.raw`\b${attribute}\s*=\s*(["'])/${escaped}(?:\?([^"']*))?\1`, 'g');
  return [...html.matchAll(references)].map(match => {
    const versions = new URLSearchParams(match[2] || '').getAll('v');
    return versions.length === 1 && /^\d+$/.test(versions[0]) ? Number(versions[0]) : null;
  });
}

function assertRuntimeVersion(html, page, file, expectedVersion) {
  for (const version of runtimeVersions(html, file)) {
    assert.equal(version, expectedVersion, `${page} loads ${file} at v=${version}, expected v=${expectedVersion}`);
  }
}

test('a changed runtime file forces its cache version to change with it', () => {
  for (const [file, expected] of Object.entries(RUNTIME)) {
    assert.equal(
      shortHash(file), expected.sha256,
      `${file} changed. Bump its ?v= in every page that loads it, and record the new hash here. ` +
      `Otherwise browsers keep running the old copy and the fix appears not to work.`
    );
  }
});

test('every page agrees on the version of every runtime file', () => {
  for (const [file, expected] of Object.entries(RUNTIME)) {
    for (const page of PAGES) {
      const html = fs.readFileSync(page, 'utf8');
      assertRuntimeVersion(html, page, file, expected.version);
    }
  }
});

test('on-demand command imports use the same card policy version as page scripts', () => {
  const file = 'src/ui/components/artwork-card.js';
  const match = fs.readFileSync('webmcp-tools.js', 'utf8').match(/import\('\/src\/ui\/components\/artwork-card\.js\?v=(\d+)'\)/);
  assert.ok(match, 'non-card command pages must reuse the shared action policy');
  assert.equal(Number(match[1]), RUNTIME[file].version, 'commands must not load an obsolete card policy');
});

test('public browsing loads the same contract adapter version as the other pages', () => {
  const shared = 'src/features/discovery/public-contract-runtime.js';
  const loader = fs.readFileSync(shared, 'utf8');
  assert.ok(loader.includes(`'/contracts-integration.js?v=${RUNTIME['contracts-integration.js'].version}'`));
  const gallery = fs.readFileSync('src/features/discovery/gallery-contract-runtime.js', 'utf8');
  assert.ok(gallery.includes(`'./public-contract-runtime.js?v=${RUNTIME[shared].version}'`));
});

test('no page loads one of these without a version at all', () => {
  for (const file of Object.keys(RUNTIME)) {
    for (const page of PAGES) {
      assert.ok(!runtimeVersions(fs.readFileSync(page, 'utf8'), file).includes(null),
        `${page} loads ${file} with no ?v=, so it can never be invalidated`);
    }
  }
});

test('version guard rejects a stale v15 reference when v16 is required', () => {
  const file = 'src/ui/components/artwork-card.js';
  const reference = version => `<script src="/${file}?v=${version}" defer></script>`;
  assert.doesNotThrow(() => assertRuntimeVersion(reference(16), 'fixture.html', file, 16));
  assert.throws(() => assertRuntimeVersion(reference(15), 'fixture.html', file, 16), /at v=15, expected v=16/);
  assert.throws(() => assertRuntimeVersion(reference(16) + reference(15), 'fixture.html', file, 16), /expected v=16/);
});

test('runtime matching handles bare references, quote styles and escaped filename characters', () => {
  const file = 'src/ui/components/artwork-card.js';
  for (const reference of [`<script src="/${file}"></script>`, `<script src='/${file}?v=oops'></script>`, `<script src="/${file}?v=16&v=15"></script>`]) {
    assert.throws(() => assertRuntimeVersion(reference, 'fixture.html', file, 16), /at v=null/);
  }
  assert.deepEqual(runtimeVersions(`<script src='/${file}?v=16'></script>`, file), [16]);
  assert.deepEqual(runtimeVersions('<script src="/src/ui/components/artwork-cardXjs?v=15"></script>', file), []);
  assert.deepEqual(runtimeVersions('<script src="/runtime/[core]+.js?v=16"></script>', 'runtime/[core]+.js'), [16]);
  assert.deepEqual(runtimeVersions('<script src="/runtime/coreXjs?v=15"></script>', 'runtime/[core]+.js'), []);
});
