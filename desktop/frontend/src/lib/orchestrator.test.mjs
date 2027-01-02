import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { selectableAgents } from './agent-models.ts';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const source = await readFile(new URL('../components/Panels/ProjectsPanel/orchestrator-tree.ts', import.meta.url), 'utf8');
const exports = {};
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, { exports });
const lifecycle = await readFile(new URL('./orchestrator-lifecycle.ts', import.meta.url), 'utf8');
const parent = 'orchestrator-12345678-aaaa-bbbb-cccc-123456789abc';
const worker = parent.replace('orchestrator', 'assignment');
async function runCard() {
  const code = await readFile(new URL('../components/Agent/Orchestrator/OrchestratorRunCard.tsx', import.meta.url), 'utf8');
  const require = createRequire(import.meta.url);
  const module = {};
  const { default: Markdown } = await import('react-markdown');
  const mocks = { '../../../lib/git-client': {}, '../../../lib/orchestrator': {activeRun: run => run.phase === 'running'},
    '../AgentMarkdown': {AgentMarkdown: ({id, source}) => createElement('div', {id}, createElement(Markdown, null, source))},
    '../../../lib/stores/agents': {useAgents: () => ({})}, '../../Button': {Button: 'button'} };
  vm.runInNewContext(ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText,
    { exports: module, require: id => mocks[id] ?? require(id) });
  return module;
}

test('run cards separate retired work from reviewed results and never imply partial integration', async () => {
  const module = await runCard();
  const task = state => ({state, assignment: {id: state, title: state}, attempts: []});
  const run = {goal: 'Review', phase: 'cancelled', notes: [], conflicts: [], usage: {}, corrections: [], tasks: [task('reviewed'), task('stopped'), {...task('retired'), retirement: 'Out of scope'}]};
  const html = renderToStaticMarkup(createElement(module.OrchestratorRunCard, {id: 'run', run}));
  assert.match(html, /1 of 2 required assignments reviewed\. Integration not confirmed/);
  assert.match(html, /Not included: Out of scope/);
  assert.doesNotMatch(html, /Completed and integrated/);
  assert.match(html, /aria-expanded="true"/);
  const previous = renderToStaticMarkup(createElement(module.OrchestratorRunCard, {id: 'past', run, previous: true}));
  assert.match(previous, /aria-expanded="false"/);
  assert.match(previous, /Review/);
  assert.doesNotMatch(previous, /Out of scope/);
  const blocked = renderToStaticMarkup(createElement(module.OrchestratorRunCard, {id: 'blocked', control() {},
    run: {...run, phase: 'blocked', detail: 'Checks missing', summary: 'Reviewed the changes', tasks: [task('reviewed')]}}));
  assert.match(blocked, /Completed, awaiting integration[\s\S]*Checks missing[\s\S]*Retry integration[\s\S]*Reviewed the changes/);
  assert.doesNotMatch(blocked, /Completed and integrated/);
});

test('the run summary uses chat Markdown and keeps finished reviews distinct from live progress', async () => {
  const { OrchestratorRunCard } = await runCard();
  const render = run => renderToStaticMarkup(createElement(OrchestratorRunCard, {id: 'team', project: 'repo', control() {}, run}));
  const assignment = {id: 'one', title: 'Check files'};
  const run = {goal: 'Review', notes: [], conflicts: [], usage: {}, corrections: [], tasks: [{state: 'reviewed', assignment, attempts: []}]};
  const blocked = render({...run, phase: 'blocked', detail: 'Validation missing', summary: '**Reviewed**\n\n- `app.ts`\n- `lib.ts`'});
  assert.match(blocked, /Validation missing[\s\S]*Retry integration[\s\S]*Run summary[\s\S]*<strong>Reviewed<\/strong>[\s\S]*<ul>[\s\S]*<code>app.ts<\/code>/);
  assert.match(blocked, /1 of 1 reviewed/);
  assert.doesNotMatch(blocked, /role="progressbar"|<progress|Stop all/);
  const live = render({...run, phase: 'running', startedAt: Date.now(), tasks: [{state: 'queued', assignment, attempts: []}]});
  assert.match(live, /Stop all/);
  assert.match(live, /aria-label="Reviewed assignments"/);
  assert.match(live, /Check files/);
  assert.doesNotMatch(live, /Run summary|Retry integration/);
});

test('AI History groups archived parents with matching child chats without splitting time buckets', () => {
  const root = {name: 'Renamed', recordId: 'p', orchestratorId: 'p', closed: true};
  const older = {name: 'Earlier', recordId: '1', orchestratorId: 'p'};
  const latest = {name: 'Recent', recordId: '2', orchestratorId: 'p'};
  const orphan = {...older, name: 'Other harness'}, saved = {name: 'saved:sync', recordId: ''};
  const tree = exports.historyTeams([{name: 'pi', sessions: [latest, saved, root, older]}, {name: 'claude', sessions: [orphan]}]);
  const api = {kind: 'chat', stamp: 'today'};
  const agent = (session, stamp = 'yesterday') => ({kind: 'agent', agent: 'pi', session, stamp});
  const timeline = tree.arrange([agent(latest, 'today'), api, agent(saved), agent(root), agent(older), agent(orphan)]);
  assert.deepEqual(Array.from(timeline, row => row.session ?? row), [root, latest, older, api, saved, orphan]);
  assert.deepEqual(Array.from(timeline.slice(0, 3), row => row.stamp), ['today', 'today', 'today']);
  assert.deepEqual(Array.from(tree.arrange([{session: older}]), row => row.session), [root, older]);
  assert.deepEqual(Array.from(tree.arrange([{session: root}]), row => row.session), [root]);
  assert.equal(tree.parents.has(orphan), false);
  assert.equal(tree.parents.get(latest), root);
  assert.equal(tree.parentKeys.get('pi:Recent'), 'pi:p');
  assert.equal(tree.parentKeys.has('claude:Other harness'), false);
  assert.equal(tree.members.get(root).sessions.length, 2);
});

test('Orchestrator transcript separates legacy instructions and structured decisions from plain replies', async () => {
  const { assignmentText, decisionText } = await import('../components/Agent/Orchestrator/orchestrator-transcript.ts');
  const prior = 'Managed assignment: Tests\nCheck the UI\nAcceptance: Works\nWorking directory: repo\nExact files owned: []\nPrerequisite results: [long]';
  assert.equal(assignmentText(prior), 'Check the UI');
  assert.equal(assignmentText('Managed assignment: literal'), 'Managed assignment: literal');
  assert.equal(decisionText('```json\n{"finish":true,"summary":"No changes needed"}\n```'), 'No changes needed');
  assert.equal(decisionText('{"tasks":[{"title":"Compare results"}]}'), 'Proposed assignments\n\n- Compare results');
  assert.equal(decisionText('{"summary":"unrelated"}'), undefined);
  assert.equal(decisionText('{"tasks":'), undefined);
});

test('merged projects and harnesses never adopt another copy of an assignment', () => {
  const item = (id, agentName, recordId) => ({source: {project: {id}}, agentName, session: {recordId, orchestratorId: 'p'}});
  const a = item('first', 'pi', 'p'), b = item('second', 'pi', 'p');
  const c = item('first', 'pi', 'c'), d = item('second', 'pi', 'c'), orphan = item('first', 'claude', 'c');
  const tree = exports.orchestrationRows([a, b, d, c, orphan], {});
  assert.deepEqual(Array.from(tree.rows), [a, c, b, d, orphan]);
  assert.equal(tree.nested.get(c), a);
  assert.equal(tree.nested.get(d), b);
  assert.equal(tree.nested.has(orphan), false);
});

test('rendered team rows expose hierarchy, preserve rename and route arrows without opening a chat', async () => {
  const code = await readFile(new URL('../components/Panels/ProjectsPanel/ProjectChatRow.tsx', import.meta.url), 'utf8');
  const require = createRequire(import.meta.url);
  const calls = [], module = {};
  const mocks = { '../../../lib/cn': {cn: (...args) => args.filter(Boolean).join(' ')}, '../../../lib/tree': {}, '../../Agent/AgentBrandIcon': {hasAgentBrand: () => false} };
  vm.runInNewContext(ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText,
    { exports: module, require: id => mocks[id] ?? require(id), document: {getElementById: id => ({focus: () => calls.push(id)})} });
  const props = {id: 'parent', label: 'Renamed parent', agent: 'pi', level: 2, firstChildId: 'worker', focused: true, view: {},
    team: {open: true, count: 1, running: 1, attention: true, toggle: open => calls.push(open)}, onOpen: () => calls.push('open')};
  const child = {...props, id: 'worker', parentId: 'parent', firstChildId: undefined, level: 3, label: 'Worker', team: undefined};
  const html = renderToStaticMarkup(createElement(module.ProjectChatRow, props)) + renderToStaticMarkup(createElement(module.ProjectChatRow, child));
  assert.match(html, /aria-label="Collapse Renamed parent"/);
  assert.match(html, /aria-level="3"/);
  const key = (row, key) => module.ProjectChatRow(row).props.onKeyDown({key, preventDefault() {}, stopPropagation() {}});
  key(props, 'ArrowRight'); key(child, 'ArrowLeft'); key(props, 'ArrowLeft'); key({...props, editing: true}, 'Enter'); key(child, 'Enter');
  assert.deepEqual(calls, ['worker', 'parent', false, 'open']);
});

test('historical links reopen the exact archived record, never deleted, replaced or stale records', async () => {
  const module = {}, calls = [];
  const saved = {name: worker, recordId: 'a', orchestratorId: 'p'};
  const records = [{...saved, title: 'Renamed', closed: true}];
  const api = {agentSessions: async () => records, reopenAgentSession: async (...args) => calls.push(args)};
  vm.runInNewContext(ts.transpileModule(lifecycle, { compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022} }).outputText, {exports: module, require: () => api});
  const resolve = (current = () => true) => module.resolveManagedChat('project', 'pi', saved, current);
  assert.equal((await resolve()).title, 'Renamed');
  assert.equal(await resolve(() => false), undefined);
  records[0].orchestratorId = 'other';
  await assert.rejects(resolve(), /no longer available/);
  records.pop();
  await assert.rejects(resolve(), /no longer available/);
  assert.deepEqual(calls, [['project', 'pi', worker, 'a']]);
});

test('creation requires a ready, installed, enabled and allowed harness and never changes projects on a late reply', async () => {
  const code = await readFile(new URL('./orchestrator.ts', import.meta.url), 'utf8');
  const calls = [];
  const editor = { project: 'p', activeGroup: 'g', groups: [{id: 'g'}], openAgent: () => calls.push('open') };
  const agents = { project: 'p', runtime: { ready: false }, active: { agent: 'codex' }, select: () => calls.push('select'), showNotice: () => {} };
  const settings = { agents: { enabledAgents: ['pi'] } };
  const store = value => Object.assign(selector => selector(value), { getState: () => value });
  const api = {
    useMemo: fn => fn(), useEditor: store(editor), useAgents: store(agents), useSettings: store(settings), selectableAgents,
    sameProject: (a, b) => a === b, createOrchestrator: async (project, agent) => {
      calls.push([project, agent]); editor.project = 'other'; return { name: parent, recordId: 'a' };
    },
  };
  const module = {};
  vm.runInNewContext(ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { exports: module, require: () => api, Event, window: { dispatchEvent() {} } });
  const reason = module.useOrchestratorAvailability;
  assert.match(reason(), /not ready/);
  agents.runtime.ready = true;
  assert.match(reason(), /Install/);
  agents.runtime.orchestratorHarnesses = ['codex'];
  assert.match(reason(), /Enable/);
  await module.openNewOrchestrator();
  agents.runtime.orchestratorHarnesses.push('pi');
  settings.agents.modelIgnore = 'pi/*';
  assert.match(reason(), /Enable/);
  settings.agents.modelIgnore = '';
  settings.agents.permissionMode = 'policy';
  assert.match(reason(), /policy/);
  await module.openNewOrchestrator();
  settings.agents.permissionMode = 'default';
  assert.equal(reason(), undefined);
  await module.openNewOrchestrator();
  assert.deepEqual(calls, [['p', 'pi']]);
});
function closing(accept, phases) {
  const actions = [];
  const api = {
    confirm: async () => { actions.push('confirm'); return accept; },
    orchestratorSnapshot: async () => {
      const next = phases.shift();
      return { parent: { name: parent }, runs: [{ id: 'goal', goal: 'test', ...(typeof next === 'string' ? {phase: next} : next) }] };
    },
    orchestratorControl: async (_, action) => actions.push(`${action.action}:${action.run}`),
  };
  const module = {};
  vm.runInNewContext(ts.transpileModule(lifecycle, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { exports: module, require: () => api, setTimeout: fn => fn() });
  return { actions, close: names => module.prepareManagedClose('project', 'pi', names) };
}
test('archive waits for confirmed termination once per family and never stops on dismissal', async () => {
  const declined = closing(false, ['planning']);
  assert.equal(await declined.close([parent]), false);
  assert.deepEqual(declined.actions, ['confirm']);
  const family = closing(true, ['running', 'running', 'running', 'cancelled']);
  assert.equal(await family.close([parent, worker]), true);
  assert.deepEqual(family.actions, ['confirm', 'stopForArchive:goal']);
  const idle = closing(true, ['integrated']);
  assert.equal(await idle.close(['chat', parent]), true);
  assert.deepEqual(idle.actions, []);
  for (const next of ['interrupted', 'unknown', {id: 'replacement', phase: 'completed'}]) {
    await assert.rejects(closing(true, ['verifying', next]).close([worker]), /daemon activity/);
  }
});
const row = (recordId, orchestratorId) => ({session: {recordId, orchestratorId, title: 'Same title'}});
const rows = [row('w2','a'), row('b'), row('a','a'), row('w1','a'), row('c','c'), row('w3','c')];
const ids = (items, prefs = {}) => Array.from(exports.orchestrationRows(items, prefs).rows, row => row.session.recordId);

test('running-first and provider lists keep members below the owning chat exactly once', () => {
  assert.deepEqual(ids(rows), ['b','a','w2','w1','c','w3']);
  assert.deepEqual(ids(rows, {'group:orchestrator:a': false}), ['b','a','c','w3']);
  assert.deepEqual(ids(rows.slice(-2)), ['c','w3']);
});
test('the unsorted roster ranks a running family without creating a phantom parent turn', () => {
  const sessions = rows.map(row => row.session);
  const foreign = row('other-worker','a').session;
  const { members, active } = exports.indexTeams([{ name: 'pi', sessions }, { name: 'codex', sessions: [foreign] }],
    (_, session) => session.recordId === 'w2');
  assert.deepEqual(Array.from(active), [sessions[2]]);
  assert.deepEqual(Array.from(members.get(sessions[2]).sessions), [sessions[0], sessions[3]]);
  const sorted = sessions.filter(s => !s.orchestratorId || s.recordId === s.orchestratorId)
    .sort((a, b) => Number(active.has(b)) - Number(active.has(a)))
    .flatMap(s => [s, ...(members.get(s)?.sessions ?? [])]);
  assert.deepEqual(sorted.map(s => s.recordId), ['a','w2','w1','b','c','w3']);
  assert.equal(new Set(sorted).size, sessions.length);
  assert.equal(sessions.filter(s => s.recordId === 'w2').length, 1);
});
test('archive and filtering cannot hide orphaned transcripts or alter ordinary chats', () => {
  assert.deepEqual(ids(rows.slice(0,2)), ['w2','b']);
  assert.deepEqual(ids([row('1'),row('2')]), ['1','2']);
});
