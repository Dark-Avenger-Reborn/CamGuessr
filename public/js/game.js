// Shared solo/multiplayer round UI. The server owns cameras, hints, score and time.
const Game = (() => {
  const state = {mode:'sp',round:0,totalRounds:5,score:0,credits:500,roundDuration:60,timeLeft:60,
    guessLat:null,guessLon:null,submitted:true,cluesRevealed:0,hintCosts:[],mapExpanded:false,loading:true,roundResults:[]};
  let mapInitialized=false, imageGeneration=0, pendingHint=false;
  const $=id=>document.getElementById(id);
  function updateSubmit(disabled,text='Lock in guess'){
    for(const id of ['submit-btn','map-submit-overlay-btn']){ $(id).disabled=disabled;$(id).textContent=text; }
  }
  function setMapExpanded(expanded){
    state.mapExpanded=expanded;
    $('map-area').classList.toggle('expanded',expanded);
    $('map-expand-backdrop').classList.toggle('show',expanded);
    $('map-expand-btn').textContent=expanded?'Close map':'Expand map';
    $('map-expand-btn').setAttribute('aria-expanded',String(expanded));
    if(mapInitialized)WorldMap.refreshGameMapSize();
  }
  function initMap(){
    if(mapInitialized)return;
    WorldMap.initGameMap('world-map',({lat,lon})=>{
      if(state.submitted||state.loading)return false;
      state.guessLat=lat;state.guessLon=lon;
      $('selected-coords').textContent=`${lat.toFixed(2)}°, ${lon.toFixed(2)}°`;
      $('map-instructions').textContent='Pin placed • click again to move it';
      updateSubmit(false);
      MP.socket?.emit('draftGuess',{lat,lon,round:state.round});
      return true;
    });
    mapInitialized=true;
    document.addEventListener('keydown',e=>{
      if(e.key==='Escape'&&state.mapExpanded)setMapExpanded(false);
    });
  }
  function updateTimerUI(timeLeft,total){
    state.timeLeft=timeLeft;
    $('timer-display').textContent=timeLeft;
    $('timer-bar').style.width=Math.max(0,timeLeft/total*100)+'%';
    $('timer-display').classList.toggle('urgent',timeLeft<=15);
    $('timer-bar').classList.toggle('urgent',timeLeft<=15);
  }
  function updateHintButton(){
    const nextCost=state.hintCosts[state.cluesRevealed], btn=$('buy-clue-btn');
    btn.disabled=state.loading||state.submitted||pendingHint||nextCost===undefined||state.credits<nextCost;
    const titles=['Latitude & hemisphere','Country / territory','Local region'];
    btn.textContent=nextCost===undefined?'All hints unlocked':state.credits<nextCost?
      `Need ${nextCost} credits for next hint`:`${titles[state.cluesRevealed]||'Next hint'} · ${nextCost} credits`;
    $('hint-progress').textContent=`${state.cluesRevealed}/${state.hintCosts.length} unlocked`;
  }
  function startSinglePlayer(){
    state.mode='sp';
    const settings={rounds:Number($('sp-rounds').value),roundSeconds:Number($('sp-seconds').value),startingCredits:Number($('sp-credits').value)};
    MP.startSolo($('sp-name-input').value,settings);
  }
  function roundLoading(data){
    imageGeneration++;state.loading=true;state.submitted=true;state.round=data.round;state.totalRounds=data.totalRounds;
    state.mode=data.roomState.solo?'sp':'mp';
    UI.showScreen('game-screen');
    $('game-chat-section').style.display=state.mode==='mp'?'flex':'none';
    $('mp-players-overlay').style.display='none';
    setMapExpanded(false);updateSubmit(true,'Finding camera…');
    $('buy-clue-btn').disabled=true;
    $('clues-container').replaceChildren();
    $('selected-coords').textContent='Waiting for an available camera';
    $('round-display').textContent=`${state.round+1}/${state.totalRounds}`;
    $('camera-img').style.display='none';$('cam-loading').style.display='block';$('cam-overlay').style.display='none';
    $('load-text').textContent='Finding a playable camera…';
    $('load-ticker').textContent='Checking public snapshots; unavailable cameras are skipped.';
    $('timer-display').textContent='—';$('timer-bar').style.width='100%';
    try{initMap();WorldMap.clearGameGuess();}catch(e){UI.toast('Map library unavailable. Refresh to retry.','err',6000);}
  }
  function mpLoadRound(camera,round,total,timeLeft,duration,solo=false){
    const generation=++imageGeneration;
    state.mode=solo?'sp':'mp';state.round=round;state.totalRounds=total;state.roundDuration=duration;
    state.guessLat=state.guessLon=null;state.cluesRevealed=0;state.hintCosts=camera.hintCosts||[];
    state.submitted=false;state.loading=true;pendingHint=false;
    UI.showScreen('game-screen');setMapExpanded(false);
    $('game-chat-section').style.display=solo?'none':'flex';
    $('round-display').textContent=`${round+1}/${total}`; $('credits-display').textContent=state.credits;
    $('score-display').textContent=state.score; $('clues-container').replaceChildren();
    $('selected-coords').textContent='Place your pin on the map';
    $('map-instructions').textContent='Zoom, pan and click to place a pin';
    updateSubmit(true);updateHintButton();
    $('round-dots').replaceChildren();
    for(let i=0;i<total;i++){const dot=document.createElement('div');dot.className='round-dot'+(i<round?' done':i===round?' current':'');$('round-dots').append(dot);}
    try {initMap();WorldMap.clearGameGuess();WorldMap.resetGameMapView();} catch { UI.toast('Map could not load. Refresh the page to retry.','err',6000); }
    updateTimerUI(timeLeft,duration);
    const img=$('camera-img');
    $('cam-loading').style.display='block';img.style.display='none';$('cam-overlay').style.display='none';
    $('load-text').textContent='Opening camera snapshot…';$('load-ticker').textContent='Same fixed frame for every player.';
    $('cam-id-label').textContent=`CAMERA ${round+1}`;
    $('frame-status').textContent=camera.source||'Provider snapshot';
    const loaded=()=>{
      if(imageGeneration!==generation||state.submitted)return;
      if(!img.naturalWidth)return failed();
      state.loading=false;
      $('cam-loading').style.display='none';img.style.display='block';$('cam-overlay').style.display='block';
      updateHintButton();
    };
    let attempts=0;
    function failed(){
      if(imageGeneration!==generation||state.submitted)return;
      if(attempts++<1){img.src=camera.imgUrl+'?retry=1';return;}
      $('load-text').textContent='Could not display the snapshot';
      $('load-ticker').textContent='You can still use the map and metadata hints.';
      state.loading=false;updateHintButton();
    }
    img.onload=loaded;img.onerror=failed;img.src=camera.imgUrl;
  }
  function mpTimerTick(timeLeft){
    if(state.submitted)return;
    updateTimerUI(timeLeft,state.roundDuration);
    if(timeLeft===0){state.submitted=true;updateSubmit(true,'Time expired');updateHintButton();setMapExpanded(false);}
  }
  function buyClue(){
    if(state.submitted||state.loading||pendingHint||state.credits<state.hintCosts[state.cluesRevealed])return;
    if(state.hintCosts[state.cluesRevealed]===undefined)return;
    pendingHint=true;updateHintButton();
    MP.socket?.emit('buyClue',{round:state.round,clueIndex:state.cluesRevealed});
    setTimeout(()=>{if(pendingHint){pendingHint=false;updateHintButton();}},1500);
  }
  function clueGranted(data){
    if(data.round!==state.round||data.clueIndex!==state.cluesRevealed)return;
    pendingHint=false;state.credits=data.credits;state.cluesRevealed++;
    $('credits-display').textContent=state.credits;UI.renderClue(data.text,data.clueIndex);updateHintButton();
  }
  function submitGuess(){
    if(state.submitted||state.loading||state.guessLat===null)return;
    state.submitted=true;setMapExpanded(false);updateSubmit(true,'Guess locked');updateHintButton();
    MP.socket?.emit('submitGuess',{lat:state.guessLat,lon:state.guessLon,round:state.round});
    if(state.mode==='mp')UI.toast('Guess locked. Waiting for the other players.');
  }
  function stopRound(){
    imageGeneration++;state.submitted=true;state.loading=false;setMapExpanded(false);
    updateHintButton();updateSubmit(true,'Round complete');
  }
  function result(data,myId){
    stopRound();
    const me=data.results.find(r=>r.playerId===myId);
    if(!me)return;
    state.score=me.score;
    const cam=data.actualCamera;
    UI.showScreen('result-screen');
    $('result-leaderboard').style.display='none';
    const header=$('result-header');
    header.textContent=me.dist===null?'No guess':me.pts>=4000?'Excellent guess':me.pts>=2000?'Solid round':me.pts>=500?'In the ballpark':'Way off';
    header.className='result-header '+(me.pts>=4000?'great':me.pts>=500?'ok':'fail');
    WorldMap.drawResultMap('result-map',{guess:me.guess,actual:cam});
    $('res-distance').textContent=me.dist===null?'No guess':me.dist.toLocaleString()+' km';
    $('res-points').textContent='+'+me.pts.toLocaleString();$('res-total').textContent=me.score.toLocaleString();
    $('res-location').textContent=cam.location+' · '+cam.country;
    UI.renderSource(cam);
    $('result-detail').textContent=`${me.hints} hint${me.hints===1?'':'s'} used · ${state.credits} credits remaining`;
    $('result-countdown').style.display='none';$('next-round-btn').style.display='block';$('next-round-btn').disabled=false;
    $('next-round-btn').textContent=data.round+1>=state.totalRounds?'View game summary':'Next round';
  }
  function nextRound(){
    $('next-round-btn').disabled=true;MP.socket?.emit('nextRound');
  }
  function showFinalSP(leaderboard,roomState){
    stopRound();UI.showScreen('final-screen');
    $('final-sp').style.display='grid';$('final-mp').style.display='none';$('final-actions-sp').style.display='flex';
    const me=leaderboard[0]||{score:0,roundResults:[]};
    const rounds=me.roundResults;const max=rounds.length*5000;
    $('final-score').textContent=me.score.toLocaleString();
    $('final-sp-max').textContent=`/ ${max.toLocaleString()} points · ${rounds.length}/${roomState.totalRounds} rounds played`;
    const pct=max?me.score/max:0;
    $('final-rank').textContent=max===0?'No playable cameras':pct>=.88?'World class':pct>=.72?'Elite player':pct>=.52?'Sharp eye':pct>=.28?'Rising player':'Explorer';
    const breakdown=$('final-sp-breakdown');breakdown.replaceChildren();breakdown.style.display='block';
    for(const [i,r] of rounds.entries()){
      const row=document.createElement('div');row.className='rbd-row';
      for(const [cls,txt] of [['rbd-num','#'+(i+1)],['rbd-loc',r.actual.location+' · '+(r.dist===null?'No guess':r.dist.toLocaleString()+' km away')],['rbd-pts','+'+r.pts.toLocaleString()]]){
        const el=document.createElement('div');el.className=cls;el.textContent=txt;row.append(el);
      }breakdown.append(row);
    }
    $('final-sp-summary').style.display=rounds.length?'flex':'none';
    if(rounds.length)WorldMap.drawFinalSummaryMap('final-sp-summary-map',rounds.map(r=>({round:r.round+1,actual:r.actual,guesses:[{playerId:'you',playerName:'YOU',guess:r.guess,dist:r.dist}]})));
  }
  function leave(){
    stopRound();MP.leaveRoom();UI.showScreen('boot-screen');
  }
  return {state,startSinglePlayer,roundLoading,mpLoadRound,mpTimerTick,buyClue,clueGranted,submitGuess,stopRound,result,nextRound,showFinalSP,leave,toggleMapExpanded:()=>setMapExpanded(!state.mapExpanded)};
})();
