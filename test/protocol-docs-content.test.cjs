const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {createHash} = require('node:crypto');
const React = require('react');
const {renderToStaticMarkup} = require('react-dom/server');

// Rendered section baselines started at 03f7134 and include approved copy changes.
// They preserve all text, semantic elements and classes without copying the content.
const original = [
  ['what-is-artsoul', 'What Is ArtSoul?', '9f3cd5a56bcbe84fb377ebfba037ccc2ff40aefcab5320d1bd189614b97aec6a'],
  ['auctions', 'Discovery-First Auctions', 'd92083cd203c512044b1338a52b196e133f771a4f5cadcb176e7ed5a9faa2c22'],
  ['deposits', 'Deposit-Based Bidding', '53c37e63db6f822569382e1e33fff05e51a11154bb64c6592f04fcd5a187e62a'],
  ['publishing', 'Publishing Artwork', 'd7f2bd3b09fe51f91091a4f3f10395c351c30ea707f27d06d2aa90a2895cf0c5'],
  ['ai-guidance', 'AI Value Guidance', 'fad48945282f4119dde7aa88e8aa2339399fabffd8eb59f46dbe9c8c6823649d'],
  ['wallets-network', 'Wallets and Network', 'f3dd1ba32045e946e87366272d6bb27720825789420f2f09c05621fccf6a8172'],
  ['fees', 'Fees and Economics', 'b424d31a180dd86b01b7de0f7c5d5e6937735369dd65318ac3bd045e428fe4e0'],
  ['trust-community', 'Trust and Community Signals', '9a4355ff62f507d10a9278aeb97cf70ff42f8fda05cc4d9fb14ab21287230093'],
  ['discovery', 'Discovery Ranking', 'b285e9a58f6ae58c61d886437145e2e6ff4e739a59696e48d4de503b91185d87'],
  ['settlement', 'Settlement and Lazy Minting', 'b651cdbe02ee3e6c3d7d7aa5d9edf0e20ddce0b398f40ab0e0698fe98a5056dd'],
  ['reauctioning', 'Re-Auctioning', 'c9d1df9ae2dbfbfd370f7e66344c8723889f60c2f2609643e5a51f92c35e29bd'],
  ['provenance-resale', 'Provenance and Resale', '935a3b4eb49a87e02975e84173051cd7f638f56582bcded493db2a80fcd4bab5'],
  ['safety', 'Reports and Copyright', 'd0a0143658691a4997c8695d511d4326372d34eb520963ce6c2034e4c3a2654c'],
  ['faq', 'Frequently Asked Questions', '7812b5bd7459a4c238a46d799aa8ddc99d1967a72c7e62bd3c769c4d6e2ee35f']
];
let compiled;
async function components(runtime = React, bindings = {}) {
  const [{transformWithOxc}, {PROTOCOL_DOC_SECTIONS: sections}, aura] = await Promise.all([
    import('vite'), import('../src/content/protocol-docs.js'), import('../src/ui/components/aura-frame.js')
  ]);
  const source = [fs.readFileSync('src/ui/components/verification-mark.jsx','utf8').replace('export function', 'function'),
    fs.readFileSync('src/entries/docs-protocol.jsx', 'utf8')].join('\n')
    .replace(/^import .*;\r?$/gm, '')
    .replace(/createRoot\(document.getElementById\('app'\)\).render\(<ProtocolDocsApp \/>\);/, '');
  compiled ||= (await transformWithOxc(source, 'docs-content-fixture.jsx', {jsx: {runtime: 'classic'}})).code;
  const scope = {React: runtime, sections, ...aura, ...bindings};
  vm.runInNewContext(compiled + ';this.Block=ProtocolBlock;this.Section=ProtocolSection;this.App=ProtocolDocsApp;', scope);
  return scope;
}

test('shared documentation preserves every section ID, title and its original order', async () => {
  const {sections} = await components();
  assert.deepEqual(sections.filter(section => !['collection-verification', 'nft-frames', 'roadmap', 'genesis-grants', 'support'].includes(section.id))
    .map(section => [section.id, section.title]), original.map(([id, title]) => [id, title]));
  assert.equal(new Set(sections.map(section => section.id)).size, sections.length);
  const data = fs.readFileSync('src/content/protocol-docs.js', 'utf8');
  assert.doesNotMatch(data, /^\s*import\b/m, 'search can load the plain content without a UI runtime');
});

test('original documentation sections retain their rendered content', async () => {
  const {sections, Block} = await components();
  for (const [id, , expected] of original) {
    const section = sections.find(item => item.id === id);
    const html = renderToStaticMarkup(React.createElement(React.Fragment, null,
      section.blocks.map((block, key) => React.createElement(Block, {block, key}))));
    assert.equal(createHash('sha256').update(html).digest('hex'), expected, id);
  }
});

test('the public guide offers local self-help, private reporting and a user-initiated email draft', async () => {
  const {searchSiteContent} = await import('../src/features/search/site-content-search.js');
  const {sections, Section} = await components();
  const support = sections.find(section => section.id === 'support');
  const html = renderToStaticMarkup(React.createElement(Section, {section: support, isOpen: true}));
  const official = /^Contact: (mailto:[^\s]+)$/m.exec(fs.readFileSync('public/.well-known/security.txt', 'utf8'))[1];
  const address = official.slice('mailto:'.length);
  const securityDraft = official + '?subject=Security%20report';
  assert.deepEqual([...html.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map(([,href, label]) => [href,label]), [
    ['/docs-protocol#faq', 'Read the frequently asked questions'], [official, 'Email ' + address],
    [securityDraft, 'Email a security report to ' + address]
  ]);
  assert.match(html, /opens a draft in your mail app/);
  assert.doesNotMatch(html, /<form|<input|<textarea/);
  for (const filename of ['index.html','visual-lab.html']) {
    assert.deepEqual([...fs.readFileSync(filename,'utf8').matchAll(/href="(mailto:[^"]+)"/g)].map(match => match[1]), [official]);
  }
  assert.match(fs.readFileSync('src/entries/docs-protocol.jsx', 'utf8'), /href="#support">Get help or contact ArtSoul/);
  assert.equal(searchSiteContent('contact support', 'docs').docs.items[0].url, '/docs-protocol#support');
  const h = await harness('#support');
  h.render();
  assert.equal(h.values[0].support, true);
  for (const draft of [official, securityDraft]) {
    h.click(draft, { preventDefault() { assert.fail('the email draft must use native navigation'); } });
  }
  assert.equal(h.window.location.hash, '#support');
});

test('the public roadmap opens from search and contents at the same accessible Guide section', async () => {
  const {searchSiteContent} = await import('../src/features/search/site-content-search.js');
  const {sections, Section} = await components();
  const section = sections.find(item => item.id === 'roadmap');
  const html = renderToStaticMarkup(React.createElement(Section, {section, isOpen: true}));
  assert.match(html, /href="\/gallery"/);
  assert.match(html, /href="\/collection-builder"/);
  assert.doesNotMatch(html, /Snapshot A|two weeks in advance/i);
  for (const query of ['roadmap', 'empty catalog', 'independent security audit']) {
    const results = searchSiteContent(query, 'docs').docs.items;
    assert.equal(results.find(item => item.id === section.id)?.url, '/docs-protocol#roadmap');
  }
  const h = await harness('#roadmap');
  h.render();
  assert.equal(h.values[0].roadmap, true);
  assert.equal(h.focuses.at(-1).id, 'roadmap');
  h.selectTopic('faq'); h.render();
  h.selectTopic('roadmap'); h.render();
  assert.equal(h.window.location.hash, '#roadmap');
});

test('Genesis eligibility is discoverable in search and linked from profile help before the pilot', async () => {
  const {searchSiteContent} = await import('../src/features/search/site-content-search.js');
  const {sections, Section} = await components();
  const section = sections.find(item => item.id === 'genesis-grants');
  const html = renderToStaticMarkup(React.createElement(Section, {section, isOpen: true}));
  assert.match(html, /separate pilot after ordinary trading is stable/);
  assert.match(html, /Testnet activity does not qualify/);
  assert.deepEqual(section.blocks.find(block => block.type === 'table').rows.map(([category]) => category),
    ['Founder', 'Team and contributors', 'Mainnet activity', 'Community']);
  const query = searchSiteContent('Genesis eligibility', 'docs').docs.items;
  assert.ok(query.some(item => item.url === '/docs-protocol#genesis-grants'));
  assert.match(fs.readFileSync('src/entries/profile.jsx', 'utf8'), /ContextHelp topic="genesis"/);
  assert.match(fs.readFileSync('src/ui/context-help.jsx', 'utf8'), /\/docs-protocol#genesis-grants/);
});

test('the collection gallery links to a readable key for the origin mark', async () => {
  const {sections, Section} = await components();
  const section = sections.find(item => item.id === 'collection-verification');
  const html = renderToStaticMarkup(React.createElement(Section, {section, isOpen: true}));
  assert.match(html, /<svg[^>]*class="artsoul-verification-mark"[^>]*aria-hidden="true"/);
  assert.match(html, /Example blue check for a verified collection origin/);
  assert.match(html, /Collection covers are in development/);
  assert.match(section.text, /one collection contract on one network/);
  assert.match(section.text, /profile name and wallet/);
  assert.match(section.text, /revoked/);
  assert.match(section.text, /Sales volume plays no part/);
  assert.match(section.text, /Any artist or project team.*without a blue check or Partner status/);
  assert.match(section.text, /marketplace to transfer an NFT comes from its owner’s wallet/);
  assert.match(fs.readFileSync('src/entries/gallery.jsx', 'utf8'), new RegExp('href="/docs-protocol#' + section.id + '"'));
});

test('the NFT frame guide uses the full caption and theme-aware frame for each designation', async () => {
  const {sections, Section, auraFrameClassName} = await components();
  const section = sections.find(item => item.id === 'nft-frames');
  const html = renderToStaticMarkup(React.createElement(Section, {section, isOpen: true}));
  assert.match(html, /<figcaption>Frame examples<\/figcaption><dl>/);
  for (const [kind, name] of [['platform','ArtSoul'], ['founder','ArtSoul Founder'], ['genesis','ArtSoul Genesis'], ['partner','ArtSoul Partner']]) {
    assert.ok(html.includes('<dt class="protocol-frame-example ' + auraFrameClassName(kind) + '"><span>' + name + '</span>'));
    assert.ok(html.includes('data-word="' + name + '"'));
  }
  assert.match(section.text, /Base mainnet/);
  assert.match(section.text, /without a confirmed match keep their standard frame/);
  assert.match(section.text, /reduced motion keeps the labels still/i);
});

test('searchable text comes from the same visible paragraphs, table cells, lists and FAQ', async () => {
  const {sections, Block} = await components();
  const plain = html => html.replace(/<span class="artsoul-aura-caption"[^>]*>.*?<\/artsoul-aura-track><\/span>/g, '')
    .replace(/<[^>]*>/g, ' ').replace(/&#x([a-f0-9]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
  for (const section of sections) {
    const html = section.blocks.map(block => renderToStaticMarkup(React.createElement(Block, {block}))).join(' ');
    assert.equal(section.text, plain(html), section.id);
  }
});

test('shared blocks render text safely and retain table and ordered-list semantics', async () => {
  const {Block, Section, sections} = await components();
  const html = renderToStaticMarkup(React.createElement(Block, {block: {type: 'paragraph', text: '<script>alert(1)</script>'}}));
  assert.match(html, /&lt;script&gt;/); assert.doesNotMatch(html, /<script>/);
  const fees = renderToStaticMarkup(React.createElement(Section, {section: sections.find(section => section.id === 'fees'), isOpen: true}));
  assert.match(fees, /aria-expanded="true" aria-controls="fees-content"/);
  assert.match(fees, /<thead><tr><th>/); assert.match(fees, /<tbody><tr><td>/);
  const closed = renderToStaticMarkup(React.createElement(Section, {section: sections[0], isOpen: false}));
  assert.match(closed, /id="what-is-artsoul-content"[^>]*hidden=""/);
});

async function harness(hash = '', theme = 'future') {
  const values = [], effects = [], layoutEffects = [], layoutDeps = [], frames = new Map(), scrolls = [], focuses = [], navigationEvents = [], layoutAtScroll = [], windowEvents = new Map(), documentEvents = new Map();
  let index = 0, layoutIndex = 0, frameId = 0, mounted = false, committedOpen = {};
  const window = {location: new URL('https://artsoul.example/docs-protocol' + hash),
    addEventListener: (name, fn) => windowEvents.set(name, fn), removeEventListener: name => windowEvents.delete(name)};
  const pushed = [];
  window.history = {state: null, pushState(state, title, url) {window.location.hash = url; pushed.push(url);}};
  const document = {documentElement: {classList: {contains: value => value === theme}}, getElementById: id => ({
      scrollIntoView: options => { scrolls.push({id, ...options}); navigationEvents.push(`scroll:${id}`); layoutAtScroll.push({id, open: Boolean(committedOpen[id])}); },
      querySelector: selector => selector === '.protocol-section-trigger' ? {
        focus: options => { focuses.push({id, ...options}); navigationEvents.push(`focus:${id}`); }
      } : null
    }),
    addEventListener: (name, fn) => documentEvents.set(name, fn), removeEventListener: name => documentEvents.delete(name)};
  const scope = await components({...React,
    useState(initial) {const slot = index++; if (!(slot in values)) values[slot] = typeof initial === 'function' ? initial() : initial;
      return [values[slot], next => {values[slot] = typeof next === 'function' ? next(values[slot]) : next;}];},
    useEffect: fn => {if (!mounted) effects.push(fn);},
    useLayoutEffect(fn, deps) {
      const slot = layoutIndex++;
      if (!layoutDeps[slot] || deps.some((value, i) => !Object.is(value, layoutDeps[slot][i]))) layoutEffects.push(fn);
      layoutDeps[slot] = deps;
    }
  }, {window, document, URL, requestAnimationFrame: fn => {frames.set(++frameId, fn); return frameId;}, cancelAnimationFrame: id => frames.delete(id)});
  const result = {window, values, frames, scrolls, focuses, navigationEvents, layoutAtScroll, windowEvents, documentEvents, pushed,
    render() {
      index = 0; layoutIndex = 0;
      const view = scope.App();
      committedOpen = {...values[0]};
      for (const effect of layoutEffects.splice(0)) effect();
      return view;
    },
    flush() {for (const [id, fn] of frames) {frames.delete(id); fn();}},
    hash(value) {window.location.hash = value; windowEvents.get('hashchange')();},
    click(href, extra = {}, linkExtra = {}) {documentEvents.get('click')({button: 0, preventDefault() {},
      target: {closest: () => ({href, target: '', hasAttribute: () => false, closest: () => null, ...linkExtra})}, ...extra});},
    selectTopic(id, flags = {}) {
      const link = findElement(this.render(), element => element.type === 'a' && element.props.href === '#' + id);
      assert.ok(link, 'contents includes a shareable link for ' + id);
      this.click(new URL(link.props.href, window.location.href).href, flags, {closest: selector => selector === '#protocolSideNav'});
    }
  };
  result.render(); mounted = true; result.cleanup = effects.map(fn => fn());
  return result;
}

function findElement(node, predicate) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, predicate);
      if (found) return found;
    }
    return null;
  }
  if (!React.isValidElement(node)) return null;
  return predicate(node) ? node : findElement(node.props.children, predicate);
}

test('contents navigation respects the current reduced-motion preference and keeps the topic revealed', async () => {
  const h = await harness();
  let reduceMotion = false;
  const queries = [];
  h.window.matchMedia = query => { queries.push(query); return {matches: reduceMotion}; };
  for (const behavior of ['smooth', 'auto']) {
    reduceMotion = behavior === 'auto';
    h.values[1] = true;
    h.selectTopic('fees');
    h.render(); h.flush();
    assert.equal(h.values[0].fees, true);
    assert.equal(h.values[1], false, 'choosing a topic closes the mobile contents');
    assert.deepEqual(h.focuses.at(-1), {id: 'fees', preventScroll: true}, 'focus leaves the hidden contents and reaches the revealed topic');
    assert.deepEqual(h.navigationEvents.slice(-2), ['focus:fees', 'scroll:fees'], 'focus must not override the requested scroll behavior');
    assert.deepEqual(h.scrolls.at(-1), {id: 'fees', behavior, block: 'start'});
  }
  assert.deepEqual(queries, ['(prefers-reduced-motion: reduce)', '(prefers-reduced-motion: reduce)']);
});

test('contents navigation remains available when the browser has no motion-query API', async () => {
  const h = await harness();
  h.selectTopic('faq'); h.render(); h.flush();
  assert.deepEqual(h.scrolls, [{id: 'faq', behavior: 'smooth', block: 'start'}]);
});

test('Classic contents navigation is immediate even when motion is allowed', async () => {
  const h = await harness('', 'classic');
  h.window.matchMedia = () => ({matches: false});
  h.selectTopic('faq'); h.render(); h.flush();
  assert.deepEqual(h.scrolls, [{id: 'faq', behavior: 'auto', block: 'start'}]);
});

test('contents keeps shareable topic history, reopens the same topic and leaves modified clicks native', async () => {
  const h = await harness('#deposits');
  h.selectTopic('nft-frames', {ctrlKey: true});
  assert.equal(h.window.location.hash, '#deposits');
  h.selectTopic('nft-frames'); h.render();
  assert.equal(h.window.location.hash, '#nft-frames');
  h.values[0]['nft-frames'] = false;
  h.selectTopic('nft-frames'); h.render();
  assert.equal(h.values[0]['nft-frames'], true);
  assert.deepEqual(h.pushed, ['#nft-frames']);
  for (const id of ['deposits', 'nft-frames']) {
    h.hash('#' + id); h.render();
    assert.deepEqual(h.focuses.at(-1), {id, preventScroll: true});
    assert.deepEqual(h.scrolls.at(-1), {id, behavior: 'auto', block: 'start'});
  }
  assert.deepEqual(h.pushed, ['#nft-frames']);
});

test('initial section links open and reveal the requested accordion without closing others', async () => {
  const h = await harness('#fees');
  assert.equal(h.values[0].fees, true); assert.equal(h.values[0]['what-is-artsoul'], true);
  h.render(); h.flush();
  assert.deepEqual(h.scrolls, [{id: 'fees', behavior: 'auto', block: 'start'}]);
  assert.deepEqual(h.focuses, [{id: 'fees', preventScroll: true}]);
});

test('guide links wait for the opened accordion commit before measuring or moving focus', async () => {
  for (const id of ['trust-community', 'settlement', 'deposits']) {
    const h = await harness('#' + id);
    h.flush();
    assert.equal(h.scrolls.length, 0, 'a browser frame before the state commit must not scroll the collapsed layout');
    assert.equal(h.focuses.length, 0);
    h.render(); h.flush();
    assert.deepEqual(h.layoutAtScroll, [{id, open: true}]);
    assert.deepEqual(h.navigationEvents, [`focus:${id}`, `scroll:${id}`]);
    assert.deepEqual(h.scrolls, [{id, behavior: 'auto', block: 'start'}]);
  }
});

test('hash changes reveal a known section in the existing page and reject unrelated anchors', async () => {
  const h = await harness();
  assert.equal(h.frames.size, 0);
  h.hash('#faq'); h.render(); h.flush();
  assert.equal(h.values[0].faq, true); assert.deepEqual(h.scrolls, [{id: 'faq', behavior: 'auto', block: 'start'}]);
  h.hash('#unknown'); h.hash('#__proto__');
  assert.equal(h.frames.size, 0); assert.equal(Object.hasOwn(h.values[0], '__proto__'), false);
});

test('a repeated link to the current hash reopens an accordion the reader collapsed', async () => {
  const h = await harness('#fees'); h.render(); h.flush(); h.values[0] = {...h.values[0], fees: false}; h.render();
  h.click('https://artsoul.example/docs-protocol#fees');
  assert.equal(h.values[0].fees, true); h.render(); h.flush(); assert.equal(h.scrolls.length, 2);
  h.values[0] = {...h.values[0], fees: false};
  h.click('https://artsoul.example/docs-protocol.html#fees');
  assert.equal(h.values[0].fees, true);
});

test('modified, external and unrelated links do not reopen documentation sections', async () => {
  const h = await harness('#fees'); h.flush(); h.values[0] = {...h.values[0], fees: false};
  for (const flags of [{ctrlKey: true}, {metaKey: true}, {shiftKey: true}, {altKey: true}, {button: 1}, {defaultPrevented: true}]) {
    h.click('https://artsoul.example/docs-protocol#fees', flags);
  }
  h.click('https://outside.example/docs-protocol#fees');
  h.click('https://artsoul.example/artwork/34#fees');
  h.click('https://artsoul.example/docs-protocol#fees', {}, {target: '_blank'});
  h.click('https://artsoul.example/docs-protocol#fees', {}, {hasAttribute: () => true});
  assert.equal(h.values[0].fees, false); assert.equal(h.frames.size, 0);
});

test('rapid navigation reveals only the final target and unmount removes listeners', async () => {
  const h = await harness('#fees'); h.hash('#faq');
  h.flush(); assert.equal(h.scrolls.length, 0);
  h.render(); h.flush(); assert.deepEqual(h.scrolls, [{id: 'faq', behavior: 'auto', block: 'start'}]);
  h.hash('#deposits'); h.hash('#unknown'); h.render(); h.flush(); assert.equal(h.scrolls.length, 1);
  h.hash('#fees'); h.cleanup.forEach(fn => fn?.());
  assert.equal(h.frames.size, 0); assert.equal(h.windowEvents.size, 0); assert.equal(h.documentEvents.size, 0);
});

test('the public guide and home explain the estimate required by the single artwork form', async () => {
  const {sections} = await components();
  const guidance = sections.find(item => item.id === 'ai-guidance').blocks.map(block => block.text).join(' ');
  assert.match(guidance, /current estimate before you can publish/);
  assert.match(guidance, /You choose the starting price/);
  const home = fs.readFileSync('index.html', 'utf8');
  assert.match(home, /review an estimate before publishing a single artwork and choose their own starting price/);
  assert.doesNotMatch(home + guidance, /optional (?:Gemini|value|AI) guidance/i);
});

test('the upload picker describes the size and formats allowed by the current upload policy', async () => {
  const {MAX_ARTWORK_UPLOAD_MB, ARTWORK_MIME_EXTENSIONS} = await import('../src/config/upload-policy.js');
  const upload = fs.readFileSync('upload.html', 'utf8');
  const limit = upload.match(/id="uploadFileLimit"[^>]*>([^<]*)/)[1];
  const formats = upload.match(/id="uploadFileHelp"[^>]*>([^<]*)/)[1];
  assert.ok(limit.includes(MAX_ARTWORK_UPLOAD_MB + ' MB'));
  assert.deepEqual(new Set(formats.toLowerCase().split(/, | or /)), new Set(Object.values(ARTWORK_MIME_EXTENSIONS)));
  assert.match(upload, /aria-describedby="uploadFileLimit uploadFileHelp fileName fileValidationError"/);
  assert.match(upload, /id="fileValidationError" role="alert"/);
  assert.match(upload, /href="\/collection-builder">Collection <span>Local draft<\/span>/);
});
