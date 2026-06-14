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

function renderPodium(podium, hasScoreTies, scoreCounts, myName) {
  const el = document.getElementById('podium');
  if (!el) return;
  const byRank = {};
  (podium || []).forEach((p) => {
    byRank[p.rank] = p;
  });

  const slots = [
    { rank: 2, trophy: '🥈', cls: 'silver', stand: 'stand-2' },
    { rank: 1, trophy: '🥇', cls: 'gold', stand: 'stand-1' },
    { rank: 3, trophy: '🥉', cls: 'bronze', stand: 'stand-3' },
  ];

  el.innerHTML = slots
    .map(({ rank, trophy, cls, stand }) => {
      const p = byRank[rank];
      if (!p) {
        return `<div class="podium-slot podium-empty"><div class="podium-stand ${stand}"></div></div>`;
      }
      const me = p.name === myName ? ' podium-me' : '';
      const ms =
        hasScoreTies && scoreCounts[p.score] > 1 && p.lastResponseMs != null
          ? `<div class="podium-ms">${p.lastResponseMs} ms</div>`
          : '';
      return `
      <div class="podium-slot${me}">
        <div class="podium-trophy ${cls}">${trophy}</div>
        <div class="podium-name">${escapeHtml(p.name)}</div>
        <div class="podium-score">${p.score} p</div>
        ${ms}
        <div class="podium-stand ${stand}"></div>
      </div>`;
    })
    .join('');
}

function renderOutsidePodium(entry, hasScoreTies, scoreCounts) {
  const wrap = document.getElementById('my-outside-podium');
  if (!wrap) return;
  if (!entry) {
    wrap.classList.add('hidden');
    wrap.innerHTML = '';
    return;
  }
  wrap.classList.remove('hidden');
  const ms =
    hasScoreTies && scoreCounts[entry.score] > 1 && entry.lastResponseMs != null
      ? ` · ${entry.lastResponseMs} ms`
      : '';
  wrap.innerHTML = `
    <div class="outside-podium-card">
      <span class="outside-rank">${entry.rank}.</span>
      <span class="outside-name">${escapeHtml(entry.name)}</span>
      <span class="outside-score">${entry.score} p${ms}</span>
    </div>`;
}

function escapeHtml(s) {
  const d = document.createElement('div');
  d.textContent = s;
  return d.innerHTML;
}
