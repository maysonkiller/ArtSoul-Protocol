import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transformWithOxc } from 'vite';

const source = await readFile(new URL('../src/features/profile/ordinary-credit.jsx', import.meta.url), 'utf8');
const { code } = await transformWithOxc(source.replace(/^import .*;\r?\n/gm,'').replaceAll('export function ', 'function ')
  .replace("import('./archived-credit.js')", 'loadArchive()'),
  'ordinary-credit.jsx', { jsx: { runtime: 'classic' } });
const wallet = '0x' + '1'.repeat(40);
const tx = '0x' + '2'.repeat(64);

function harness({ archived = false, storage = new Map(), form = 'OrdinaryCredit' } = {}) {
  let state, index = 0, mounted = false, listener, confirms = 0, reads = 0, finish, amount = '0.003', status = 'pending';
  const refs = [], contracts = { getConfiguredOrdinaryIssuer: () => ({}) };
  const win = { ArtSoulContracts: contracts, web3Modal: { getWalletProvider: async () => ({}) },
    sessionStorage: { getItem: key => storage.get(key), setItem: (key,v) => storage.set(key,v), removeItem: key => storage.delete(key) },
    addEventListener(_name, fn) { listener = fn; }, removeEventListener() {} };
  const react = { createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: initial => [state ??= (typeof initial === 'function' ? initial() : initial), value => { state = value; }],
    useRef(initial) { return refs[index++] ||= { current: initial }; },
    useEffect(effect) { if (!mounted) effect(); } };
  const read = async () => { reads++; return { amount, expectedCreditWei: amount === '0' ? '0' : '3000000000000000' }; };
  const send = async () => { confirms++; return new Promise(resolve => { finish = resolve; }); };
  const loadArchive = () => ({ readArchivedCredit: read, requestArchivedWithdrawal: async () => { confirms++; return { hash: tx, nonce: '0x1' }; },
    archivedWithdrawalStatus: async () => status });
  const view = new Function('React','window','readProfileCredit','withdrawProfileCredit','loadArchive',code + '\nreturn '+form+';')(react,win,read,send,loadArchive);
  const render = () => { index = 0; const result = view({ wallet, archived }); mounted = true; return result; };
  const flatten = tree => !tree || typeof tree !== 'object' ? [] : [tree,...tree.children.flatMap(flatten)];
  const button = title => flatten(render()).find(node => node.type === 'button' && node.children.includes(title));
  return { render, button, contracts, win, done: () => finish(tx), counts: () => [reads,confirms], setAmount: n => { amount = n; }, setStatus: s => { status = s; },
    changeWallet: address => listener({ detail: { address, isConnected: true, chainId: 84532 } }), state: () => state };
}

test('own-profile credit requires a fresh check and explicit confirmation, with a single in-flight action', async () => {
  const page = harness();
  assert.ok(page.button('Check credit'));
  assert.deepEqual(page.counts(), [0,0]);
  assert.equal(page.button('Review withdrawal in wallet'), undefined);
  await page.button('Check credit').props.onClick();
  assert.equal(page.state().quote.amount, '0.003');
  const submit = page.button('Review withdrawal in wallet');
  const pending = submit.props.onClick();
  await submit.props.onClick();
  assert.deepEqual(page.counts(), [1,1]);
  assert.equal(page.button('Review withdrawal in wallet').props.disabled, true);
  page.done(); await pending;
  assert.equal(page.state().hash, tx);
  page.setAmount('0'); await page.button('Check credit').props.onClick();
  assert.equal(page.button('Review withdrawal in wallet'), undefined);
  page.contracts.getConfiguredOrdinaryIssuer = () => null;
  assert.equal(page.render(), null);
});

test('earlier credit restores a pending hash on reload and checks the receipt without sending twice', async () => {
  const storage = new Map(), page = harness({ archived: true, storage });
  await page.button('Check credit').props.onClick();
  await page.button('Review withdrawal in wallet').props.onClick();
  assert.deepEqual(page.counts(), [1,1]);
  assert.equal(page.state().submitted.hash, tx);
  const chooser = harness({ storage, form: 'ProfileAuctionCredit' });
  assert.equal(chooser.render().children[1].props.archived, true);
  const reloaded = harness({ archived: true, storage });
  assert.equal(reloaded.button('Review withdrawal in wallet'), undefined);
  reloaded.setStatus('confirmed');
  await reloaded.button('Check receipt').props.onClick();
  assert.equal(reloaded.state().status, 'confirmed');
  assert.deepEqual(reloaded.counts(), [0,0]);
  assert.equal(storage.size, 0);
  const current = harness({ form: 'ProfileAuctionCredit' });
  assert.equal(current.render().children[1].props.archived, false);
  current.contracts.getConfiguredOrdinaryIssuer = () => null;
  assert.equal(current.render().children[1].props.archived, true);
});

test('switching wallet clears the review and ignores a late result for the earlier account', async () => {
  const page = harness();
  await page.button('Check credit').props.onClick();
  const pending = page.button('Review withdrawal in wallet').props.onClick();
  await Promise.resolve();
  page.changeWallet('0x' + '3'.repeat(40));
  page.done(); await pending;
  assert.deepEqual(page.state(), {});
  assert.equal(page.button('Review withdrawal in wallet'), undefined);
});
