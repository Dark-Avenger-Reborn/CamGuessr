'use strict';
require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const { randomBytes } = require('crypto');
const { HINT_COSTS, validGuess, haversineDistance, calcPoints, normalizeSettings } = require('./rules');
const { loadCatalog, createFrameLoader, candidatesFor } = require('./cameras');

function createGameServer({catalog, frameLoader} = {}) {
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server,{maxHttpBufferSize:8192});
  const key = process.env.WINDY_API_KEY;
  const cameras = catalog || loadCatalog(key);
  const frameFor = frameLoader || createFrameLoader(key);
  const rooms = new Map(), frames = new Map(), recent = new Set();
  const nameOf = name => String(name || 'PLAYER').toUpperCase().replace(/[^A-Z0-9_]/g,'').slice(0,16) || 'PLAYER';
  const token = () => randomBytes(16).toString('hex');
  app.disable('x-powered-by');
  app.use('/vendor/leaflet',express.static(path.join(__dirname,'../node_modules/leaflet/dist')));
  app.use('/vendor/maplibre',express.static(path.join(__dirname,'../node_modules/maplibre-gl/dist')));
  app.use('/vendor/maplibre-leaflet',express.static(path.join(__dirname,'../node_modules/@maplibre/maplibre-gl-leaflet/dist')));
  app.use('/vendor/fonts/share-tech-mono',express.static(path.join(__dirname,'../node_modules/@fontsource/share-tech-mono')));
  app.use('/vendor/fonts/orbitron',express.static(path.join(__dirname,'../node_modules/@fontsource/orbitron')));
  const atlas=require('world-atlas/countries-110m.json');
  const outlines=require('topojson-client').feature(atlas,atlas.objects.countries);
  app.get('/api/world-outline',(_req,res)=>res.set('Cache-Control','public, max-age=86400').json(outlines));
  require('./local-map').installLocalMap(app);
  app.use(express.static(path.join(__dirname,'../public')));
  app.get('/api/cameras/meta',(_req,res)=>res.json({total:cameras.length,countries:new Set(cameras.map(c=>c.country)).size,hasWindyKey:Boolean(key)}));
  app.get('/api/health',(_req,res)=>res.json({status:'ok',version:require('../package.json').version,eligibleCameras:cameras.length, rooms:rooms.size}));
  // No location, upstream URL, provider ID or future round answer is exposed here.
  app.get('/api/frame/:id',(req,res)=>{
    const frame=frames.get(req.params.id);
    if (!frame) return res.sendStatus(404);
    res.set({'Content-Type':frame.type,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
    res.send(frame.buffer);
  });
  const publicState = room => ({
    code:room.code,host:room.host,phase:room.phase,solo:room.solo,round:room.round,
    totalRounds:room.settings.rounds,settings:room.settings,timeLeft:room.timeLeft,
    players:[...room.players.values()].map(p=>({id:p.id,name:p.name,score:p.score,ready:p.ready,credits:p.credits,hasGuessed:p.guessed}))
  });
  function player(id,name,credits){return {id,name,credits,score:0,ready:false,guessed:false,guess:null,hints:0,roundResults:[]};}
  const emit = (room,event,data={})=>io.to(room.code).emit(event,data);
  function stop(room) {
    clearInterval(room.timer); clearTimeout(room.expiry);
    room.timer=room.expiry=null;
  }
  function destroy(room) {
    stop(room); if(room.frameId) frames.delete(room.frameId);
    rooms.delete(room.code);
    for(const id of room.players.keys()) {const s=io.sockets.sockets.get(id); if(s?.data.roomCode===room.code){s.leave(room.code); s.data.roomCode=null;}}
  }
  function renew(room){clearTimeout(room.expiry);room.expiry=setTimeout(()=>destroy(room),30*60*1000);room.expiry.unref?.();}
  function stateEvent(room,event='lobbyUpdate',extra={}) {emit(room,event,{...extra,roomState:publicState(room)});}
  function error(socket,message){socket.emit('error',{message});}
  function leave(socket) {
    const room=rooms.get(socket.data.roomCode); socket.data.roomCode=null;
    if(!room) return; const p=room.players.get(socket.id); if(!p)return;
    socket.leave(room.code); room.players.delete(socket.id);
    if(!room.players.size) return destroy(room);
    if(room.host===socket.id){room.host=room.players.keys().next().value;emit(room,'hostChanged',{newHost:room.host});}
    stateEvent(room,'playerLeft',{playerName:p.name});
    if(room.phase==='playing' && [...room.players.values()].every(p=>p.guessed)) endRound(room);
    if(room.phase==='roundResult' && !room.solo && [...room.players.values()].every(p=>p.ready)) startRound(room);
  }
  function newRoom(socket,name,input,solo) {
    if(rooms.size>=100) return error(socket,'Server busy. Please try again shortly.');
    leave(socket);
    let code; do {code=randomBytes(4).toString('hex').slice(0,6).toUpperCase();}while(rooms.has(code));
    const settings=normalizeSettings(input);
    const room={code,solo,host:socket.id,players:new Map([[socket.id,player(socket.id,nameOf(name),settings.startingCredits)]]),settings,phase:'lobby',round:-1,timeLeft:settings.roundSeconds,used:[],actual:null,frameId:null,finalLeaderboard:[]};
    rooms.set(code,room); socket.join(code);socket.data.roomCode=code;renew(room);
    socket.emit('roomCreated',{code,roomState:publicState(room)});
    if(solo) startRound(room);
  }
  async function selectFrame(room) {
    const queue=candidatesFor(cameras,room.used,recent).slice(0,12);
    for(let i=0;i<queue.length;i+=3) {
      const batch=queue.slice(i,i+3);
      const results=await Promise.all(batch.map(async cam=>({cam,frame:await frameFor(cam)})));
      const found=results.find(v=>v.frame);
      if(found)return found;
      if(!rooms.has(room.code))break;
    }
    return null;
  }
  async function startRound(room) {
    if(!['lobby','roundResult'].includes(room.phase))return;
    if(room.round+1>=room.settings.rounds)return endGame(room);
    room.phase='loading'; renew(room);
    for(const p of room.players.values())p.ready=false;
    if(room.frameId){frames.delete(room.frameId);room.frameId=null;}
    emit(room,'roundLoading',{round:room.round+1,totalRounds:room.settings.rounds,roomState:publicState(room)});
    let found; try{found=await selectFrame(room);}catch{found=null;}
    if(rooms.get(room.code)!==room || room.phase!=='loading')return;
    if(!found){
      emit(room,'cameraUnavailable',{message:'No usable camera snapshot is available right now. Your completed rounds are saved in this match.'});
      return endGame(room);
    }
    room.actual=found.cam; room.used.push(found.cam); recent.add(found.cam.id);
    while(recent.size>250)recent.delete(recent.keys().next().value);
    room.frameId=token();frames.set(room.frameId,found.frame);
    room.round++;room.phase='playing';room.timeLeft=room.settings.roundSeconds;
    for(const p of room.players.values()){p.guess=null;p.guessed=false;p.hints=0;}
    room.deadline=Date.now()+room.settings.roundSeconds*1000;
    emit(room,'roundStart',{round:room.round,totalRounds:room.settings.rounds,camera:{imgUrl:'/api/frame/'+room.frameId,source:found.frame.source,hintCosts:HINT_COSTS},timeLeft:room.timeLeft,roundDuration:room.settings.roundSeconds,roomState:publicState(room)});
    room.timer=setInterval(()=>{
      const left=Math.max(0,Math.ceil((room.deadline-Date.now())/1000));
      if(left!==room.timeLeft){room.timeLeft=left;emit(room,'timerTick',{timeLeft:left});}
      if(!left)endRound(room);
    },250);
  }
  function endRound(room) {
    if(room.phase!=='playing')return; clearInterval(room.timer);room.timer=null;room.phase='roundResult';
    const c=room.actual; const actual={lat:c.lat,lon:c.lon,location:c.location,city:c.city,state:c.state,country:c.country,provider:c.provider,sourceUrl:frames.get(room.frameId)?.sourceUrl||null};
    const results=[...room.players.values()].map(p=>{
      const dist=p.guess?haversineDistance(p.guess.lat,p.guess.lon,c.lat,c.lon):null;
      const pts=dist===null?0:calcPoints(dist);
      p.score+=pts;
      const result={round:room.round,dist:dist===null?null:Math.round(dist),pts,cumulative:p.score,guess:p.guess,actual,hints:p.hints};
      p.roundResults.push(result);
      return {...result,playerId:p.id,playerName:p.name,score:p.score};
    }).sort((a,b)=>b.score-a.score);
    for(const p of room.players.values())p.ready=false;
    renew(room);
    emit(room,'roundEnd',{round:room.round,actualCamera:actual,results,leaderboard:results,roomState:publicState(room)});
  }
  function endGame(room) {
    clearInterval(room.timer);room.phase='finished';
    if(room.frameId){frames.delete(room.frameId);room.frameId=null;}
    for(const p of room.players.values())p.ready=false;
    room.finalLeaderboard=[...room.players.values()].map(({id,name,score,roundResults})=>({id,name,score,roundResults})).sort((a,b)=>b.score-a.score);
    emit(room,'gameOver',{leaderboard:room.finalLeaderboard,roomState:publicState(room)});
    renew(room);
  }
  function rematch(room){
    if(room.phase!=='finished')return;
    room.round=-1;room.phase='lobby';room.used=[];room.finalLeaderboard=[];
    for(const p of room.players.values())Object.assign(p,player(p.id,p.name,room.settings.startingCredits));
    startRound(room);
  }
  io.on('connection',socket=>{
    const getRoom=()=>rooms.get(socket.data.roomCode);
    socket.on('createRoom',input=>newRoom(socket,input?.name,input?.settings,false));
    socket.on('startSolo',input=>newRoom(socket,input?.name,input?.settings,true));
    socket.on('joinRoom',input=>{
      const room=rooms.get(String(input?.code||'').toUpperCase().trim());
      if(!room||room.solo)return error(socket,'Room not found.');
      if(!['lobby','finished'].includes(room.phase))return error(socket,'Match already in progress.');
      if(room.players.has(socket.id))return;
      if(room.players.size>=8)return error(socket,'Room is full.');
      leave(socket);const p=player(socket.id,nameOf(input?.name),room.settings.startingCredits);
      room.players.set(socket.id,p);socket.join(room.code);socket.data.roomCode=room.code;renew(room);
      socket.emit('roomJoined',{code:room.code,roomState:publicState(room),finalLeaderboard:room.finalLeaderboard});
      stateEvent(room,'playerJoined',{playerName:p.name});
    });
    socket.on('playerReady',()=>{
      const r=getRoom();if(!r||!['lobby','finished'].includes(r.phase))return;
      r.players.get(socket.id).ready=true;stateEvent(r);
      if([...r.players.values()].every(p=>p.ready))r.phase==='finished'?rematch(r):startRound(r);
    });
    socket.on('startGame',()=>{const r=getRoom();if(!r||r.host!==socket.id)return;r.phase==='finished'?rematch(r):r.phase==='lobby'&&startRound(r);});
    socket.on('nextRound',input=>{
      const r=getRoom(),p=r?.players.get(socket.id);
      if(!p||r.phase!=='roundResult'||input?.round!==r.round||p.ready)return;
      if(r.solo){if(r.host===socket.id)startRound(r);return;}
      p.ready=true;
      stateEvent(r,'roundReady');
      if([...r.players.values()].every(v=>v.ready))startRound(r);
    });
    socket.on('forceNextRound',input=>{
      const r=getRoom();
      if(r&&!r.solo&&r.host===socket.id&&r.phase==='roundResult'&&input?.round===r.round&&r.players.get(socket.id)?.ready)startRound(r);
    });
    socket.on('draftGuess',input=>{
      const r=getRoom(),p=r?.players.get(socket.id);
      if(r?.phase==='playing'&&p&&!p.guessed&&input?.round===r.round&&Date.now()<r.deadline&&validGuess(input.lat,input.lon))p.guess={lat:input.lat,lon:input.lon};
    });
    socket.on('submitGuess',input=>{
      const r=getRoom(),p=r?.players.get(socket.id);
      if(!r||r.phase!=='playing'||!p||p.guessed||Date.now()>r.deadline||input?.round!==r.round)return;
      const {lat,lon}=input||{};
      if(!(lat===null&&lon===null)&&!validGuess(lat,lon))return error(socket,'Invalid map coordinates.');
      p.guessed=true;p.guess=validGuess(lat,lon)?{lat,lon}:null;
      stateEvent(r,'playerGuessed',{playerName:p.name,guessesIn:[...r.players.values()].filter(p=>p.guessed).length,totalPlayers:r.players.size});
      if([...r.players.values()].every(p=>p.guessed))endRound(r);
    });
    socket.on('buyClue',input=>{
      const r=getRoom(),p=r?.players.get(socket.id);
      if(!r||r.phase!=='playing'||!p||p.guessed||Date.now()>r.deadline)return;
      const i=p.hints,cost=HINT_COSTS[i];
      if(input?.clueIndex!==i || input?.round!==r.round || cost===undefined || p.credits<cost)return;
      p.hints++;p.credits-=cost;
      socket.emit('clueGranted',{round:r.round,clueIndex:i,text:r.actual.clues[i],credits:p.credits});
    });
    socket.on('chatMessage',input=>{
      const r=getRoom(),p=r?.players.get(socket.id); if(!p||typeof input?.text!=='string')return;
      const now=Date.now();if(now-(p.lastChat||0)<600)return;p.lastChat=now;
      const text=input.text.trim().slice(0,120);if(text)emit(r,'chatMessage',{name:p.name,text,ts:now});
    });
    socket.on('leaveRoom',()=>leave(socket));socket.on('disconnect',()=>leave(socket));
  });
  return {app,server,io,rooms,close(){for(const room of rooms.values())destroy(room);io.close();}};
}
if(require.main===module){
  const port=process.env.PORT||3000;
  const game=createGameServer();
  game.server.listen(port,()=>console.log('CamGuessr '+require('../package.json').version+' listening on '+port));
}
module.exports={createGameServer};
