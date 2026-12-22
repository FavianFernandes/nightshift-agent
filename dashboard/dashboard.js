import { showFriday } from './friday.js';

const $ = id => document.getElementById(id);
const node = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  if (className) element.className = className;
  return element;
};
const empty = text => node('p', text, 'empty');
const label = text => text.replaceAll('_', ' ').replaceAll('-', ' ');
const date = value => value ? `${new Date(value).toLocaleString()} (local)` : 'Not recorded';
const badge = (text, style = '') => node('span', text, `badge ${style}`);
function evidencePanel(target, title, ...content) {
  const panel = node('details', null, 'evidence-panel');
  panel.open = Boolean(target.querySelector('details') === null);
  panel.append(node('summary', title), ...content);
  target.append(panel);
  return panel;
}
const row = (title, detail) => {
  const element = node('div', null, 'row');
  element.append(node('strong', title), node('small', detail));
  return element;
};
const cohortName = cohort => [cohort.device, cohort.os, cohort.browser, cohort.region].filter(Boolean).join(' · ') || 'No measured dimensions';
let snapshot;
let selectedRun;
let selectedIncident;
let fetching = false;

function incidentDetail(incident) {
  const target = $('incident-detail');
  if (!incident) { target.replaceChildren(empty('Select an incident to inspect its evidence.')); return; }
  const expanded = target.dataset.incident === incident.incident_id
    ? new Set([...target.querySelectorAll('details[open] summary')].map(item => item.textContent)) : null;
  target.dataset.incident = incident.incident_id;
  target.replaceChildren(badge(incident.simulated ? 'SYNTHETIC' : 'NON-SYNTHETIC', incident.simulated ? 'synthetic' : ''),
    node('p', `Potential partial failure · ${incident.simulated ? 'Synthetic event' : 'Observed event'}: ${date(incident.observed_at)}. Untested impact is unknown.`, 'subtle'),
    node('code', incident.incident_id));
  const cohorts = node('div', null, 'cohorts');
  for (const [title, entries] of [['Affected cohorts', incident.affected_cohorts], ['Healthy controls', incident.healthy_controls]]) {
    const column = node('div', null, 'cohort');
    column.append(node('h3', title), ...entries.map(item => node('p', cohortName(item))));
    cohorts.append(column);
  }
  target.append(cohorts);
  const refs = incident.observations.map(obs => row(`${obs.result.toUpperCase()} · ${cohortName(obs.cohort)}`,
    `${obs.cohort.simulated ? 'Fixture event' : 'Observed event'} ${date(obs.timestamp)} · ${label(obs.source_type)} · ${obs.source_ref}${obs.error_code ? ` · ${obs.error_code}` : ''} · ${obs.observation_id}`));
  const evidence = evidencePanel(target, 'Linked observations', ...(refs.length ? refs : [empty('No matching observation records.')]));
  for (const item of incident.evidence) evidence.append(row('Recorded evidence reference', `${item.observation_id} → ${item.ref}`));
  const finding = incident.finding;
  const investigation = evidencePanel(target, 'Investigation');
  if (!finding) investigation.append(empty('No journaled investigation finding for this incident.'));
  else {
    investigation.append(row('Root cause not verified', `Failed: ${finding.failing_observation_ids.join(', ')}. Healthy: ${finding.healthy_observation_ids.join(', ')}.`));
    const analysis = finding.analysis;
    if (analysis) {
      investigation.append(row(`${label(analysis.confidence)} confidence`, analysis.evidence_gaps.map(label).join(' · ')));
      for (const item of analysis.hypotheses) investigation.append(row(item.possibility,
        `${item.reproduction_test} Evidence: ${item.evidence_observation_ids.join(', ')}`));
      investigation.append(row('Baseline reproduction recommendation', analysis.baseline_reproduction_test));
    } else investigation.append(empty('No live model analysis recorded.'));
  }
  const reproduction = incident.receipts.find(receipt => 'reproduction_id' in receipt);
  const repair = incident.receipts.find(receipt => 'task_id' in receipt);
  const verification = incident.receipts.find(receipt => 'verification_id' in receipt);
  const reproductionPanel = evidencePanel(target, 'Reproduction evidence', reproduction ? row(label(reproduction.status),
    `Case ${reproduction.test_id} · control ${reproduction.control_result} · revision ${reproduction.revision.commit_sha}. Expected: ${reproduction.expected}. Actual: ${reproduction.actual ?? 'not recorded'}.`) : empty('No reproduction receipt recorded.'));
  const repairPanel = evidencePanel(target, 'Repair status', repair ? row(label(repair.status),
    `Task ${repair.task_id} · ${repair.candidate_revision ? `candidate ${repair.candidate_revision.commit_sha}` : 'no candidate revision'} · ${repair.pr_ref ? 'PR reference recorded' : 'no PR recorded'}`) : empty('No repair receipt recorded.'));
  const verificationPanel = evidencePanel(target, 'Independent verification', verification ? row(label(verification.verdict),
    `${incident.simulated ? 'Synthetic gate fixture' : 'Recorded quality gate'}: ${verification.sonar_gate} · candidate ${verification.candidate_revision.commit_sha}`) : empty('No verification receipt recorded.'));
  if (verification) for (const [title, checks] of [['Targeted', verification.targeted_checks], ['Healthy control', verification.healthy_control_checks], ['Regression', verification.regression_checks]]) {
    verificationPanel.append(row(title, checks.length ? checks.map(check => `${check.check_id}: ${label(check.result)}`).join(' · ') : 'No checks recorded'));
  }
  for (const [panel, receipt] of [[reproductionPanel, reproduction], [repairPanel, repair], [verificationPanel, verification]]) {
    if (receipt?.evidence_refs.length) panel.append(row('Evidence references', receipt.evidence_refs.map(item => `${item.kind}: ${item.ref}`).join(' · ')));
  }
  if (incident.history) {
    const { signature, occurrences } = incident.history;
    const history = evidencePanel(target, `Incident history · ${occurrences.length} recorded occurrence(s)`, node('code', signature));
    for (const record of occurrences) {
      const prior = record.incident;
      history.append(row(prior.run_id, `${prior.simulated ? 'Fixture' : 'Observed'} event ${date(prior.observed_at)} · revision ${prior.application_revision ?? 'unknown'} · affected: ${prior.affected_cohorts.map(cohortName).join('; ')}`));
      for (const event of record.transitions) history.append(row(`${event.synthetic ? 'Synthetic · ' : ''}${label(event.status)}`,
        `${date(event.at)}${event.detail ? ` · ${event.detail}` : ''} · ${event.evidence_ids.join(', ')}`));
      for (const item of record.observations) history.append(row(`${item.result} · ${cohortName(item.cohort)}`,
        `${item.cohort.simulated ? 'Fixture event' : 'Observed event'} ${date(item.timestamp)} · ${item.source_ref} · ${item.observation_id}`));
    }
  } else evidencePanel(target, 'Incident history', empty('No lifecycle history was recorded for this incident.'));
  if (expanded) for (const panel of target.querySelectorAll('details')) panel.open = expanded.has(panel.firstChild.textContent);
  if (incident.outcome) target.append(row(label(incident.outcome.status), incident.outcome.reason ?
    `${label(incident.outcome.stage)} · ${label(incident.outcome.reason)}` : 'Review required. No deployment is implied.'));
}

function showIncidents(run) {
  const list = $('incident-list');
  list.replaceChildren();
  const incidents = run?.incidents ?? [];
  const active = incidents.find(item => item.incident_id === selectedIncident) ?? incidents[0];
  selectedIncident = active?.incident_id;
  if (!incidents.length) list.append(empty(run ? 'No partial-outage incidents recorded for this run.' : 'No runs available.'));
  for (const incident of incidents) {
    const button = node('button', null, 'incident-button');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(incident === active));
    button.append(node('strong', `${incident.journey} · ${incident.comparison_key}`),
      node('small', `${incident.affected_cohorts.length} affected · ${incident.healthy_controls.length} healthy`),
      badge(incident.outcome ? label(incident.outcome.status) : incident.status, incident.simulated ? 'synthetic' : ''));
    button.onclick = () => {
      selectedIncident = incident.incident_id;
      for (const item of list.querySelectorAll('button')) item.setAttribute('aria-pressed', String(item === button));
      incidentDetail(incident);
      showWorkflow(run);
    };
    list.append(button);
  }
  incidentDetail(active);
}

function render(updateOptions = true) {
  const run = snapshot.runs.find(item => item.key === selectedRun) ?? snapshot.runs[0];
  selectedRun = run?.key;
  showFriday(selectedRun);
  const picker = $('run');
  if (updateOptions) picker.replaceChildren(...(snapshot.runs.length ? snapshot.runs.map(item => {
    const option = node('option', `${item.run_id} · ${item.mode === 'authorized_collection' ? 'authorized collection' : item.source} · ${item.simulation}`);
    option.value = item.key;
    return option;
  }) : [node('option', 'No recorded runs')]));
  picker.disabled = !run;
  if (run) picker.value = run.key;
  $('scope').textContent = run ? run.simulation.toUpperCase() : 'NO DATA';
  $('scope').className = `badge ${run?.simulation === 'synthetic' ? 'synthetic' : ''}`;
  const metrics = $('metrics');
  metrics.replaceChildren(...[['Observations', 'observations'], ['Partial incidents', 'incidents'],
    ['Synthetic review candidates', 'awaitingReview'], ['Escalations', 'escalated']].map(([name, key]) => {
    const metric = node('div', null, 'metric');
    metric.append(node('strong', run ? run.counts[key] : '—'), node('span', name));
    return metric;
  }));
  showIncidents(run);
  showWorkflow(run);
  showDistribution(run);
  showCollection(run);
  showRegions(run, updateOptions);
  const timeline = $('timeline');
  timeline.className = run?.activity.length ? 'timeline' : '';
  timeline.replaceChildren(...(run?.activity.length ? run.activity.map(event => row(`${label(event.step)} · ${event.state}`,
    `${event.source} · ${event.source === 'Local checkpoint' && event.step === 'monitor' && run.simulation === 'synthetic' ? 'scheduled at' : 'execution started'} ${date(event.at)}${event.updated ? ` · recorded update ${date(event.updated)}` : ''}`)) : [empty('No recorded agent checkpoints for this run.')]));
  $('recovery').replaceChildren(empty(run?.recovery.note ?? 'No recovery records available.'),
    ...(run?.recovery.events ?? []).map(event => row(label(event.kind),
      `${date(event.at)} · process ${event.pid}${event.step ? ` · ${event.step}` : ''}${event.detail ? ` · ${event.detail}` : ''}`)),
    ...(run && !run.recovery.events?.length ? [empty('No recovery events have been recorded for this workflow.')] : []),
    ...(run?.recovery.pending_checkpoints ?? []).map(cp => row(`${label(cp.step_id)} · pending checkpoint`, cp.operation_id)));
  morningReport(run);
}

function morningReport(run) {
  const target = $('morning');
  if (!run) { target.replaceChildren(empty('A morning report will appear when a run is persisted.')); return; }
  const c = run.counts;
  target.replaceChildren(badge(run.simulation.toUpperCase(), run.simulation === 'synthetic' ? 'synthetic' : ''),
    node('p', run.run_id), row('Run record window', `Run start record ${date(run.started_at)} · latest execution record ${date(run.last_recorded_at)}. These are not fixture event times or measured uptime.`),
    node('p', `${c.observations} observations: ${c.passing} passed, ${c.failing} failed, ${c.observations - c.passing - c.failing} unknown. ${c.incidents} potential partial outages.`, 'report-summary'),
    row('Review and escalation', `${c.awaitingReview} synthetic review candidates · ${c.escalated} escalations · ${c.pending} started checkpoints without a completed result.`));
  for (const incident of run.incidents) {
    const action = incident.outcome?.status === 'escalated' ? `Escalated: ${label(incident.outcome.reason)}` :
      incident.outcome ? label(incident.outcome.status) : 'No final worker decision recorded';
    target.append(row(`${incident.journey} · ${incident.comparison_key}`, `${action}. Tested affected: ${incident.affected_cohorts.map(cohortName).join('; ')}. Healthy controls: ${incident.healthy_controls.map(cohortName).join('; ')}.`));
  }
  for (const incident of run.incidents) {
    const history = incident.history;
    const latest = history?.occurrences.find(item => item.incident.incident_id === incident.incident_id)?.transitions.at(-1);
    if (latest) {
      const action = latest.status === 'awaiting_review' ? 'Review the synthetic candidate evidence; no real change was made.' :
        latest.status === 'escalated' ? latest.detail : latest.detail ?? 'Inspect the latest evidence and pending workflow steps.';
      target.append(row('Incident history / next action', `${history.occurrences.length} recorded occurrence(s) · ${label(latest.status)} · ${action}`));
    }
  }
  if (run.recovery.events?.length) {
    target.append(node('h3', 'Recorded workflow recovery'));
    for (const event of run.recovery.events) target.append(row(label(event.kind), `${date(event.at)} · ${event.step ?? 'workflow'}${event.detail ? ` · ${event.detail}` : ''}`));
  }
  if (run.mode === 'authorized_collection') {
    target.append(row('Authorized collection', `${run.collectionIssues.length} source issues · repair dispatch disabled`));
    for (const { assessment, decision } of run.collectionReviews ?? []) {
      target.append(row(`${assessment.comparison_key} · ${label(assessment.classification)}`, `${assessment.confidence} confidence · ${label(decision)}`));
    }
  }
  target.append(empty('Untested scope and unrecorded recovery events are unknown.'));
}

const stages = [['monitor', 'Monitoring'], ['triage', 'Triage'], ['investigate', 'Investigation'],
  ['worker-reproduction', 'Reproduction'], ['worker-repair', 'Repair'], ['worker-verification', 'Verification']];

function showWorkflow(run) {
  const target = $('workflow');
  if (!run) { target.replaceChildren(empty('Run the synthetic demo to see recorded workflow progression.')); return; }
  const track = node('ol', null, 'workflow');
  const incident = run.incidents.find(item => item.incident_id === selectedIncident);
  for (const [index, [key, name]] of stages.entries()) {
    const event = run.activity.find(item => item.step === key && (!item.incident_id || item.incident_id === incident?.incident_id));
    const failed = incident?.outcome?.status === 'escalated' && key === `worker-${incident.outcome.stage}`;
    const state = failed || event?.state === 'failed' ? ['Escalated / failed', 'warn'] :
      ['succeeded', 'completed'].includes(event?.state) ? ['Recorded', 'good'] :
        event?.state === 'started' ? ['Started', 'active'] : [event ? label(event.state) : 'Not recorded', ''];
    const cell = node('li', null, 'stage');
    cell.append(node('span', String(index + 1).padStart(2, '0'), 'stage-index'), node('strong', name), badge(...state));
    track.append(cell);
  }
  target.replaceChildren(track, empty('Recorded stages reflect persisted execution; a recorded receipt is not proof of a successful repair.'));
}

function showCollection(run) {
  const enabled = run?.mode === 'authorized_collection';
  $('collection-panel').hidden = !enabled;
  const target = $('collection-results');
  if (!enabled) { target.replaceChildren(); return; }
  target.replaceChildren(badge('AUTHORIZED COLLECTION'), empty('No synthetic fallback. Repair dispatch disabled. Untested impact is unknown.'));
  for (const issue of run.collectionIssues) target.append(row('Source unavailable or inconclusive', `${issue.source_ref} · ${label(issue.code)}`));
  if (run.collectionReviews === null) target.append(empty('No completed investigation handoff recorded yet.'));
  else if (!run.collectionReviews.length) target.append(empty('No classifiable signals recorded.'));
  for (const { assessment, decision, evidence } of run.collectionReviews ?? []) {
    const detail = evidencePanel(target, `${assessment.journey} / ${assessment.comparison_key} · ${label(assessment.classification)}`,
      row('Assessment', `${assessment.severity ?? 'No severity'} · ${assessment.confidence} confidence · ${label(decision)}`));
    for (const item of evidence) detail.append(row(`${label(item.source_type)} · ${item.result}`, `${item.source_ref} · ${item.observation_id}`));
  }
}

function showDistribution(run) {
  const target = $('distribution');
  if (!run?.counts.observations) { target.replaceChildren(empty('No recorded observations to chart.')); return; }
  const { passing, failing, observations } = run.counts;
  target.replaceChildren(...[['Passed', passing, 'pass'], ['Failed', failing, 'fail'], ['Unknown', observations - passing - failing, 'unknown']].map(([name, count, style]) => {
    const item = node('div', null, `bar ${style}`);
    const meter = node('meter');
    meter.max = observations;
    meter.value = count;
    meter.setAttribute('aria-label', `${name}: ${count} of ${observations}`);
    item.append(node('span', name), meter, node('strong', count));
    return item;
  }));
}

const dimensionNames = { region: 'Region', browser: 'Browser', os: 'Operating system', device: 'Device', journey: 'Journey' };
const cohortFilters = new Map();
let filterRun;
let filterSignature;

function showRegions(run, updateOptions) {
  const rows = run?.regional ?? [];
  if (filterRun !== run?.key) { cohortFilters.clear(); filterRun = run?.key; }
  const signature = JSON.stringify([run?.key, rows.map(item => item.cohort)]);
  if (!updateOptions || signature !== filterSignature) {
    filterSignature = signature;
    $('cohort-filters').replaceChildren(...Object.entries(dimensionNames).map(([key, name]) => {
      const labelElement = node('label', name);
      const select = node('select');
      select.disabled = !rows.length;
      select.append(node('option', `All ${name.toLowerCase()}`));
      select.firstChild.value = '';
      const options = [...new Set(rows.map(row => row.cohort[key]).filter(value => value != null))].sort();
      for (const option of options) select.append(node('option', option));
      if (!options.includes(cohortFilters.get(key))) cohortFilters.delete(key);
      select.value = cohortFilters.get(key) ?? '';
      select.onchange = () => { cohortFilters.set(key, select.value); renderRegions(rows); };
      labelElement.append(select);
      return labelElement;
    }));
  }
  renderRegions(rows);
}

function renderRegions(rows) {
  const target = $('regions');
  const filtered = rows.filter(item => [...cohortFilters].every(([key, value]) => !value || item.cohort[key] === value));
  if (!filtered.length) { target.replaceChildren(empty(rows.length ? 'No recorded checks match these cohort filters.' : 'No active cohort checks recorded.')); return; }
  const groups = new Map();
  for (const item of filtered) {
    const key = JSON.stringify([item.cohort.region, item.provenance]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  target.replaceChildren(...[...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, samples]) => {
    const first = samples[0];
    const counts = ['pass', 'fail', 'unknown'].map(result => samples.filter(item => item.result === result).length);
    const detail = node('details', null, 'evidence-panel');
    detail.append(node('summary', `${first.cohort.region ?? 'Region unknown'} · ${counts[0]} passed / ${counts[1]} failed / ${counts[2]} unknown`),
      badge(first.provenance === 'simulated_label' ? 'SIMULATED REGION' : 'PROBE LOCATION NOT VERIFIED', 'synthetic'));
    for (const item of samples) {
      const comparison = item.comparable.length ? item.comparable.map(other => `${other.region}: ${other.result} (${other.observation_id})`).join('; ') : 'Insufficient matched geographic evidence';
      detail.append(row(`${item.result.toUpperCase()} · ${item.cohort.journey} · ${cohortName(item.cohort)}`,
        `${item.comparison_key} · revision ${item.application_revision ?? 'unknown'} · ${item.observation_id}. Matched regions: ${comparison}.`));
    }
    return detail;
  }));
}

function navigate() {
  const section = ['overview', 'incidents', 'activity', 'report', 'friday'].find(id => `#${id}` === location.hash) ?? 'overview';
  for (const view of document.querySelectorAll('[data-view]')) view.hidden = view.id !== section;
  showFriday(selectedRun);
  for (const link of document.querySelectorAll('nav a')) {
    if (link.hash === `#${section}`) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

let demo;
let demoBusy = false;
let demoError = '';
let following;
function renderDemo() {
  $('demo').disabled = demoBusy || demo?.state === 'running' || !snapshot;
  const status = $('demo-status');
  status.hidden = !demo && !demoError;
  status.textContent = demoError || (demo ? `Synthetic demo ${demo.state} · ${demo.run_id} · execution started ${date(demo.started_at)}${demo.finished_at ? ` · ended ${date(demo.finished_at)}` : ''}` : '');
}

async function startDemo() {
  demoBusy = true;
  demoError = '';
  renderDemo();
  try {
    const response = await fetch('/api/demo', { method: 'POST', headers: { 'X-Nightshift-Action': 'synthetic-demo' }, signal: AbortSignal.timeout(5000) });
    if (response.status === 409) { demoError = 'A synthetic demo is already running.'; return; }
    if (!response.ok) throw new Error('Demo launch failed');
    demo = await response.json();
    following = `integration/${demo.run_id}`;
    location.hash = '#overview';
  } catch { demoError = 'Could not confirm demo launch. Check the recorded runs before retrying.'; }
  finally { demoBusy = false; renderDemo(); void refresh(); }
}

async function refresh() {
  if (fetching) return;
  fetching = true;
  try {
    const signal = AbortSignal.timeout(5000);
    const [response, progress] = await Promise.all([
      fetch('/api/dashboard', { signal }), fetch('/api/demo', { signal }),
    ]);
    if (!response.ok || !progress.ok) throw new Error('Dashboard API failed');
    const [next, latest] = await Promise.all([response.json(), progress.json()]);
    if (!demoBusy && (!demo || latest?.run_id === demo.run_id || latest?.started_at >= demo.started_at)) demo = latest;
    const follow = following && next.runs.some(run => run.key === following);
    if (follow) { selectedRun = following; following = undefined; selectedIncident = undefined; }
    else if (following && demo?.state === 'failed') following = undefined;
    if (follow || !snapshot || JSON.stringify(snapshot.runs) !== JSON.stringify(next.runs)) {
      snapshot = next;
      render();
    } else snapshot = next;
    const messages = [];
    if (next.unavailable.length) messages.push(`Could not read: ${next.unavailable.join(', ')}.`);
    if (next.truncated) messages.push('Showing the latest 30 runs per record source.');
    $('notice').hidden = !messages.length;
    $('notice').textContent = messages.join(' ');
    $('freshness').textContent = `Updated ${new Date(next.fetched_at).toLocaleTimeString()} · refreshes every 10s`;
  } catch {
    $('notice').hidden = false;
    $('notice').textContent = snapshot ? 'Refresh failed. Showing the last available records.' : 'Could not load local records. Check that the dashboard server is running.';
    $('freshness').textContent = 'Refresh unavailable';
  } finally { fetching = false; renderDemo(); }
}
$('run').onchange = event => { following = undefined; selectedRun = event.target.value; selectedIncident = undefined; render(false); };
$('refresh').onclick = refresh;
$('demo').onclick = startDemo;
window.addEventListener('hashchange', navigate);
navigate();
void refresh();
setInterval(() => { if (demo?.state === 'running' || following) void refresh(); }, 700);
setInterval(refresh, 10_000);
