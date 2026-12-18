import { createWorkspaceClient } from './api-client.mjs';
import { citationReference, CITATION_FORMAT } from './shared/rag.mjs';

const $ = (selector) => document.querySelector(selector);
const state = { client: null, bootstrap: null, session: null, selected: new Set(), busy: false, view: 'chat', last: null };
let toastTimer;
const timeFormat = new Intl.DateTimeFormat('en', {hour: '2-digit', minute: '2-digit'});
const node = (tag, className, text) => { const el = document.createElement(tag); if (className) el.className = className; if (text !== undefined) el.textContent = text; return el; };

function toast(message) {
  $('#toast').textContent = message;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 6500);
}
function readableDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : timeFormat.format(date);
}
function messageReference(message, citation, index) {
  const number = citation.index || index + 1;
  return message.citationFormat === CITATION_FORMAT ? citationReference(number) : `[${number}]`;
}
function setBusy(value) {
  state.busy = value;
  $('#sendButton').disabled = value || !state.selected.size;
  $('#question').disabled = value;
  $('#newChat').disabled = value;
  $('#clearChat').disabled = value;
  $('#workingState').hidden = !value;
  $('#chatForm').setAttribute('aria-busy', String(value));
  if (value) $('#chatScroll').scrollTop = $('#chatScroll').scrollHeight;
}
function switchView(view) {
  state.view = view;
  $('#chatWorkspace').hidden = view !== 'chat';
  $('#knowledgeView').hidden = view !== 'knowledge';
  $('#chatNav').classList.toggle('active', view === 'chat');
  $('#knowledgeNav').classList.toggle('active', view === 'knowledge');
  $('#viewTitle').textContent = view === 'knowledge' ? 'Knowledge base' : state.session?.title || 'New conversation';
  $('#sidebar').classList.remove('open');
  $('#menuButton').setAttribute('aria-expanded', 'false');
}
function syncSelection() {
  const count = state.selected.size;
  const all = state.bootstrap?.documents?.length || 0;
  $('#selectedSourceCount').textContent = count === all && count ? 'all sources' : `${count} source${count === 1 ? '' : 's'}`;
  $('#sendButton').disabled = state.busy || !count;
}
function renderLibrary() {
  const docs = state.bootstrap.documents || [];
  $('#documentCount').textContent = docs.length;
  $('#welcomeDocumentCount').textContent = docs.length;
  $('#metricDocuments').textContent = docs.length;
  $('#metricChunks').textContent = docs.reduce((total, doc) => total + (Number(doc.chunkCount) || 0), 0);
  const list = document.createDocumentFragment();
  const grid = document.createDocumentFragment();
  for (const doc of docs) {
    const row = node('div', 'document-row');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = state.selected.has(doc.id);
    checkbox.setAttribute('aria-label', `Search ${doc.title}`);
    checkbox.addEventListener('change', () => { checkbox.checked ? state.selected.add(doc.id) : state.selected.delete(doc.id); syncSelection(); });
    const fileIcon = node('span', 'doc-file', '▤');
    fileIcon.setAttribute('aria-hidden', 'true');
    const button = node('button');
    button.type = 'button';
    button.title = `Read ${doc.title}`;
    button.append(node('strong', '', doc.title), node('small', '', `${doc.chunkCount || 0} passages · ${doc.source === 'upload' ? 'Uploaded' : 'Sample'}`));
    button.addEventListener('click', () => openDocument(doc.id));
    row.append(checkbox, fileIcon, button);
    list.append(row);
    const card = node('button', 'knowledge-card');
    card.type = 'button';
    card.append(node('span', 'card-file', '▤'), node('h2', '', doc.title), node('p', '', doc.filename || doc.tag || 'Knowledge source'), node('small', '', `${doc.wordCount || 0} words · ${doc.chunkCount || 0} searchable passages ↗`));
    card.addEventListener('click', () => openDocument(doc.id));
    grid.append(card);
  }
  $('#documents').replaceChildren(list);
  $('#knowledgeGrid').replaceChildren(grid);
  syncSelection();
}
function renderSessions() {
  const sessions = state.bootstrap.sessions || [];
  $('#sessionCount').textContent = sessions.length;
  const fragment = document.createDocumentFragment();
  for (const session of sessions) {
    const button = node('button', 'session-button');
    button.type = 'button';
    button.classList.toggle('selected', state.session?.id === session.id);
    button.append(node('span', '', session.title || 'New conversation'), node('small', '', String(session.messageCount || 0)));
    button.addEventListener('click', async () => {
      if (state.busy) return;
      try { state.session = await state.client.getSession(session.id); renderMessages(); renderSessions(); switchView('chat'); }
      catch (error) { toast(error.message || 'Could not open this conversation.'); }
    });
    fragment.append(button);
  }
  if (!sessions.length) fragment.append(node('p', 'empty-small', 'Your conversations will appear here.'));
  $('#sessions').replaceChildren(fragment);
}
function renderMessages() {
  const messages = state.session?.messages || [];
  $('#welcome').hidden = messages.length > 0;
  $('#viewTitle').textContent = state.session?.title || 'New conversation';
  const fragment = document.createDocumentFragment();
  for (const message of messages) fragment.append(messageElement(message));
  $('#messages').replaceChildren(fragment);
  state.last = [...messages].reverse().find(message => message.role === 'assistant') || null;
  renderInspector(state.last);
  $('#chatScroll').scrollTop = $('#chatScroll').scrollHeight;
}
function messageElement(message) {
  const isUser = message.role === 'user';
  const article = node('article', `message ${isUser ? 'user' : 'assistant'}`);
  const header = node('div', 'message-header');
  const avatar = node('span', 'message-avatar', isUser ? 'YOU' : '✦');
  avatar.setAttribute('aria-hidden', 'true');
  header.append(avatar, node('strong', '', isUser ? 'You' : 'Atlas'));
  if (!isUser) header.append(node('small', '', message.mode === 'live' ? 'Live AI' : 'Source preview'));
  header.append(node('span', 'message-time', readableDate(message.createdAt)));
  article.append(header, node('p', 'message-content', message.content || message.text || ''));
  if (!isUser && message.citations?.length) {
    const refs = node('div', 'message-citations');
    message.citations.forEach((citation, index) => {
      const button = node('button', 'citation-chip', `${messageReference(message, citation, index)} ${citation.title}`);
      button.type = 'button';
      button.addEventListener('click', () => openCitation(citation, index));
      refs.append(button);
    });
    article.append(refs);
  }
  if (!isUser) {
    const actions = node('div', 'message-actions');
    const copy = node('button', '', 'Copy answer');
    copy.type = 'button';
    copy.addEventListener('click', async () => { try { await navigator.clipboard.writeText(message.content || ''); toast('Answer copied.'); } catch { toast('Copy is unavailable in this browser.'); } });
    const inspect = node('button', '', 'Inspect sources ↗');
    inspect.type = 'button';
    inspect.addEventListener('click', () => { renderInspector(message); $('#inspector').classList.add('open'); $('#inspectorButton').setAttribute('aria-expanded','true'); setInspectorTab('sources'); });
    actions.append(copy, inspect);
    article.append(actions);
  }
  return article;
}
function renderInspector(message) {
  const citations = message?.citations || [];
  $('#citationCount').textContent = citations.length;
  $('#sourceEmpty').hidden = citations.length > 0;
  const latency = message?.metrics?.latencyMs;
  $('#metricTime').textContent = Number.isFinite(latency) ? latency >= 1000 ? `${(latency/1000).toFixed(1)}s` : `${Math.round(latency)}ms` : '—';
  const cards = document.createDocumentFragment();
  citations.forEach((citation, index) => {
    const card = node('button', 'source-card');
    card.type = 'button';
    const head = node('div', 'source-card-header');
    head.append(node('span', 'source-index', String(citation.index || index+1)), node('strong', '', citation.title));
    card.append(head, node('p', '', citation.text || ''), node('small', '', `${citation.section || 'Source passage'}${citation.lineStart ? ` · lines ${citation.lineStart}–${citation.lineEnd || citation.lineStart}` : ''} ↗`));
    card.addEventListener('click', () => openCitation(citation, index));
    cards.append(card);
  });
  $('#citations').replaceChildren(cards);
  const trace = document.createDocumentFragment();
  for (const step of message?.trace || []) {
    const item = node('article', 'trace-item');
    item.append(node('h3', '', step.label || step.id), node('p', '', step.detail || ''));
    if (Number.isFinite(step.durationMs)) item.append(node('small', '', `${step.durationMs.toFixed(0)} ms`));
    trace.append(item);
  }
  if (!message?.trace?.length) trace.append(node('p', 'empty-small', 'Execution details appear after your first question.'));
  $('#trace').replaceChildren(trace);
}
function setInspectorTab(tab) {
  const sources = tab === 'sources';
  $('#sourcesTab').setAttribute('aria-selected', String(sources));
  $('#stepsTab').setAttribute('aria-selected', String(!sources));
  $('#sourcesPanel').hidden = !sources;
  $('#stepsPanel').hidden = sources;
}
async function openDocument(id) {
  try {
    const doc = await state.client.getDocument(id);
    $('#documentDialogTitle').textContent = doc.title;
    $('#documentDialogCategory').textContent = doc.source === 'upload' ? 'UPLOADED SOURCE' : 'FICTIONAL SAMPLE SOURCE';
    $('#documentMeta').textContent = `${doc.filename || ''}${doc.wordCount ? ` · ${doc.wordCount} words` : ''}`;
    $('#documentBody').textContent = doc.text || doc.content || '';
    $('#documentDialog').showModal();
  } catch (error) { toast(error.message || 'This source could not be opened.'); }
}
function openCitation(citation, index) {
  $('#documentDialogTitle').textContent = citation.title;
  $('#documentDialogCategory').textContent = `CITED PASSAGE ${citation.index || index + 1}`;
  $('#documentMeta').textContent = `${citation.section || 'Retrieved context'}${citation.lineStart ? ` · Lines ${citation.lineStart}–${citation.lineEnd || citation.lineStart}` : ''}`;
  $('#documentBody').textContent = citation.text || '';
  $('#documentDialog').showModal();
}
async function refreshBootstrap() {
  state.bootstrap = await state.client.bootstrap();
  renderLibrary();
  renderSessions();
}
async function newConversation() {
  if (state.busy) return;
  try {
    state.session = await state.client.createSession();
    await refreshBootstrap();
    renderMessages();
    switchView('chat');
    $('#question').value = '';
    $('#question').focus();
  } catch (error) { toast(error.message || 'Could not create a conversation.'); }
}
async function sendQuestion(text) {
  const message = text.trim();
  if (!message || state.busy) return;
  if (!state.selected.size) { toast('Choose at least one source to search.'); return; }
  if (message.length > 1500) { toast('Keep your question under 1,500 characters.'); return; }
  switchView('chat');
  setBusy(true);
  try {
    if (!state.session) state.session = await state.client.createSession();
    const optimistic = {id: 'pending-user', role: 'user', content: message, createdAt: new Date().toISOString()};
    $('#welcome').hidden = true;
    $('#messages').append(messageElement(optimistic));
    $('#question').value = '';
    $('#chatScroll').scrollTop = $('#chatScroll').scrollHeight;
    const reply = await state.client.chat({sessionId: state.session.id, message, mode: $('#modeSelect').value, documentIds: [...state.selected]});
    state.session = await state.client.getSession(state.session.id);
    await refreshBootstrap();
    renderMessages();
    if (reply?.refused) toast('The selected sources do not provide enough context. Try another question or add a source.');
  } catch (error) {
    if (state.session) { try { state.session = await state.client.getSession(state.session.id); renderMessages(); } catch {} }
    toast(error.message || 'The response could not be completed. Your conversation is preserved.');
  } finally {
    setBusy(false);
    $('#question').focus();
    $('#chatScroll').scrollTop = $('#chatScroll').scrollHeight;
  }
}
function showAddSource() {
  $('#sourceError').textContent = '';
  $('#sourceDialog').showModal();
}
async function initialize() {
  $('#loadingScreen').hidden = false;
  $('#loadingMessage').textContent = 'Opening your workspace…';
  $('#retryButton').hidden = true;
  try {
    state.client = await createWorkspaceClient();
    state.bootstrap = await state.client.bootstrap();
    state.selected = new Set((state.bootstrap.documents || []).map(doc => doc.id));
    renderLibrary();
    const live = state.bootstrap.health?.live;
    const liveOption = $('#modeSelect').querySelector('option[value="live"]');
    liveOption.disabled = !(live?.enabled && live?.configured);
    liveOption.textContent = liveOption.disabled ? 'Live AI · setup required' : 'Live AI';
    if (state.bootstrap.sessions?.length) state.session = await state.client.getSession(state.bootstrap.sessions[0].id);
    renderSessions();
    renderMessages();
    $('#loadingScreen').hidden = true;
  } catch (error) {
    $('#loadingMessage').textContent = error.message || 'The workspace could not load.';
    $('#retryButton').hidden = false;
  }
}

$('#chatForm').addEventListener('submit', event => { event.preventDefault(); sendQuestion($('#question').value); });
$('#question').addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); sendQuestion($('#question').value); } });
$('#newChat').addEventListener('click', newConversation);
$('#clearChat').addEventListener('click', newConversation);
$('#chatNav').addEventListener('click', () => switchView('chat'));
$('#knowledgeNav').addEventListener('click', () => switchView('knowledge'));
for (const id of ['addSource','addSourceSmall','addSourceLibrary','attachSource']) $(`#${id}`).addEventListener('click', showAddSource);
document.querySelectorAll('.suggestion').forEach(button => button.addEventListener('click', () => sendQuestion(button.dataset.question)));
document.querySelectorAll('.close-dialog').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
document.querySelectorAll('dialog').forEach(dialog => dialog.addEventListener('click', event => { if (event.target === dialog) { const rect = dialog.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close(); } }));
$('#sourcesTab').addEventListener('click', () => setInspectorTab('sources'));
$('#stepsTab').addEventListener('click', () => setInspectorTab('steps'));
for (const [id, other] of [['sourcesTab','stepsTab'],['stepsTab','sourcesTab']]) $(`#${id}`).addEventListener('keydown', event => { if (['ArrowLeft','ArrowRight'].includes(event.key)) { event.preventDefault(); $(`#${other}`).click(); $(`#${other}`).focus(); } });
$('#modeSelect').addEventListener('change', () => {
  const live = $('#modeSelect').value === 'live';
  $('#modeBadge').replaceChildren(node('span','status-dot'), document.createTextNode(live ? 'Live AI' : 'Source preview'));
  $('#modeNote').textContent = live ? 'Live AI · Answers can be incorrect. Open citations to review their sources.' : 'Interactive demo · Answers quote source passages. No language model is running.';
});
$('#menuButton').addEventListener('click', () => { const open = $('#sidebar').classList.toggle('open'); $('#menuButton').setAttribute('aria-expanded', String(open)); });
$('#inspectorButton').addEventListener('click', () => { const open = $('#inspector').classList.toggle('open'); $('#inspectorButton').setAttribute('aria-expanded', String(open)); });
document.addEventListener('click', event => { if (!event.target.closest('#sidebar') && !event.target.closest('#menuButton')) { $('#sidebar').classList.remove('open'); $('#menuButton').setAttribute('aria-expanded','false'); } if (!event.target.closest('#inspector') && !event.target.closest('#inspectorButton') && !event.target.closest('.message-actions')) { $('#inspector').classList.remove('open'); $('#inspectorButton').setAttribute('aria-expanded','false'); } });
document.addEventListener('keydown', event => { if (event.key === 'Escape') { $('#sidebar').classList.remove('open'); $('#inspector').classList.remove('open'); $('#menuButton').setAttribute('aria-expanded','false'); $('#inspectorButton').setAttribute('aria-expanded','false'); } if (event.key.toLowerCase() === 'n' && !event.ctrlKey && !event.metaKey && !event.altKey && !['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName) && !document.querySelector('dialog[open]')) newConversation(); });
$('#sourceFile').addEventListener('change', async () => {
  const file = $('#sourceFile').files[0];
  if (!file) return;
  if (!/\.(txt|md)$/i.test(file.name) || file.size > 2*1024*1024) { $('#sourceError').textContent = 'Choose a .txt or .md file smaller than 2 MB.'; $('#sourceFile').value = ''; return; }
  try {
    const text = await file.text();
    if (text.length > 50000) { $('#sourceError').textContent = 'Keep source content under 50,000 characters.'; return; }
    $('#sourceText').value = text;
    if (!$('#sourceTitle').value.trim()) $('#sourceTitle').value = file.name.replace(/\.[^.]+$/, '').replace(/[-_]/g,' ');
    $('#fileLabel').textContent = file.name;
    $('#sourceError').textContent = '';
  } catch { $('#sourceError').textContent = 'This file could not be read.'; }
});
$('#sourceForm').addEventListener('submit', async event => {
  event.preventDefault();
  const title = $('#sourceTitle').value.trim();
  const text = $('#sourceText').value.trim();
  if (!title || !text) return;
  $('#saveSource').disabled = true;
  $('#sourceError').textContent = '';
  try {
    const filename = $('#sourceFile').files[0]?.name || `${title.replace(/[^a-z0-9_-]+/gi,'-').toLowerCase()}.md`;
    const document = await state.client.addDocument({filename, title, text});
    state.selected.add(document.id);
    await refreshBootstrap();
    $('#sourceDialog').close();
    $('#sourceForm').reset();
    $('#fileLabel').textContent = 'Choose a .txt or .md file';
    toast('Source added. You can now ask questions about it.');
  } catch (error) { $('#sourceError').textContent = error.message || 'The source could not be added.'; }
  finally { $('#saveSource').disabled = false; }
});
$('#retryButton').addEventListener('click', initialize);
initialize();
