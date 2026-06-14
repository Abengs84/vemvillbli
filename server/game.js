const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const DATA_DIR = path.join(__dirname, '..', 'data');
const QUESTIONS_FILE = path.join(DATA_DIR, 'questions.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const PARTICIPANTS_FILE = path.join(DATA_DIR, 'participants-session.json');

const DEFAULT_SETTINGS = {
  timerSeconds: 30,
  defaultPoints: 100,
};

/** @typedef {'lobby' | 'question' | 'locked' | 'finished'} GamePhase */

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadJson(file, fallback) {
  ensureDataDir();
  try {
    if (fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    }
  } catch (_) {
    /* ignore */
  }
  return fallback;
}

function saveJson(file, data) {
  ensureDataDir();
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

class GameState {
  constructor() {
    this.questions = loadJson(QUESTIONS_FILE, []);
    this.settings = { ...DEFAULT_SETTINGS, ...loadJson(SETTINGS_FILE, {}) };
    /** @type {GamePhase} */
    this.phase = 'lobby';
    this.currentQuestionIndex = -1;
    this.questionStartedAt = null;
    this.questionEndsAt = null;
    /** @type {Map<string, { id: string, name: string, socketId: string | null, answers: Record<number, { choice: number, answeredAt: number, responseMs: number }> }>} */
    this.participants = new Map();
    this.competitionStarted = false;
    this.loadParticipantsFromDisk();
  }

  loadParticipantsFromDisk() {
    const saved = loadJson(PARTICIPANTS_FILE, []);
    if (!Array.isArray(saved)) return;
    for (const p of saved) {
      if (!p?.id || !p?.name) continue;
      this.participants.set(p.id, {
        id: p.id,
        name: p.name,
        socketId: null,
        answers: p.answers || {},
      });
    }
  }

  saveParticipantsToDisk() {
    const data = [...this.participants.values()].map((p) => ({
      id: p.id,
      name: p.name,
      answers: p.answers,
    }));
    saveJson(PARTICIPANTS_FILE, data);
  }

  getSettings() {
    return { ...this.settings };
  }

  updateSettings(partial) {
    if (partial.timerSeconds != null) {
      this.settings.timerSeconds = Math.max(5, Math.min(120, Number(partial.timerSeconds)));
    }
    if (partial.defaultPoints != null) {
      this.settings.defaultPoints = Math.max(0, Number(partial.defaultPoints));
    }
    saveJson(SETTINGS_FILE, this.settings);
  }

  getQuestions() {
    return this.questions.map((q) => ({
      id: q.id,
      text: q.text,
      options: q.options,
      correct: q.correct,
      points: q.points,
    }));
  }

  setQuestions(questions) {
    this.questions = questions.map((q) => ({
      id: q.id || uuidv4(),
      text: String(q.text || '').trim(),
      options: (q.options || []).slice(0, 4).map(String),
      correct: Number(q.correct),
      points: Number(q.points) || this.settings.defaultPoints,
    }));
    saveJson(QUESTIONS_FILE, this.questions);
  }

  saveQuestions() {
    saveJson(QUESTIONS_FILE, this.questions);
  }

  isNameTaken(name, excludeId = null) {
    const norm = name.trim().toLowerCase();
    for (const p of this.participants.values()) {
      if (excludeId && p.id === excludeId) continue;
      if (p.name.trim().toLowerCase() === norm) return true;
    }
    return false;
  }

  registerParticipant(name, existingId = null) {
    const trimmed = name.trim();
    if (!trimmed || trimmed.length < 2 || trimmed.length > 30) {
      return { error: 'Namnet måste vara 2–30 tecken.' };
    }
    if (this.isNameTaken(trimmed, existingId)) {
      return { error: 'Namnet är redan taget. Välj ett annat.' };
    }
    if (this.phase !== 'lobby' && !existingId) {
      return { error: 'Tävlingen har redan startat. Du kan inte gå med nu.' };
    }

    if (existingId && this.participants.has(existingId)) {
      const p = this.participants.get(existingId);
      p.name = trimmed;
      return { participant: this.participantPublic(p) };
    }

    const id = existingId || uuidv4();
    const participant = {
      id,
      name: trimmed,
      socketId: null,
      answers: {},
    };
    this.participants.set(id, participant);
    this.saveParticipantsToDisk();
    return { participant: this.participantPublic(participant) };
  }

  reconnectParticipant(id, name) {
    if (!this.participants.has(id)) {
      return this.registerParticipant(name, id);
    }
    const p = this.participants.get(id);
    if (p.name.trim().toLowerCase() !== name.trim().toLowerCase()) {
      return { error: 'Sessionen matchar inte namnet.' };
    }
    return { participant: this.participantPublic(p) };
  }

  setParticipantSocket(id, socketId) {
    const p = this.participants.get(id);
    if (p) p.socketId = socketId;
  }

  removeParticipantSocket(socketId) {
    for (const p of this.participants.values()) {
      if (p.socketId === socketId) p.socketId = null;
    }
  }

  participantPublic(p) {
    return { id: p.id, name: p.name };
  }

  getParticipantCount() {
    return this.participants.size;
  }

  getParticipantList() {
    return [...this.participants.values()].map((p) => this.participantPublic(p));
  }

  startCompetition() {
    if (this.questions.length === 0) {
      return { error: 'Lägg till minst en fråga först.' };
    }
    if (this.participants.size === 0) {
      return { error: 'Inga deltagare har anslutit ännu.' };
    }
    this.competitionStarted = true;
    this.phase = 'lobby';
    this.currentQuestionIndex = -1;
    return { ok: true };
  }

  beginFirstQuestion() {
    return this.nextQuestion();
  }

  nextQuestion() {
    if (this.questions.length === 0) return { error: 'Inga frågor.' };
    const next = this.currentQuestionIndex + 1;
    if (next >= this.questions.length) {
      return { error: 'Alla frågor är redan visade.' };
    }
    this.currentQuestionIndex = next;
    this.phase = 'question';
    this.questionStartedAt = Date.now();
    this.questionEndsAt = this.questionStartedAt + this.settings.timerSeconds * 1000;
    return { ok: true };
  }

  lockQuestion() {
    if (this.phase === 'question') {
      this.phase = 'locked';
    }
  }

  getTimeRemainingMs() {
    if (this.phase !== 'question' || !this.questionEndsAt) return 0;
    return Math.max(0, this.questionEndsAt - Date.now());
  }

  isQuestionOpen() {
    return this.phase === 'question' && this.getTimeRemainingMs() > 0;
  }

  submitAnswer(participantId, choiceIndex) {
    if (this.phase !== 'question') {
      return { error: 'Frågan är inte öppen.' };
    }
    const now = Date.now();
    if (now >= this.questionEndsAt) {
      return { error: 'Tiden är ute.' };
    }
    if (!this.participants.has(participantId)) {
      return { error: 'Ogiltig deltagare.' };
    }
    const p = this.participants.get(participantId);
    const qIdx = this.currentQuestionIndex;
    if (p.answers[qIdx]) {
      return { error: 'Du har redan svarat på denna fråga.' };
    }
    if (choiceIndex < 0 || choiceIndex > 3) {
      return { error: 'Ogiltigt svar.' };
    }

    const responseMs = now - this.questionStartedAt;
    p.answers[qIdx] = {
      choice: choiceIndex,
      answeredAt: now,
      responseMs,
    };
    this.saveParticipantsToDisk();
    return { ok: true };
  }

  getVoteCounts() {
    const counts = [0, 0, 0, 0];
    const qIdx = this.currentQuestionIndex;
    if (qIdx < 0) return counts;
    for (const p of this.participants.values()) {
      const a = p.answers[qIdx];
      if (a && a.choice >= 0 && a.choice <= 3) counts[a.choice]++;
    }
    return counts;
  }

  getLastQuestionTimings() {
    const qIdx = this.questions.length - 1;
    if (qIdx < 0) return [];
    const q = this.questions[qIdx];
    return [...this.participants.values()]
      .map((p) => {
        const a = p.answers[qIdx];
        return {
          name: p.name,
          choice: a ? ['A', 'B', 'C', 'D'][a.choice] : '—',
          responseMs: a ? a.responseMs : null,
          correct: a ? a.choice === q.correct : false,
        };
      })
      .sort((a, b) => {
        if (a.responseMs == null) return 1;
        if (b.responseMs == null) return -1;
        return a.responseMs - b.responseMs;
      });
  }

  finishCompetition() {
    this.phase = 'finished';
    this.lockQuestion();
    return this.computeLeaderboard();
  }

  sanitizeResponseMs(ms) {
    return ms == null || ms === Infinity ? null : ms;
  }

  hasScoreTies(ranked) {
    const counts = {};
    for (const r of ranked) counts[r.score] = (counts[r.score] || 0) + 1;
    return Object.values(counts).some((c) => c > 1);
  }

  formatLeaderboardEntry(r) {
    return {
      id: r.id,
      name: r.name,
      score: r.score,
      rank: r.rank,
      lastResponseMs: this.sanitizeResponseMs(r.lastResponseMs),
    };
  }

  computeLeaderboard() {
    const scores = [...this.participants.values()].map((p) => {
      let total = 0;
      for (let i = 0; i < this.questions.length; i++) {
        const q = this.questions[i];
        const a = p.answers[i];
        if (a && a.choice === q.correct) total += q.points;
      }
      const lastIdx = this.questions.length - 1;
      const lastAnswer = lastIdx >= 0 ? p.answers[lastIdx] : null;
      return {
        id: p.id,
        name: p.name,
        score: total,
        lastResponseMs: lastAnswer ? lastAnswer.responseMs : Infinity,
      };
    });

    scores.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.lastResponseMs - b.lastResponseMs;
    });

    const ranked = scores.map((s, i) => ({ ...s, rank: i + 1 }));
    const hasScoreTies = this.hasScoreTies(ranked);

    let winner = ranked[0] || null;
    if (ranked.length > 1 && ranked[0].score === ranked[1].score) {
      const tied = ranked.filter((r) => r.score === ranked[0].score);
      tied.sort((a, b) => a.lastResponseMs - b.lastResponseMs);
      winner = tied[0];
    }

    const entries = ranked.map((r) => this.formatLeaderboardEntry(r));

    return {
      leaderboard: entries.slice(0, 10),
      allRanked: entries,
      hasScoreTies,
      winner: winner
        ? {
            name: winner.name,
            score: winner.score,
            lastResponseMs: this.sanitizeResponseMs(winner.lastResponseMs),
          }
        : null,
    };
  }

  resetAll() {
    this.phase = 'lobby';
    this.currentQuestionIndex = -1;
    this.questionStartedAt = null;
    this.questionEndsAt = null;
    this.competitionStarted = false;
    this.participants.clear();
    this.saveParticipantsToDisk();
  }

  getPublicState(forRole = 'spectator') {
    const qIdx = this.currentQuestionIndex;
    const question =
      qIdx >= 0 && qIdx < this.questions.length
        ? {
            index: qIdx,
            total: this.questions.length,
            text: this.questions[qIdx].text,
            options: this.questions[qIdx].options,
            points: this.questions[qIdx].points,
          }
        : null;

    const base = {
      phase: this.phase,
      participantCount: this.participants.size,
      timerSeconds: this.settings.timerSeconds,
      timeRemainingMs: this.getTimeRemainingMs(),
      question,
      competitionStarted: this.competitionStarted,
    };

    if (forRole === 'admin') {
      base.voteCounts = this.getVoteCounts();
      base.participants = this.getParticipantList();
      if (this.phase === 'finished' || qIdx === this.questions.length - 1) {
        base.lastQuestionTimings = this.getLastQuestionTimings();
      }
    }

    if (forRole === 'spectator' || forRole === 'admin') {
      base.questionNumber = qIdx >= 0 ? qIdx + 1 : 0;
      base.totalQuestions = this.questions.length;
    }

    return base;
  }

  getParticipantState(participantId) {
    const p = this.participants.get(participantId);
    if (!p) return null;

    const publicState = this.getPublicState('participant');
    const qIdx = this.currentQuestionIndex;
    const myAnswer = qIdx >= 0 ? p.answers[qIdx] : null;
    const timeUp = this.phase === 'locked' || (this.phase === 'question' && this.getTimeRemainingMs() === 0);

    let screen = 'waiting_lobby';
    if (this.phase === 'lobby' && this.currentQuestionIndex < 0 && this.competitionStarted) {
      screen = 'waiting_start';
    } else if (this.phase === 'lobby' && !this.competitionStarted) {
      screen = 'waiting_lobby';
    } else if (this.phase === 'finished') {
      screen = 'results';
    } else if (timeUp || this.phase === 'locked') {
      screen = myAnswer ? 'answered_wait' : 'timeout_wait';
    } else if (this.phase === 'question') {
      screen = myAnswer ? 'answered_wait' : 'question';
    }

    const total = this.participants.size;
    const others = Math.max(0, total - 1);

    const result = {
      ...publicState,
      name: p.name,
      screen,
      hasAnswered: !!myAnswer,
      myChoice: myAnswer ? myAnswer.choice : null,
      timeUp,
      otherParticipantsCount: others,
      isLastQuestion: qIdx >= 0 && qIdx === this.questions.length - 1,
    };

    if (this.phase === 'finished') {
      const lb = this.computeLeaderboard();
      const me = lb.allRanked.find((r) => r.id === participantId);
      result.podium = lb.leaderboard.slice(0, 3);
      result.hasScoreTies = lb.hasScoreTies;
      result.scoreCounts = lb.allRanked.reduce((acc, r) => {
        acc[r.score] = (acc[r.score] || 0) + 1;
        return acc;
      }, {});
      result.myRank = me ? me.rank : null;
      result.myScore = me ? me.score : 0;
      result.myLastResponseMs = me ? me.lastResponseMs : null;
      result.myScoreIsTied = me
        ? lb.allRanked.filter((r) => r.score === me.score).length > 1
        : false;
      result.myOutsidePodium = me && me.rank > 3 ? me : null;
      result.totalPlayers = lb.allRanked.length;
      result.winner = lb.winner;
    }

    return result;
  }
}

const game = new GameState();

module.exports = { game, GameState, QUESTIONS_FILE };
