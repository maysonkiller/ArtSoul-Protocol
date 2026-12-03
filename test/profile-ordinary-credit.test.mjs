import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transformWithOxc } from 'vite';

const source = await readFile(new URL('../src/features/profile/ordinary-credit.jsx', import.meta.url), 'utf8');
const { code } = await transformWithOxc(source.replace(/^import .*;\r?\n/gm,'').replace('export function ', 'function '),
  'ordinary-credit.jsx', { jsx: { runtime: 'classic' } });
const wallet = '0x' + '1'.repeat(40);
const tx = '0x' + '2'.repeat(64);

function harness() {
  let state = {}, index = 0, mounted = false, listener, confirms = 0, reads = 0, finish, amount = '0.003';
  const refs = [], contracts = { getConfiguredOrdinaryIssuer: () => ({}) };
  const win = { ArtSoulContracts: contracts, web3Modal: { getWalletProvider: async () => ({}) },
    addEventListener(_name, fn) { listener = fn; }, removeEventListener() {} };
  const react = { createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: () => [state, value => { state = value; }],
    useRef(initial) { return refs[index++] ||= { current: initial }; },
    useEffect(effect) { if (!mounted) effect(); } };
  const read = async () => { reads++; return { amount, expectedCreditWei: amount === '0' ? '0' : '3000000000000000' }; };
  const send = async () => { confirms++; return new Promise(resolve => { finish = resolve; }); };
  const view = new Function('React','window','readProfileCredit','withdrawProfileCredit',code + '\nreturn OrdinaryCredit;')(react,win,read,send);
  const render = () => { index = 0; const result = view({ wallet }); mounted = true; return result; };
  const flatten = tree => !tree || typeof tree !== 'object' ? [] : [tree,...tree.children.flatMap(flatten)];
  const button = title => flatten(render()).find(node => node.type === 'button' && node.children.includes(title));
  return { render, button, contracts, win, done: () => finish(tx), counts: () => [reads,confirms], setAmount: n => { amount = n; },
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
