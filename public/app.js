const $ = (selector) => document.querySelector(selector);
const state = { app: null, availability: null, project: null, task: null, patch: null, tab: 'changes', expanded: new Set() };
const provider = { codex: 'Codex', claude: 'Claude Code', pair: 'Codex + Claude', system: 'MegaMind' };
const status = { queued: 'Queued', running: 'Running', stopping: 'Stopping', stopped: 'Stopped', failed: 'Needs attention',
  ready: 'Ready for review', completed: 'Completed', applying: 'Applying', applied: 'Applied' };
const fragment = location.hash.slice(1);
if (/^[A-Za-z0-9_-]{43}$/.test(fragment)) {
  sessionStorage.setItem('megamind-session', fragment);
  history.replaceState(null, '', './');
}
const token = sessionStorage.getItem('megamind-session');

function node(tag, className, content) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (content !== undefined) el.textContent = content;
  return el;
}

function button(style, label, action) {
  const item = node('button', style, label);
  item.type = 'button';
  item.addEventListener('click', action);
  return item;
}

async function api(route, body) {
  const response = await fetch('/api/' + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'This request could not be completed.');
  return data;
}

function message(text, failed = false) {
  const box = $('#notification');
  box.textContent = text;
  box.hidden = !text;
  box.classList.toggle('fail', failed);
}

function project() {
  return state.app?.projects.find((item) => item.id === state.project);
}

function current() {
  return state.app?.tasks.find((task) => task.id === state.task);
}

function renderProjects() {
  const active = project();
  $('#crumb-project').textContent = active?.name ?? 'Overview';
  $('#project-title').textContent = active?.name ?? 'Your workspace';
  $('#project-path').textContent = active?.demo ? 'Sample JavaScript library' : active?.root ?? 'Add a local Git project to start.';
  $('#new-project').hidden = state.app.demo;
  $('#run').disabled = !active;
  $('#demo-flag').hidden = !state.app.demo;
  $('#demo-copy').hidden = !state.app.demo;
  $('#approval-label').hidden = state.app.demo || !active;
  $('#snapshot-badge').textContent = active ? active.files + ' eligible ' + (active.files === 1 ? 'file' : 'files') : 'Work copy';
  $('#snapshot-badge').title = active && !active.demo ? active.excluded + ' tracked files excluded during the initial scan.' : '';

  $('#projects').replaceChildren(...state.app.projects.map((item) => {
    const control = button('project-button', '', () => {
      state.project = item.id;
      state.task = null;
      state.patch = null;
      $('#approval').checked = false;
      render();
    });
    control.setAttribute('aria-current', item.id === state.project ? 'true' : 'false');
    control.append(node('span', 'project-icon', item.name.slice(0, 1).toUpperCase()), node('span', 'project-button-name', item.name));
    return control;
  }));
}

function renderAssistants() {
  $('#provider-cards').replaceChildren(...['codex', 'claude'].map((key) => {
    const item = state.availability?.[key];
    const details = node('div', 'status-block');
    details.append(node('i', 'dot' + (item?.ready || state.app.demo ? ' ready' : '')));
    const label = node('div');
    const sub = state.app.demo ? 'Simulated' : item ? item.installed ? item.authentication : 'CLI not installed' : 'Checking local CLI';
    label.append(node('b', '', provider[key]), node('small', '', sub));
    details.append(label);
    return details;
  }));
}

function renderTasks() {
  const tasks = state.app.tasks.filter((task) => task.projectId === state.project).reverse();
  $('#queue-count').textContent = String(tasks.length);
  $('#tasks').replaceChildren(...tasks.map((task) => {
    const row = node('li');
    const control = button('task-button', '', () => {
      state.task = task.id;
      state.patch = null;
      state.tab = task.changeCount ? 'changes' : 'activity';
      state.expanded = new Set();
      render();
      void loadPatch();
    });
    control.setAttribute('aria-current', task.id === state.task ? 'true' : 'false');
    control.append(node('span', 'task-name', task.prompt), node('span', 'task-status ' + task.state, status[task.state]),
      node('span', 'task-meta', provider[task.mode] + ' · ' + new Date(task.created).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })));
    row.append(control);
    return row;
  }));
  if (!tasks.length) $('#tasks').append(node('li', 'hint', 'Tasks you queue for this project will appear here.'));
}

function renderChanges(pane, task) {
  if (!task.changeCount) {
    pane.append(node('p', 'hint', ['queued', 'running', 'stopping'].includes(task.state) ? 'Changes will appear after the run.' : 'This task produced no reviewable changes.'));
    return;
  }
  if (!state.patch) {
    pane.append(node('p', 'hint', 'Loading changes…'));
    return;
  }
  for (const [i, file] of state.patch.files.entries()) {
    const details = node('details', 'file');
    details.open = i === 0 ? !state.expanded.has('close:' + file.label) : state.expanded.has(file.label);
    details.addEventListener('toggle', () => {
      const set = state.expanded;
      if (i === 0) { if (details.open) set.delete('close:' + file.label); else set.add('close:' + file.label); }
      else if (details.open) set.add(file.label);
      else set.delete(file.label);
    });
    const heading = node('summary');
    heading.append(node('code', '', file.label), node('span', 'file-kind', file.type));
    details.append(heading);
    if (file.lines) {
      const preview = node('pre', 'diff');
      for (const line of file.lines) {
        const row = node('span', 'diff-line ' + line.kind);
        const mark = line.kind === 'removed' ? '−' : line.kind === 'added' ? '+' : ' ';
        row.append(node('span', 'diff-num', String(line.b ?? line.a) + ' ' + mark), document.createTextNode(line.text));
        preview.append(row);
      }
      details.append(preview);
    } else {
      const copies = node('div', 'file-copies');
      copies.append(node('h3', '', 'Before'), node('pre', '', file.before ?? 'File did not exist.'),
        node('h3', '', 'After'), node('pre', '', file.after ?? 'File removed.'));
      details.append(copies);
    }
    pane.append(details);
  }
}

function renderActivity(pane, task) {
  const records = node('ul', 'timeline');
  for (const item of task.events) {
    const row = node('li', item.type);
    const origin = task.demo && item.provider !== 'system' ? 'Simulated ' + provider[item.provider] : provider[item.provider] ?? item.provider;
    const result = item.type === 'check' ? item.exitCode === null ? ' · No exit code' : ' · Exit ' + item.exitCode : '';
    row.append(node('b', '', origin + result), node('p', '', item.message));
    records.append(row);
  }
  if (task.error) {
    const row = node('li', 'error');
    row.append(node('b', '', 'Task status'), node('p', '', task.error));
    records.append(row);
  }
  pane.append(records.childElementCount ? records : node('p', 'hint', task.state === 'queued' ? 'Waiting for the previous task.' : 'Activity will appear here.'));
}

function renderDetail() {
  const task = current();
  $('#review-body').hidden = !task;
  $('#review-empty').hidden = Boolean(task);
  $('#review-actions').hidden = !task;
  $('#detail-title').textContent = task ? status[task.state] : 'Task details';
  $('#detail-subtitle').textContent = task ? (task.stage ?? provider[task.mode]) + ' · ' + task.prompt : 'Select a task to see its activity and changes.';
  if (!task) return;
  $('#changes-count').textContent = task.changeCount ? String(task.changeCount) : '';
  $('#review-actions').replaceChildren();
  if (['queued', 'running', 'stopping'].includes(task.state)) {
    const stop = button('danger-button', task.state === 'queued' ? 'Cancel task' : task.state === 'stopping' ? 'Stopping…' : 'Stop task', async () => {
      try { await api('tasks/' + task.id + '/stop', {}); await refresh(); } catch (error) { message(error.message, true); }
    });
    stop.disabled = task.state === 'stopping';
    $('#review-actions').append(node('span', 'hint', 'Work copy'), stop);
  } else if (task.state === 'ready') {
    const apply = button('primary', task.demo ? 'Demo preview' : 'Review and apply', () => {
      const location = project()?.root ?? '';
      $('#apply-copy').textContent = 'Apply the ' + task.changeCount + ' reviewed files to ' + location + '?';
      $('#apply-dialog').showModal();
    });
    apply.disabled = task.demo || !state.patch;
    $('#review-actions').append(node('span', 'hint', task.demo ? 'Sample project · Original files untouched' : 'Original files untouched'), apply);
  } else if (task.state === 'applied') {
    $('#review-actions').append(node('span', 'task-status applied', 'Saved to working tree'));
  }
  const tabs = ['changes', 'activity'];
  for (const tab of tabs) {
    const selected = state.tab === tab;
    const element = $('#' + tab + '-tab');
    element.setAttribute('aria-selected', String(selected));
    element.tabIndex = selected ? 0 : -1;
  }
  const pane = $('#detail-pane');
  pane.replaceChildren();
  pane.setAttribute('aria-labelledby', state.tab + '-tab');
  if (state.tab === 'changes') renderChanges(pane, task);
  else renderActivity(pane, task);
}

function render() {
  renderProjects();
  renderAssistants();
  renderTasks();
  renderDetail();
}

async function loadPatch() {
  const task = current();
  if (!task?.changeCount) return;
  const lookup = task.id;
  try {
    const result = await api('tasks/' + lookup);
    if (current()?.id !== lookup) return;
    state.patch = result;
    renderDetail();
  } catch (error) {
    message(error.message, true);
  }
}

let refreshing = false;
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    const previous = current();
    const previousDate = previous?.updated;
    const old = state.app;
    state.app = await api('state');
    if (!project()) state.project = state.app.projects[0]?.id ?? null;
    const task = current();
    if (previous?.state !== 'ready' && task?.state === 'ready') state.tab = 'changes';
    if (JSON.stringify(old) !== JSON.stringify(state.app)) render();
    if (state.tab === 'changes' && task?.changeCount && (!state.patch || task.updated !== previousDate)) await loadPatch();
  } finally {
    refreshing = false;
  }
}

$('#new-project').addEventListener('click', () => {
  $('#project-error').hidden = true;
  $('#project-dialog').showModal();
  $('#project-input').focus();
});

document.querySelectorAll('[data-close]').forEach((control) => {
  control.addEventListener('click', () => $('#' + control.dataset.close).close());
});

$('#project-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#project-error').hidden = true;
  const add = $('#add-project');
  add.disabled = true;
  try {
    const added = await api('projects', { path: $('#project-input').value.trim() });
    state.project = added.id;
    state.task = null;
    state.patch = null;
    $('#project-form').reset();
    $('#project-dialog').close();
    await refresh();
    render();
  } catch (error) {
    $('#project-error').textContent = error.message;
    $('#project-error').hidden = false;
  } finally { add.disabled = false; }
});

$('#composer').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#run').disabled = true;
  message('');
  try {
    const added = await api('tasks', {
      projectId: state.project,
      mode: new FormData(event.currentTarget).get('mode'),
      prompt: $('#prompt').value,
      approved: $('#approval').checked
    });
    state.task = added.id;
    state.patch = null;
    state.tab = 'activity';
    state.expanded = new Set();
    if (!state.app.demo) $('#prompt').value = '';
    $('#approval').checked = false;
    await refresh();
  } catch (error) {
    message(error.message, true);
  } finally { $('#run').disabled = !project(); }
});

$('#apply-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const task = current();
  if (!task) return;
  $('#confirm-apply').disabled = true;
  try {
    await api('tasks/' + task.id + '/apply', { confirmed: true });
    $('#apply-dialog').close();
    message('Reviewed changes saved to the project.');
    await refresh();
  } catch (error) {
    $('#apply-dialog').close();
    message(error.message, true);
    await refresh();
  } finally { $('#confirm-apply').disabled = false; }
});

function chooseTab(tab, focus = false) {
  state.tab = tab;
  renderDetail();
  if (focus) $('#' + tab + '-tab').focus();
  if (tab === 'changes') void loadPatch();
}

for (const tab of ['changes', 'activity']) {
  const control = $('#' + tab + '-tab');
  control.addEventListener('click', () => chooseTab(tab));
  control.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    chooseTab(event.key === 'Home' ? 'changes' : event.key === 'End' ? 'activity' : tab === 'changes' ? 'activity' : 'changes', true);
  });
}

try {
  await refresh();
  if (state.app.demo) $('#prompt').value = state.app.demoPrompt;
  else {
    void api('providers').then((data) => {
      state.availability = data;
      renderAssistants();
    }).catch((error) => message(error.message, true));
  }
  setInterval(() => refresh().catch((error) => message(error.message, true)), 1100);
} catch (error) {
  $('#run').disabled = true;
  $('#new-project').disabled = true;
  message(error.message, true);
}
