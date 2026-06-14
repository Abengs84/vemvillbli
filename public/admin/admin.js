const $ = (sel) => document.querySelector(sel);

const ADMIN_TOKEN_KEY = 'vvb_admin_token';

let adminToken = '';
let socket = null;
let state = null;
let questions = [];
let activeTab = 'control';
let finalResults = null;

const PHASE_LABELS = {
  lobby: 'Lobby',
  question: 'Fråga aktiv',
  locked: 'Väntar på nästa',
  finished: 'Avslutad',
};

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...options.headers };
  if (adminToken) headers['X-Admin-Token'] = adminToken;
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function formatTime(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function switchTab(tab) {
  activeTab = tab;
  $('#view-control').classList.toggle('hidden', tab !== 'control');
  $('#view-questions').classList.toggle('hidden', tab !== 'questions');
  $('#tab-control').classList.toggle('nav-btn-active', tab === 'control');
  $('#tab-questions').classList.toggle('nav-btn-active', tab === 'questions');
}

async function init() {
  const check = await fetch('/api/admin/check').then((r) => r.json());
  const savedToken = sessionStorage.getItem(ADMIN_TOKEN_KEY);
  if (savedToken) {
    adminToken = savedToken;
    try {
      await api('/api/admin/state');
      $('#login-screen').classList.add('hidden');
      startApp();
      return;
    } catch {
      adminToken = '';
      sessionStorage.removeItem(ADMIN_TOKEN_KEY);
    }
  }

  if (check.needsPassword) {
    $('#login-screen').classList.remove('hidden');
    $('#login-btn').onclick = async () => {
      try {
        const data = await api('/api/admin/auth', {
          method: 'POST',
          body: JSON.stringify({ password: $('#login-password').value }),
        });
        adminToken = data.token || '';
        sessionStorage.setItem(ADMIN_TOKEN_KEY, adminToken);
        $('#login-screen').classList.add('hidden');
        $('#login-error').textContent = '';
        startApp();
      } catch (e) {
        $('#login-error').textContent = e.message;
      }
    };
  } else {
    startApp();
  }
}

function stopApp() {
  if (!socket) return;
  socket.removeAllListeners();
  socket.io.reconnection(false);
  socket.disconnect();
  socket = null;
}

function showLoginAgain(message) {
  stopApp();
  adminToken = '';
  sessionStorage.removeItem(ADMIN_TOKEN_KEY);
  $('#app').classList.add('hidden');
  $('#login-screen').classList.remove('hidden');
  $('#login-error').textContent = message || 'Sessionen avslutades. Logga in igen.';
}

function startApp() {
  stopApp();
  $('#app').classList.remove('hidden');
  socket = io();
  socket.on('connect', () => {
    socket.emit('join', { role: 'admin', token: adminToken });
  });
  socket.on('auth-error', (data) => {
    showLoginAgain(data?.error || 'Sessionen avslutades. Logga in igen.');
  });
  socket.on('state', applyState);
  socket.on('results', (data) => {
    finalResults = data;
    renderFinalLeaderboard(data);
  });
  loadInitial();

  $('#tab-control').onclick = () => switchTab('control');
  $('#tab-questions').onclick = () => switchTab('questions');
  $('#save-settings-btn').onclick = saveSettings;
  $('#start-competition-btn').onclick = () => action('/api/admin/start-competition');
  $('#next-question-btn').onclick = () => action('/api/admin/next-question');
  $('#lock-question-btn').onclick = () => action('/api/admin/lock-question');
  $('#finish-btn').onclick = () => action('/api/admin/finish');
  $('#reset-btn').onclick = async () => {
    if (!confirm('Starta om allt? Deltagare och poäng nollställs.')) return;
    await action('/api/admin/reset');
  };
  $('#add-question-btn').onclick = addQuestion;
  $('#save-questions-btn').onclick = saveQuestions;
  $('#csv-input').onchange = importCsv;
}

async function refreshAdminState() {
  const data = await api('/api/admin/state');
  if (data.questions) questions = data.questions;
  applyState(data);
}

async function loadInitial() {
  await refreshAdminState();
  renderQuestions();
}

function scoreCountMap(players) {
  const counts = {};
  for (const p of players) counts[p.score] = (counts[p.score] || 0) + 1;
  return counts;
}

function formatScoreLine(p, hasScoreTies, scoreCounts) {
  let line = `${p.score} p`;
  if (hasScoreTies && scoreCounts[p.score] > 1 && p.lastResponseMs != null) {
    line += ` · ${p.lastResponseMs} ms`;
  }
  return line;
}

function renderFinalLeaderboard(data) {
  const lb = data?.leaderboard || [];
  if (!lb.length) {
    $('#final-leaderboard').classList.add('hidden');
    return;
  }
  const hasScoreTies = data.hasScoreTies;
  const scoreCounts = scoreCountMap(data.allRanked || lb);
  $('#final-leaderboard').classList.remove('hidden');
  $('#admin-leaderboard').innerHTML = lb
    .map(
      (r) =>
        `<li><span class="rank">${r.rank}.</span><span>${esc(r.name)}</span><span>${formatScoreLine(r, hasScoreTies, scoreCounts)}</span></li>`
    )
    .join('');
  const note = $('#tie-break-note');
  if (hasScoreTies) {
    note.textContent =
      'Vid lika poäng avgör snabbast svar på sista frågan (millisekunder).';
    note.classList.remove('hidden');
  } else {
    note.classList.add('hidden');
  }
}

function renderVoteChart(votes, participantCount) {
  const labels = ['A', 'B', 'C', 'D'];
  const denom = Math.max(participantCount, 1);
  const total = votes.reduce((a, b) => a + b, 0);

  $('#vote-chart').innerHTML = labels
    .map((label, i) => {
      const count = votes[i] || 0;
      const pct = (count / denom) * 100;
      return `
      <div class="vote-bar-row">
        <span class="vote-label">${label}</span>
        <div class="vote-bar-track">
          <div class="vote-bar-fill" style="width: ${pct}%"></div>
        </div>
        <span class="vote-count">${count}</span>
      </div>`;
    })
    .join('');

  $('#vote-total').textContent = `${total} av ${participantCount} deltagare har svarat`;
}

function applyState(data) {
  state = data;
  if (data.questions) {
    questions = data.questions;
    $('#question-count').textContent = questions.length;
  }
  const g = data.game || data;

  $('#participant-count').textContent = g.participantCount ?? 0;
  $('#phase-label').textContent = PHASE_LABELS[g.phase] || g.phase;

  const qNum = g.questionNumber ?? 0;
  const qTotal = g.totalQuestions ?? questions.length;
  $('#question-progress').textContent =
    qNum > 0 ? `${qNum} / ${qTotal}` : '—';

  const timerSec = data.settings?.timerSeconds ?? g.timerSeconds ?? 30;
  $('#timer-seconds').value = timerSec;
  $('#default-points').value = data.settings?.defaultPoints ?? 100;

  const hasQuestion = g.question && g.phase !== 'lobby';
  const rem = g.timeRemainingMs ?? 0;
  const showTimer = hasQuestion && (g.phase === 'question' || g.phase === 'locked');

  $('#live-timer').classList.toggle('hidden', !showTimer);
  if (showTimer) {
    const displayMs = g.phase === 'locked' ? 0 : rem;
    $('#timer-display').textContent = formatTime(displayMs);
    const totalMs = timerSec * 1000;
    const pct = totalMs > 0 ? (displayMs / totalMs) * 100 : 0;
    const bar = $('#admin-timer-bar');
    bar.style.width = `${pct}%`;
    bar.classList.toggle('urgent', pct < 25 && g.phase === 'question');
  }

  const votes = g.voteCounts;
  if (votes && hasQuestion) {
    $('#live-votes').classList.remove('hidden');
    renderVoteChart(votes, g.participantCount ?? 0);
  } else {
    $('#live-votes').classList.add('hidden');
  }

  if (g.lastQuestionTimings?.length) {
    $('#last-timings').classList.remove('hidden');
    $('#timings-body').innerHTML = g.lastQuestionTimings
      .map(
        (t) =>
          `<tr><td>${esc(t.name)}</td><td>${t.choice}</td><td>${t.responseMs ?? '—'}</td><td>${t.correct ? 'Ja' : 'Nej'}</td></tr>`
      )
      .join('');
  } else if (g.phase !== 'finished') {
    $('#last-timings').classList.add('hidden');
  }

  const allQuestionsShown =
    (g.totalQuestions ?? 0) > 0 && (g.questionNumber ?? 0) >= g.totalQuestions;
  $('#next-question-btn').disabled =
    !g.competitionStarted || g.phase === 'finished' || allQuestionsShown;
  $('#lock-question-btn').disabled = g.phase !== 'question';
  $('#start-competition-btn').disabled = g.competitionStarted || g.phase === 'finished';
  $('#finish-btn').disabled = g.phase === 'finished' || !g.competitionStarted;

  if (g.phase === 'finished') {
    if (finalResults) renderFinalLeaderboard(finalResults);
    else {
      fetch('/api/public/results')
        .then((r) => r.json())
        .then((data) => {
          finalResults = data;
          renderFinalLeaderboard(data);
        })
        .catch(() => {});
    }
  } else {
    finalResults = null;
    $('#final-leaderboard').classList.add('hidden');
  }
}

async function action(path) {
  try {
    await api(path, { method: 'POST', body: '{}' });
    await refreshAdminState();
  } catch (e) {
    await refreshAdminState().catch(() => {});
    alert(e.message);
  }
}

async function saveSettings() {
  try {
    await api('/api/admin/settings', {
      method: 'POST',
      body: JSON.stringify({
        timerSeconds: Number($('#timer-seconds').value),
        defaultPoints: Number($('#default-points').value),
      }),
    });
  } catch (e) {
    alert(e.message);
  }
}

function renderQuestions() {
  $('#question-count').textContent = questions.length;
  const el = $('#questions-editor');
  el.innerHTML = questions
    .map(
      (q, i) => `
    <div class="question-card" data-i="${i}">
      <textarea class="input q-text" placeholder="Frågetext">${esc(q.text)}</textarea>
      <div class="opts">
        ${['A', 'B', 'C', 'D'].map((l, j) => `<input class="input q-opt" data-j="${j}" placeholder="Alternativ ${l}" value="${esc(q.options[j] || '')}" />`).join('')}
      </div>
      <div class="meta">
        <label>Rätt svar
          <select class="input q-correct">
            ${[0, 1, 2, 3].map((n) => `<option value="${n}" ${q.correct === n ? 'selected' : ''}>${['A', 'B', 'C', 'D'][n]}</option>`).join('')}
          </select>
        </label>
        <label>Poäng <input type="number" class="input q-points" min="0" value="${q.points}" style="width:90px" /></label>
        <button type="button" class="btn btn-danger remove-btn" data-i="${i}">Ta bort</button>
      </div>
    </div>`
    )
    .join('');

  el.querySelectorAll('.remove-btn').forEach((btn) => {
    btn.onclick = () => {
      questions.splice(Number(btn.dataset.i), 1);
      renderQuestions();
    };
  });
}

function collectQuestions() {
  return [...$('#questions-editor').querySelectorAll('.question-card')].map((card) => ({
    text: card.querySelector('.q-text').value,
    options: [...card.querySelectorAll('.q-opt')].map((i) => i.value),
    correct: Number(card.querySelector('.q-correct').value),
    points: Number(card.querySelector('.q-points').value),
    id: questions[[...card.parentElement.children].indexOf(card)]?.id,
  }));
}

function addQuestion() {
  const dp = Number($('#default-points').value) || 100;
  questions.push({
    text: 'Ny fråga?',
    options: ['', '', '', ''],
    correct: 0,
    points: dp,
  });
  renderQuestions();
}

async function saveQuestions() {
  questions = collectQuestions();
  try {
    const data = await api('/api/admin/questions', {
      method: 'POST',
      body: JSON.stringify({ questions }),
    });
    questions = data.questions;
    renderQuestions();
    alert('Frågor sparade.');
  } catch (e) {
    alert(e.message);
  }
}

async function importCsv(e) {
  const file = e.target.files[0];
  if (!file) return;
  const fd = new FormData();
  fd.append('file', file);
  const headers = {};
  if (adminToken) headers['X-Admin-Token'] = adminToken;
  const res = await fetch('/api/admin/questions/import-csv', { method: 'POST', headers, body: fd });
  const data = await res.json();
  if (!res.ok) return alert(data.error || 'Import misslyckades');
  questions = data.questions;
  renderQuestions();
  alert(`Importerade ${data.imported} frågor.`);
  e.target.value = '';
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
}

init();
