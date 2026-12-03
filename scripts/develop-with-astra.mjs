import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

// All repository inputs are committed public blobs. Read the API key only on the host.
const root = fileURLToPath(new URL('../', import.meta.url));
const local = path.join(root, 'artifacts', 'astra-development');
// Hardhat prunes unrecognized JSON from artifacts during compilation.
const stateDirectory = path.join(root, '.artsoul-hosted');
const statePath = path.join(stateDirectory, 'session.json');
const skills = path.join(homedir(), '.codex', 'skills', 'artsoul-protocol-atlas');
const bundlePaths = [
  'AGENTS.md', 'package.json', 'docs/canon/12_IMPLEMENTATION_BACKLOG.md',
  'docs/canon/17_ROADMAP_PHASES.md', 'docs/audits/PHASE_C_D_READINESS_2026-11-27.md',
  'docs/audits/LIVE_VOICE_LOCAL_PILOT_2026-11-27.md',
  'src/ai/live-voice-client.js', 'src/ai/live-voice-capture.js', 'src/ai/live-voice-session.mjs',
  'test/live-voice-client.test.mjs', 'test/live-voice-session.test.mjs',
  'src/features/admin', 'src/ui/components/aura-frame.js', 'test/aura-frame.test.mjs'
];
const firstTask = 'Implement actionable startup errors for the localhost live voice assistant. Read the current client and tests. Distinguish an unsupported 24 kHz AudioContext and microphone permission denial from bridge failures. Consider constructor failures and a missing microphone device. Keep the existing PCM format (480 samples at 24 kHz), user gesture requirement, cancellation, and cleanup. Add focused tests to the existing test file using browser mocks. Only change src/ai/live-voice-client.js and test/live-voice-client.test.mjs. Run the silent Node test; never access a real microphone or speaker.';
const sessionLimitCents = 1500;
const readHandoff = ' Read /workspace/owner-handoff.md if present for the latest owner decisions.';
const developmentPaths = [
  'src', 'contracts', 'api', 'test', 'scripts', 'package.json', 'package-lock.json',
  'AGENTS.md', 'README.md', 'public/brand/artsoul-audio-cover-384.webp',
  'docs/audits/PHASE_C_D_READINESS_2026-11-27.md',
  'docs/canon/12_IMPLEMENTATION_BACKLOG.md', 'docs/canon/17_ROADMAP_PHASES.md',
  ':(top,glob)*.html', ':(top,glob)*.css', ':(top,glob)*.js', ':(top,glob)*.cjs'
];
const reviewPaths = ['sql', 'migrations', 'src/indexer/migrations', '.github/workflows', 'vercel.json',
  'docs/canon', 'docs/testnet', 'docs/runbooks', 'docs/BACKLOG.md'];
const backlogTask = 'Select and implement up to two independent, evidenced improvements from the current Phase C preparation backlog or Phase D offline readiness, starting with the public preview/detail playback or display issues. Prefer an actual user-visible defect or a missed realistic regression in a frequently used path. Read the relevant existing implementation and tests first; skip already-fixed issues. For each, reproduce using offline fixtures, implement, and test. Do not touch release gates, permissions, legal decisions, operator approvals, accounts, write-network activation or financial rules. Make no phase-completion claims. Keep one combined reviewable patch and a short handoff listing any genuinely blocked items. Stop when the two fixes are tested or further progress depends on missing evidence.';
const auditTask = 'Conduct a defensive pre-mainnet source and readiness review. Inventory the supported contracts for ordinary artwork auctions, collection auctions and fixed-price mints with free allowlist membership, marketplace operators, refunds, and Genesis. Check that the release ships only reviewed templates and that an individual proof is bound to the intended wallet, chain, phase and collection. Distinguish implementation, deployment and acceptance on the public website. Review the catalog, indexer, database access, wallet sign-in, admin, frontend, media and operating readiness. Use existing safe tests and static inspection without probing live services or creating exploit demonstrations. List findings with source locations, practical fixes, checks performed and missing public journeys. The founder approved an open public invitation once the advertised journeys pass. Record the report in English in docs/audits/PRE_MAINNET_API_SOURCE_REVIEW.md. Include the reviewed document in changes.patch and describe anything that could not be verified. An internal review contributes evidence for the later independent audit.';
const pilotTask = 'Implement the founder-requested interactive first visit guide on the public product. On first public home visit offer an unobtrusive optional welcome, Start or Skip, with a way to reopen in How it works. Guide visitors across real pages for browsing, profile creation, publishing one artwork, or designing a collection. Use real controls and existing routes; show the next control and explain what to do, allow dismiss, resume, back and skip. Keep the controls reachable on small screens. Avoid re-triggering the tour or jumping on reload. A local collection draft must not claim a deployed mint. Never request wallet access automatically. Use existing guidance, respect both palettes, reduced motion and English UI. Include focused behavior tests, all necessary source and new files in changes.patch, and the exact checks you ran. Leave admin UI to the other engineer.';
const instructions = [
  'You develop ArtSoul Protocol in the isolated copy provided by the owner.',
  'Unzip /workspace/source.zip into /workspace/project on first use. Run from that directory. Initialize a local Git baseline if needed before making edits.',
  'Use AGENTS.md, the scoped ArtSoul Atlas materials under /workspace/skills, the roadmap and backlog. Read /workspace/owner-handoff.md if supplied for current decisions. Work on the assigned task. Treat the dated readiness document as historical evidence; never infer release acceptance from a test or report.',
  'Use existing components. Make minimal real changes, preserve unrelated changes, and run focused offline tests. Product UI and artifacts are in English.',
  'Use only the provided sources. No external services, deployments, wallet actions, production data, paid calls, grant decisions or changes of economic/security policy.',
  'For each assignment write /workspace/outputs/changes.patch (git diff --binary against the baseline for this assignment) and /workspace/outputs/result.md (changed paths, exact tests, outcomes and limitations). Keep files in the project for follow-up turns. Commit the finished change locally in the sandbox to separate successive diffs. Stop when the assignment is done.'
].join('\n');
const git = (...args) => execFileSync('git', args, {cwd: root, maxBuffer: 8 * 1024 * 1024});
const inline = (name, bytes) => ({type: 'inline', path: '/workspace/' + name, data: bytes.toString('base64')});
const usage = 'Usage: node scripts/develop-with-astra.mjs check | start | sync | handoff | status | collect [turn_id] | work | followup | next "development task" | audit[-status|-collect|-sync|-next "task"|-limit cents] | pilot-guide[-status|-collect|-sync|-next "task"|-limit cents]';

async function prepare() {
  const revision = git('rev-parse', '--verify', 'refs/remotes/origin/main').toString().trim();
  const archive = git('-c', 'core.autocrlf=false', 'archive', '--format=zip', revision, '--', ...bundlePaths);
  const files = [inline('source.zip', archive)];
  for (const name of ['SKILL.md', 'references/router.md', 'references/catalog.md']) {
    files.push(inline('skills/' + name, await readFile(path.join(skills, name))));
  }
  return {revision, files};
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const job = /^(audit|pilot-guide)(?:-(status|collect|limit|sync|next))?$/.exec(command || '');
  const action = job ? job[2] || 'start' : command;
  const jobStatePath = job ? path.join(stateDirectory, job[1] + '.json') : statePath;
  if (!['check', 'start', 'sync', 'handoff', 'status', 'collect', 'limit', 'work', 'followup', 'next'].includes(action)) throw Error(usage);
  if (action === 'limit' && (!job || args.length !== 1 || !/^[1-9]\d{0,3}$/.test(args[0]))) throw Error(usage);
  if (action === 'next' ? args.length !== 1 || !args[0].trim() || args[0].length > 4000 :
    action === 'collect' ? args.length > 1 || (args.length && !/^turn_[\w-]+$/.test(args[0])) : action !== 'limit' && args.length !== 0) throw Error(usage);
  if (action === 'check') {
    const {revision, files} = await prepare();
    console.log('Source revision:', revision, '\nPublic source paths:', bundlePaths.join(', '),
      '\nSandbox inputs:', files.map(f => f.path).join(', '));
    return;
  }
  const key = parseEnv(await readFile(path.join(root, '.env.local'), 'utf8')).OPENAI_API_KEY;
  if (!key) throw Error('The project API key is unavailable.');
  async function api(route, body, idempotencyKey) {
    const response = await fetch('https://api.openai.com/v1/agents' + route, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(90000),
      headers: {Authorization: 'Bearer ' + key, 'OpenAI-Beta': 'agents=v1',
        ...(body && {'Content-Type': 'application/json'}), ...(idempotencyKey && {'Idempotency-Key': idempotencyKey})},
      ...(body && {body: JSON.stringify(body)})
    });
    if (!response.ok) {
      const e = await response.json().catch(() => ({}));
      throw Error('Agents API HTTP ' + response.status + ' (' + (e.error?.code || e.error?.type || 'request_error') + ').');
    }
    return response;
  }
  await mkdir(local, {recursive: true});
  await mkdir(stateDirectory, {recursive: true});
  try {
    await copyFile(path.join(local, path.basename(jobStatePath)), jobStatePath, constants.COPYFILE_EXCL);
  } catch (error) {
    if (!['ENOENT','EEXIST'].includes(error.code)) throw error;
  }
  let state = await readFile(jobStatePath, 'utf8').then(JSON.parse).catch(e => {
    if (e.code !== 'ENOENT') throw e;
    return null;
  });
  if (action === 'start') {
    if (state?.session) { console.log('Already created:', state.session); return; }
    const {revision, files} = await prepare();
    let task = firstTask;
    if (job) {
      const project = git('-c', 'core.autocrlf=false', 'archive', '--format=zip', revision, '--', ...developmentPaths);
      files.push(inline('project.zip', project));
      files.push(inline('skills/references/library.zip', await readFile(path.join(skills, 'references/library.zip'))));
      const reviewInputs = git('-c', 'core.autocrlf=false', 'archive', '--format=zip', revision, '--', ...reviewPaths);
      files.push(inline('review.zip', reviewInputs));
      const handoff = await readFile(path.join(local, 'owner-handoff.md')).catch(e => { if (e.code !== 'ENOENT') throw e; });
      if (handoff) {
        if (handoff.length > 16384) throw Error('The reviewed handoff exceeds 16 KiB.');
        files.push(inline('owner-handoff.md', handoff));
      }
      task = 'Extract /workspace/project.zip and /workspace/review.zip together into /workspace/project before creating any Git baseline. Read /workspace/owner-handoff.md if present. Source revision ' + revision + '. Use ArtSoul Atlas. ' + (job[1] === 'audit' ? auditTask : pilotTask);
    }
    if (state) throw Error('A previous creation is unconfirmed. Check the Agents dashboard before starting another session.');
    state = {revision, request: randomUUID()};
    await writeFile(jobStatePath, JSON.stringify(state), {flag: 'wx'});
    const session = await (await api('/sessions', {agent: {model: 'gpt-6.2-astra', instructions, reasoning: {effort: 'max'}},
      spend_control: {limit: job ? 600 : sessionLimitCents},
      environment: {type: 'openai_hosted', network: {access: 'disabled'}, files},
      input: task, stream: false}, state.request)).json();
    if (!/^[\w-]+$/.test(session.id || '')) throw Error('No valid hosted session ID returned.');
    state.session = session.id;
    await writeFile(jobStatePath + '.tmp', JSON.stringify(state));
    await rename(jobStatePath + '.tmp', jobStatePath);
    if (job) console.log('Model:', session.agent?.model, 'reasoning:', session.agent?.reasoning?.effort, 'limit (USD cents):', session.spend_control?.limit);
    console.log('Hosted session:', state.session, 'at', revision);
    return;
  }
  if (!state?.session || !/^[\w-]+$/.test(state.session)) throw Error('No confirmed session. Use check and start first.');
  const route = '/sessions/' + state.session;
  const session = await (await api(route)).json();
  if (action === 'limit') {
    const limit = Number(args[0]);
    const capped = await (await api(route, {spend_control: {limit}})).json();
    if (capped.id !== state.session || capped.spend_control?.limit !== limit) throw Error('The new session limit was not confirmed.');
    console.log(job[1], 'confirmed lifetime limit (USD cents):', limit);
    return;
  }
  const turns = (await (await api(route + '/turns?limit=100')).json()).data;
  const latest = action === 'collect' && args[0] ? await (await api(route + '/turns/' + args[0])).json() :
    [...turns].sort((a, b) => b.created_at - a.created_at)[0];
  if (!latest) throw Error('The session has not published a turn yet.');
  console.log('Session:', state.session, 'turn:', latest.id, 'status:', latest.status);
  console.log('Session spend (USD cents):', JSON.stringify(session.spend_control));
  if (latest.usage) console.log('Usage:', JSON.stringify(latest.usage));
  if (action === 'status') {
    for (const turn of turns) console.log('Turn:', turn.id, turn.status);
    if (state.followup) {
      const schedule = await (await api('/automations/' + encodeURIComponent(state.followup.id))).json();
      console.log('One-time follow-up:', schedule.id, schedule.status, new Date(schedule.run_at * 1000).toISOString());
    }
    return;
  }
  if (action === 'handoff') {
    if (session.status !== 'idle') throw Error('Send updated context between assignments.');
    const summary = await readFile(path.join(local, 'owner-handoff.md'));
    if (!summary.length || summary.length > 16384) throw Error('Use a reviewed project summary of at most 16 KiB.');
    const saved = await (await api('/environments/' + encodeURIComponent(session.environment.id) + '/files',
      inline('owner-handoff.md', summary))).json();
    if (saved.size_bytes !== summary.length) throw Error('Incomplete handoff upload.');
    if (state.followup && state.followup.at * 1000 > Date.now()) {
      const url = '/automations/' + encodeURIComponent(state.followup.id);
      const schedule = await (await api(url)).json();
      const target = schedule.target;
      if (target?.session_id === state.session && !target.instructions.includes(readHandoff.trim())) {
        await api(url, {target: {type: 'existing_session', session_id: state.session,
          instructions: target.instructions + readHandoff}});
      }
    }
    console.log('Owner handoff saved:', saved.path, saved.size_bytes, 'bytes');
    return;
  }
  if (action === 'followup') {
    if (state.followup) { console.log('Follow-up already registered:', state.followup.id); return; }
    if (!state.synced || !session.spend_control?.limit || session.spend_control.limit > sessionLimitCents) {
      throw Error('Sync the development context and confirm the session budget first.');
    }
    const runAt = Math.floor(Date.now() / 1000) + 45 * 60;
    const target = {type: 'existing_session', session_id: state.session, instructions:
      'Continue development autonomously in the same session. Read previous results so you do not duplicate pending fixes. Use the uploaded public-development-' +
      state.synced + '.zip revision and ArtSoul skills. Select a different offline-testable Phase C or D readiness issue, preferably a genuine missing case in the rehearsal or recovery tooling. Implement and verify one bounded fix in a clean snapshot. No external data, transactions, credentials, releases or changes to financial or permission rules. Publish changes.patch and result.md as before. If no defect can be evidenced, publish the test evidence and an empty diff. Stop after this task.' + readHandoff};
    const schedule = await (await api('/automations', {type: 'once', name: 'ArtSoul release rehearsal follow-up',
      run_at: runAt, target}, createHash('sha256').update(state.session + '/release-followup').digest('hex'))).json();
    if (!schedule.id || schedule.target?.session_id !== state.session || schedule.type !== 'once') throw Error('Unexpected schedule response. Check the Agents dashboard.');
    await writeFile(statePath + '.tmp', JSON.stringify({...state, followup: {id: schedule.id, at: runAt}}));
    await rename(statePath + '.tmp', statePath);
    console.log('One follow-up registered:', schedule.id, new Date(runAt * 1000).toISOString());
    return;
  }
  if (['sync', 'next', 'work'].includes(action)) {
    if (turns.some(t => !['completed', 'failed', 'cancelled', 'canceled', 'incomplete'].includes(t.status))) throw Error('A turn is still active.');
    if (job && !(session.spend_control?.limit > 0)) throw Error('The named session needs an explicit spending limit.');
    if (!job && (session.spend_control?.limit == null || session.spend_control.limit > sessionLimitCents)) {
      const capped = await (await api(route, {spend_control: {limit: sessionLimitCents}})).json();
      if (capped.spend_control?.limit !== sessionLimitCents) throw Error('The session spending limit was not confirmed.');
    }
    if (action === 'sync') {
      const env = session.environment?.id;
      if (!env || !/^[\w-]+$/.test(env)) throw Error('The hosted environment is unavailable.');
      const revision = git('rev-parse', '--verify', 'refs/remotes/origin/main').toString().trim();
      const archive = git('-c', 'core.autocrlf=false', 'archive', '--format=zip', revision, '--', ...developmentPaths);
      const files = [inline('public-development-' + revision + '.zip', archive),
        inline('skills/references/library.zip', await readFile(path.join(skills, 'references/library.zip')))];
      if (job) files.push(inline('review-' + revision + '.zip',
        git('-c', 'core.autocrlf=false', 'archive', '--format=zip', revision, '--', ...reviewPaths)));
      for (const file of files) {
        if (file.data.length > 6990508) throw Error('File exceeds the hosted inline-file limit: ' + file.path);
        const saved = await (await api('/environments/' + env + '/files', file)).json();
        if (saved.path !== file.path || saved.size_bytes !== Buffer.byteLength(file.data, 'base64')) throw Error('Incomplete context upload.');
        console.log(saved.path, saved.size_bytes, 'bytes');
      }
      await writeFile(jobStatePath + '.tmp', JSON.stringify({...state, synced: revision}));
      await rename(jobStatePath + '.tmp', jobStatePath);
      return;
    }
    if (action === 'work' && !state.synced) throw Error('Run sync before selecting a broader backlog assignment.');
    const context = state.synced
      ? ' The public development snapshot is /workspace/public-development-' + state.synced + '.zip. Extract it to a separate clean directory, using this revision as the baseline. Refer to prior turn results to avoid repeating pending changes. The complete ArtSoul skills including Classic are in /workspace/skills/references/library.zip. Read only relevant sections. '
      : '';
    const assignment = action === 'work' ? backlogTask : args[0];
    const task = assignment + context + (job && state.synced ? ' Overlay /workspace/review-' + state.synced + '.zip before creating the baseline.' : '') + readHandoff;
    const submission = createHash('sha256').update(JSON.stringify([state.session, latest.id, task])).digest('hex');
    await api(route + '/events', {events: [{type: 'agent.session.input.message', input: [
      {role: 'user', content: [{type: 'input_text', text: task}]}
    ]}]}, submission);
    console.log('Task submitted.');
    return;
  }
  if (latest.status !== 'completed') throw Error('Collect requires a completed turn.');
  if (!/^[\w-]+$/.test(latest.id)) throw Error('Unexpected turn ID.');
  const artifacts = (await (await api(route + '/artifacts?limit=100')).json()).data;
  const dir = path.join(local, latest.id);
  await mkdir(dir, {recursive: true});
  for (const name of ['result.md', 'changes.patch']) {
    const item = artifacts.find(a => a.turn_id === latest.id && a.path === '/workspace/outputs/' + name);
    if (!item || !/^[\w-]+$/.test(item.id)) throw Error('Missing turn artifact: ' + name);
    const bytes = Buffer.from(await (await api(route + '/artifacts/' + item.id + '/content')).arrayBuffer());
    await writeFile(path.join(dir, name), bytes);
    console.log(path.join(dir, name), bytes.length, 'bytes');
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
