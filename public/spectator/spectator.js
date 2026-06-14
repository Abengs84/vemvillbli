const $ = (sel) => document.querySelector(sel);

let socket;
let playUrl = '';

function scaleStage() {
  const stage = $('#stage');
  const scale = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
  stage.style.transform = `scale(${scale})`;
}

async function loadQr() {
  const { url } = await fetch('/api/play-url').then((r) => r.json());
  playUrl = url;
  if (typeof QRCode !== 'undefined') {
    QRCode.toCanvas($('#qr-canvas'), url, { width: 160, margin: 1 });
  }
}

function show(id) {
  ['main-lobby', 'main-question', 'main-results'].forEach((x) => {
    $(`#${x}`).classList.toggle('hidden', x !== id);
  });
}

function render(state) {
  $('#participant-total').textContent = `${state.participantCount} deltagare anslutna`;

  if (state.phase === 'finished') {
    if (finishData) showResults(finishData);
    else {
      fetch('/api/public/results')
        .then((r) => r.json())
        .then((data) => {
          finishData = data;
          showResults(data);
        })
        .catch(() => show('main-lobby'));
    }
    return;
  }

  finishData = null;

  if (!state.question || state.phase === 'lobby') {
    show('main-lobby');
    if (state.competitionStarted) {
      $('#lobby-message').textContent = 'Tävlingen har startat – nästa fråga kommer snart…';
    } else {
      $('#lobby-message').textContent = 'Väntar på att tävlingen startar…';
    }
    return;
  }

  show('main-question');
  const q = state.question;
  $('#q-number').textContent = `Fråga ${q.index + 1} av ${q.total}`;
  $('#q-points').textContent = `${q.points} poäng`;
  $('#q-text').textContent = q.text;

  const labels = ['A', 'B', 'C', 'D'];
  $('#options-grid').innerHTML = q.options
    .map(
      (opt, i) => `
    <div class="spectator-option">
      <span class="option-label">${labels[i]}</span>
      <span>${escapeHtml(opt)}</span>
    </div>`
    )
    .join('');

  const total = state.timerSeconds * 1000;
  const rem = state.timeRemainingMs ?? 0;
  const pct = total > 0 ? (rem / total) * 100 : 0;
  const bar = $('#timer-bar');
  bar.style.width = `${pct}%`;
  bar.classList.toggle('urgent', pct < 25 && state.phase === 'question');

  const timeUp =
    state.phase === 'locked' ||
    (state.phase === 'question' && rem === 0);
  $('#time-up-overlay').classList.toggle('hidden', !timeUp);
}

let finishData = null;

socket = io();
socket.emit('join', { role: 'spectator' });
socket.on('state', (state) => {
  render(state);
});

socket.on('results', (data) => {
  finishData = data;
});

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

function showResults(data) {
  show('main-results');
  const hasScoreTies = data.hasScoreTies;
  const scoreCounts = scoreCountMap(data.allRanked || data.leaderboard || []);

  if (data.winner) {
    let winnerLine = `Vinnare: ${data.winner.name} – ${data.winner.score} poäng`;
    if (hasScoreTies && data.winner.lastResponseMs != null) {
      winnerLine += ` (${data.winner.lastResponseMs} ms)`;
    }
    $('#winner-line').textContent = winnerLine;
  }

  const note = $('#tie-break-note-spec');
  if (hasScoreTies) {
    note.textContent =
      'Vid lika poäng avgör snabbast svar på sista frågan (millisekunder).';
    note.classList.remove('hidden');
  } else {
    note.classList.add('hidden');
  }

  const lb = data.leaderboard || [];
  $('#leaderboard').innerHTML = lb
    .map(
      (r, i) =>
        `<li class="${i === 0 ? 'lb-top' : ''}"><span class="rank">${r.rank}.</span><span class="lb-name">${escapeHtml(r.name)}</span><span class="lb-score">${formatScoreLine(r, hasScoreTies, scoreCounts)}</span></li>`
    )
    .join('');
}

function escapeHtml(s) {
  const d = document.createElement('div');
  d.textContent = s;
  return d.innerHTML;
}

window.addEventListener('resize', scaleStage);
scaleStage();
loadQr();
