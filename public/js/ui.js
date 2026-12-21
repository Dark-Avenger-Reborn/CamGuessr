// ─────────────────────────────────────────────
// UI.JS — Screen management & visual helpers
// ─────────────────────────────────────────────

const UI = (() => {
  let toastTimer = null;

  function showScreen(id) {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    const el = document.getElementById(id);
    if (el) { el.classList.add('active'); el.scrollTop=0; }
  }

  function runBoot() {
    document.getElementById('main-menu').style.display='flex';
    document.getElementById('ver-tag').style.display='block';
    fetch('/api/cameras/meta').then(r=>r.json()).then(data=>{
      document.getElementById('boot-log').textContent=`${data.total.toLocaleString()} eligible cameras across ${data.countries} countries / territories`;
    }).catch(()=>{document.getElementById('boot-log').textContent='Camera catalog status unavailable.';});
  }

  function showMPCreate() {
    document.getElementById('mp-mode-select').style.display = 'none';
    document.getElementById('mp-create-form').style.display = 'flex';
    document.getElementById('mp-join-form').style.display = 'none';
    document.getElementById('mp-create-form').style.flexDirection = 'column';
    document.getElementById('mp-create-form').style.gap = '12px';
    document.getElementById('mp-error').style.display = 'none';
  }

  function showMPJoin() {
    document.getElementById('mp-mode-select').style.display = 'none';
    document.getElementById('mp-create-form').style.display = 'none';
    document.getElementById('mp-join-form').style.display = 'flex';
    document.getElementById('mp-join-form').style.flexDirection = 'column';
    document.getElementById('mp-join-form').style.gap = '8px';
    document.getElementById('mp-error').style.display = 'none';
  }

  function showMPSelect() {
    document.getElementById('mp-mode-select').style.display = 'block';
    document.getElementById('mp-create-form').style.display = 'none';
    document.getElementById('mp-join-form').style.display = 'none';
    document.getElementById('mp-error').style.display = 'none';
  }

  function showMPError(msg) {
    const el = document.getElementById('mp-error');
    el.textContent = `[ERR] ${msg}`;
    el.style.display = 'block';
  }

  function toast(msg, type = 'ok', duration = 2800) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.className = `toast show${type === 'warn' ? ' warn' : type === 'err' ? ' err' : ''}`;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.classList.remove('show'); }, duration);
  }

  function renderLobbyPlayers(players, myId, hostId) {
    const container = document.getElementById('lobby-players');
    container.innerHTML = '';
    players.forEach(p => {
      const row = document.createElement('div');
      row.className = 'player-row';
      row.innerHTML = `
        <div class="player-dot ${p.ready ? '' : 'offline'}"></div>
        <div class="player-name">
          ${p.name}${p.id === myId ? ' <span style="color:var(--text-dim);font-size:10px;">(YOU)</span>' : ''}
          ${p.id === hostId ? '<span class="player-host-badge">HOST</span>' : ''}
        </div>
        <div class="player-status ${p.ready ? 'ready' : ''}">${p.ready ? 'READY' : 'STANDBY'}</div>
      `;
      container.appendChild(row);
    });
  }

  function renderMPOverlay(players, myId, guessedSet) {
    const overlay = document.getElementById('mp-players-overlay');
    const list = document.getElementById('mpo-list');
    if (!players || players.length <= 1) { overlay.style.display = 'none'; return; }
    overlay.style.display = 'block';
    list.innerHTML = '';
    players.forEach(p => {
      const guessed = p.hasGuessed || false;
      const div = document.createElement('div');
      div.className = 'mpo-player';
      div.innerHTML = `
        <div class="mpo-dot ${guessed ? 'guessed' : 'waiting'}"></div>
        <div class="mpo-name">${p.name}${p.id === myId ? '*' : ''}</div>
        <div class="mpo-state ${guessed ? 'done' : 'work'}">${guessed ? 'SUBMITTED' : 'WORKING'}</div>
      `;
      list.appendChild(div);
    });
  }

  function renderClue(clueText, index) {
    const container = document.getElementById('clues-container');
    const div = document.createElement('div');
    div.className = 'clue-item';
    const badge=document.createElement("span");badge.className="clue-num";badge.textContent="HINT "+(index+1);div.append(badge,document.createTextNode(clueText));
    container.appendChild(div);
    setTimeout(() => div.classList.add('revealed'), 50);
  }

  function addChatMessage(containerid, name, text) {
    const box = document.getElementById(containerid);
    if (!box) return;
    const div = document.createElement('div');
    div.className = 'chat-msg';
    const sender=document.createElement("span");sender.className="chat-name";sender.textContent=name+" > ";const message=document.createElement("span");message.className="chat-text";message.textContent=text;div.append(sender,message);
    box.appendChild(div);
    while(box.childElementCount>100) box.firstElementChild.remove();
    box.scrollTop = box.scrollHeight;
  }

  function renderSource(camera) {
    const link=document.getElementById('result-source');
    link.hidden=true;link.removeAttribute('href');
    if(!camera?.sourceUrl)return;
    try{const url=new URL(camera.sourceUrl);if(url.protocol!=='https:')return;link.href=url.href;link.hidden=false;
      const name={windy:'Windy.com',nyctmc:'NYC DOT',on511:'Ontario 511',ab511:'Alberta 511'}[camera.provider]||'camera provider';
      link.textContent=name;link.title='Camera source: '+name;link.setAttribute('aria-label','Camera source: '+name);
    }catch{}
  }
  function showHowTo() {
    showScreen('howto-screen');
  }

  return {
    showScreen, runBoot, showMPCreate, showMPJoin, showMPSelect, showMPError,
    toast,
    renderLobbyPlayers, renderMPOverlay, renderClue, addChatMessage, renderSource, showHowTo
  };
})();
