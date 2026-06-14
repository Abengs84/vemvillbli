const $ = (sel) => document.querySelector(sel);

let participantId = null;
let participantName = '';
let socket = null;

const SCREENS = {
  loading: 'screen-loading',
  name: 'screen-name',
  waiting_lobby: 'screen-wait-lobby',
  waiting_start: 'screen-wait-start',
  question: 'screen-question',
  timeout_wait: 'screen-timeout',
  answered_wait: 'screen-answered',
  results: 'screen-results',
};

function showScreen(key) {
  const map = {
    timeout_wait: 'timeout_wait',
    answered_wait: 'answered_wait',
    waiting_lobby: 'waiting_lobby',
    waiting_start: 'waiting_start',
  };
  const k = map[key] || key;
  Object.entries(SCREENS).forEach(([sk, id]) => {
    $(`#${id}`).classList.toggle('hidden', sk !== k);
  });
}

function saveSession(id, name) {
  participantId = id;
  participantName = name;
  try {
    sessionStorage.setItem('vvb_pid', id);
    sessionStorage.setItem('vvb_name', name);
  } catch (_) {
    /* ignore */
  }
}

function clearSession() {
  participantId = null;
  participantName = '';
  try {
    sessionStorage.removeItem('vvb_pid');
    sessionStorage.removeItem('vvb_name');
  } catch (_) {
    /* ignore */
  }
}

function applyParticipant(data) {
  saveSession(data.participant.id, data.participant.name);
  connectSocket();
  applyState(data.state);
}

async function join() {
  const name = $('#name-input').value.trim();
  $('#join-error').textContent = '';
  try {
    const res = await fetch('/api/participant/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ name }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Kunde inte gå med');
    applyParticipant(data);
  } catch (e) {
    $('#join-error').textContent = e.message;
  }
}

async function tryReconnect() {
  try {
    let res = await fetch('/api/participant/me', { credentials: 'include' });
    if (res.ok) {
      applyParticipant(await res.json());
      return true;
    }

    const storedId = sessionStorage.getItem('vvb_pid');
    const storedName = sessionStorage.getItem('vvb_name');
    if (storedId && storedName) {
      res = await fetch('/api/participant/resume', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ id: storedId, name: storedName }),
      });
      if (res.ok) {
        applyParticipant(await res.json());
        return true;
      }
    }
  } catch (_) {
    /* ignore */
  }
  return false;
}

function joinSocketRoom() {
  if (socket?.connected && participantId) {
    socket.emit('join', { role: 'participant', participantId });
  }
}

async function syncState() {
  if (!participantId) return;
  try {
    const res = await fetch('/api/participant/me', { credentials: 'include' });
    if (!res.ok) return;
    const data = await res.json();
    if (data.state) applyState(data.state);
  } catch (_) {
    /* ignore */
  }
}

function connectSocket() {
  if (socket) {
    socket.off('connect');
    socket.off('state');
    socket.off('answer-error');
    socket.off('session-invalid');
    socket.disconnect();
  }
  socket = io({ reconnection: true });
  socket.on('connect', joinSocketRoom);
  socket.on('session-invalid', async () => {
    const ok = await tryReconnect();
    if (!ok) {
      clearSession();
      showScreen('name');
    }
  });
  socket.on('state', applyState);
  socket.on('answer-error', (e) => {
    console.warn(e.error);
  });
  joinSocketRoom();
}

function onWake() {
  if (!participantId) return;
  syncState();
  joinSocketRoom();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') onWake();
});

window.addEventListener('pageshow', (e) => {
  if (e.persisted) onWake();
});

function othersCountText(n) {
  if (n === 0) return 'Du är den första som anslutit';
  if (n === 1) return '1 annan deltagare har anslutit';
  return `${n} andra deltagare har anslutit`;
}

function updateOthersCount(state) {
  const n = state.otherParticipantsCount ?? Math.max(0, (state.participantCount ?? 1) - 1);
  const text = othersCountText(n);
  const lobby = $('#others-count-lobby');
  const start = $('#others-count-start');
  if (lobby) lobby.textContent = text;
  if (start) start.textContent = text;
}

function waitMessage(state, answered) {
  if (state.isLastQuestion) {
    return answered
      ? 'Tack för ditt svar. Vänta på resultat…'
      : 'Vänta på resultat…';
  }
  return 'Vänta på nästa fråga…';
}

function applyState(state) {
  if (!state) return;

  const name = participantName || state.name || '';
  ['display-name', 'display-name-2', 'play-name'].forEach((id) => {
    const el = $(`#${id}`);
    if (el) el.textContent = name;
  });

  const screen = state.screen || 'waiting_lobby';
  showScreen(screen);

  if (screen === 'timeout_wait') {
    $('#timeout-wait-msg').textContent = waitMessage(state, false);
  }
  if (screen === 'answered_wait') {
    $('#answered-wait-msg').textContent = waitMessage(state, true);
  }

  if (screen === 'waiting_lobby' || screen === 'waiting_start') {
    updateOthersCount(state);
  }

  if (screen === 'question' && state.question) {
    const q = state.question;
    $('#play-q-meta').textContent = `Fråga ${q.index + 1}/${q.total}`;
    $('#play-question').textContent = q.text;
    const labels = ['A', 'B', 'C', 'D'];
    const canAnswer = !state.hasAnswered && !state.timeUp && state.phase === 'question';
    $('#play-options').innerHTML = q.options
      .map(
        (opt, i) => `
      <button type="button" class="option-btn" data-choice="${i}" ${canAnswer ? '' : 'disabled'}>
        <span class="option-label">${labels[i]}</span>
        <span>${escape(opt)}</span>
      </button>`
      )
      .join('');

    $('#play-options').querySelectorAll('.option-btn').forEach((btn) => {
      btn.onclick = () => submitAnswer(Number(btn.dataset.choice));
      if (state.myChoice === Number(btn.dataset.choice)) btn.classList.add('selected');
    });

    const total = (state.timerSeconds || 30) * 1000;
    const rem = state.timeRemainingMs ?? 0;
    const pct = total > 0 ? (rem / total) * 100 : 0;
    const bar = $('#play-timer');
    bar.style.width = `${pct}%`;
    bar.classList.toggle('urgent', pct < 25);
  }

  if (screen === 'results' && state.podium) {
    $('#my-rank').textContent = `Din placering: ${state.myRank} av ${state.totalPlayers}`;

    const scoreCounts = state.scoreCounts || scoreCountMap(state.podium || []);
    renderPodium(state.podium, state.hasScoreTies, scoreCounts, name);
    renderOutsidePodium(state.myOutsidePodium, state.hasScoreTies, scoreCounts);
  }
}

function submitAnswer(choice) {
  if (!socket || !participantId) return;
  socket.emit('answer', { choice });
}

function escape(s) {
  const d = document.createElement('div');
  d.textContent = s;
  return d.innerHTML;
}

$('#join-btn').onclick = join;
$('#name-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') join();
});

(async () => {
  showScreen('loading');
  const ok = await tryReconnect();
  if (!ok) {
    const storedName = sessionStorage.getItem('vvb_name');
    if (storedName) $('#name-input').value = storedName;
    showScreen('name');
  }
})();
