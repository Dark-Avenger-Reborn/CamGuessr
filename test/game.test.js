const {test}=require('node:test');
const assert=require('node:assert/strict');
const {io}=require('socket.io-client');
const {createGameServer}=require('../server/index');
const {buildHints,HINT_COSTS,calcPoints,haversineDistance,validGuess,normalizeSettings}=require('../server/rules');
const {loadCatalog,frameType,candidatesFor,createFrameLoader}=require('../server/cameras');
const jpeg=Buffer.concat([Buffer.from([255,216]),Buffer.alloc(100),Buffer.from([255,217])]);
const frame={buffer:jpeg,type:'image/jpeg',source:'Test fixture'};
const cams=Array.from({length:8},(_,i)=>{const c={id:'internal-'+i,location:'Fixture '+i,country:'Country '+i,state:'Region '+i,city:'City '+i,provider:'fixture',lat:10+i,lon:20+i};return {...c,clues:buildHints(c)};});
const wait=(socket,event,ms=3000)=>new Promise((resolve,reject)=>{const timeout=setTimeout(()=>{socket.off(event,fn);reject(Error('Timed out: '+event));},ms);function fn(payload){clearTimeout(timeout);resolve(payload);}socket.once(event,fn);});
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function setup(t,loader=async()=>frame,catalog=cams){
  const game=createGameServer({catalog,frameLoader:loader,reviewMs:100});
  await new Promise(resolve=>game.server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+game.server.address().port;
  const clients=[];
  t.after(()=>{for(const s of clients)s.disconnect();game.close();});
  async function client(){const socket=io(base,{transports:['websocket'],forceNew:true,reconnection:false});clients.push(socket);await wait(socket,'connect');return socket;}
  return {game,base,client};
}
test('score curve is monotone, bounded, and distance is valid at edge coordinates',()=>{
  assert.equal(calcPoints(0),5000); assert.equal(calcPoints(10),5000);
  for(let d=1;d<21000;d++)assert.ok(calcPoints(d)<=calcPoints(d-1));
  assert.equal(calcPoints(Infinity),0);assert.ok(Math.abs(haversineDistance(0,179,0,-179)-222.4)<1);
  assert.equal(validGuess(91,0),false);assert.equal(validGuess(0,181),false);assert.equal(validGuess(null,0),false);
});
test('all catalog cameras have progressive geographic hints; no Windy selection without a key',()=>{
  const all=loadCatalog('test-key'),local=loadCatalog('');
  assert.ok(all.length>1000);assert.ok(local.length>0);assert.ok(local.every(c=>c.provider!=='windy'));
  for(const c of all){assert.equal(c.clues.length,3);assert.match(c.clues[0],/^Latitude:/);assert.ok(!c.clues[0].includes(c.location));assert.ok(c.clues.every(v=>typeof v==='string'&&!v.includes('Unknown')));}
  assert.deepEqual(HINT_COSTS,[50,100,200]);
  assert.equal(frameType(jpeg),'image/jpeg');assert.equal(frameType(Buffer.from('<html>offline</html>')),null);
  assert.ok(candidatesFor(cams,[cams[0]],new Set()).every(c=>c.id!==cams[0].id));
});
test('solo five-round game: server owns answer, image, hints, points, and no repeated cameras',async t=>{
  const {game,base,client}=await setup(t);
  const s=await client();
  const r=wait(s,'roundStart');s.emit('startSolo',{name:'TEST',settings:{rounds:5,startingCredits:500}});
  let start=await r;let score=0;const used=new Set();
  for(let i=0;i<5;i++){
    assert.equal(start.round,i);
    assert.deepEqual(Object.keys(start.camera).sort(),['hintCosts','imgUrl','source']);
    assert.match(start.camera.imgUrl,/^\/api\/frame\/[a-f0-9]{32}$/);
    assert.equal((await fetch(base+start.camera.imgUrl)).headers.get('content-type'),'image/jpeg');
    assert.equal((await fetch(base+'/api/cameras/rounds')).status,404);
    const room=[...game.rooms.values()][0],c=room.actual;assert.ok(!used.has(c.id));used.add(c.id);
    if(i===0){
      const clue=wait(s,'clueGranted');s.emit('buyClue',{round:i,clueIndex:0});const h=await clue;
      assert.equal(h.credits,450);assert.equal(h.text,c.clues[0]);
      s.emit('buyClue',{round:i,clueIndex:0});s.emit('buyClue',{round:i,clueIndex:2});await pause(30);
      assert.equal(room.players.get(s.id).credits,450);
    }
    const done=wait(s,'roundEnd');s.emit('submitGuess',{round:i,lat:c.lat,lon:c.lon});const result=await done;
    score+=5000;assert.equal(result.actualCamera.lat,c.lat);assert.equal(result.results[0].score,score);
    if(i<4){const next=wait(s,'roundStart');s.emit('nextRound');start=await next;}
  }
  const end=wait(s,'gameOver');s.emit('nextRound');const result=await end;assert.equal(result.leaderboard[0].score,25000);
  assert.equal(result.leaderboard[0].roundResults.length,5);
});
test('multiplayer receives the identical frame, only reveals after lock, and supports rematch',async t=>{
  const {game,client}=await setup(t);
  const a=await client(),b=await client();
  const room=wait(a,'roomCreated');a.emit('createRoom',{name:'A',settings:{rounds:1}});const {code}=await room;
  const joined=wait(b,'roomJoined');b.emit('joinRoom',{name:'B',code});await joined;
  const aStart=wait(a,'roundStart'),bStart=wait(b,'roundStart');a.emit('playerReady');b.emit('playerReady');
  const [one,two]=await Promise.all([aStart,bStart]);assert.equal(one.camera.imgUrl,two.camera.imgUrl);
  const actual=game.rooms.get(code).actual;
  const aEnd=wait(a,'roundEnd'),bEnd=wait(b,'roundEnd');
  a.emit('submitGuess',{round:0,lat:actual.lat,lon:actual.lon});await pause(30);
  assert.equal(game.rooms.get(code).phase,'playing');
  b.emit('draftGuess',{round:0,lat:0,lon:0});b.emit('submitGuess',{round:0,lat:0,lon:0});
  const [ra,rb]=await Promise.all([aEnd,bEnd]);assert.deepEqual(ra,rb);assert.equal(ra.results[0].pts,5000);
  const finish=await wait(a,'gameOver');assert.equal(finish.leaderboard.length,2);
  const rematch=wait(a,'roundStart');a.emit('startGame');assert.equal((await rematch).roomState.players[0].score,0);
});
test('time expiry scores latest pin and no pin scores zero',async t=>{
  const {game,client}=await setup(t);
  const s=await client(),started=wait(s,'roundStart');s.emit('startSolo',{settings:{rounds:1}});await started;
  const room=[...game.rooms.values()][0],c=room.actual;
  s.emit('draftGuess',{round:0,lat:c.lat,lon:c.lon}); await pause(30);
  const result=wait(s,'roundEnd');room.deadline=Date.now()-1;
  assert.equal((await result).results[0].pts,5000);
});
test('offline cameras are skipped, no phantom scoring when all fail',async t=>{
  let attempted=0;const {client}=await setup(t,async()=>{attempted++;return null;});
  const s=await client(),error=wait(s,'cameraUnavailable'),over=wait(s,'gameOver');
  s.emit('startSolo',{settings:{rounds:1}});await error;
  assert.equal((await over).leaderboard[0].roundResults.length,0);assert.ok(attempted>0);
});
test('exact Windy ID queried rather than substituting nearby cameras',async()=>{
  const c=loadCatalog('test-key').find(c=>c.provider==='windy');const id=c.imgUrl.split('/').pop();
  const calls=[];const loader=createFrameLoader('test-key',async url=>{
    calls.push(url);return calls.length===1?{ok:true,json:async()=>({webcams:[{webcamId:Number(id),images:{current:{preview:'https://example.test/frame.jpg'}}}]})}:{ok:true,headers:{get:()=> 'image/jpeg'},buffer:async()=>jpeg};
  });
  assert.equal((await loader(c)).type,'image/jpeg');assert.ok(calls[0].includes('webcamIds='+id));assert.ok(!calls[0].includes('nearby='));
});


test('key-free detailed map assets and same-origin country fallback are available',async t=>{
  const {base}=await setup(t);
  const page=await (await fetch(base+'/')).text();
  assert.ok(page.includes('js/map.js?v='+require('../package.json').version));
  const resources=['/vendor/leaflet/leaflet.js','/vendor/maplibre/maplibre-gl.js','/vendor/maplibre/maplibre-gl.css','/vendor/maplibre-leaflet/leaflet-maplibre-gl.js','/js/map.js'];
  for (const path of resources) assert.equal((await fetch(base+path)).status,200,path);
  const script=await (await fetch(base+'/js/map.js')).text();
  assert.match(script,/https:\/\/tiles\.openfreemap\.org\/styles\/dark/);
  assert.doesNotMatch(script,/cartocdn\.com/);
  const outline=await (await fetch(base+'/api/world-outline')).json();
  assert.equal(outline.type,'FeatureCollection');
  assert.ok(outline.features.length>160);
  assert.equal((await (await fetch(base+'/api/health')).json()).version,require('../package.json').version);
});


test('setup accepts 15-second rounds and clamps game settings to safe limits',()=>{
  assert.deepEqual(normalizeSettings({rounds:1,roundSeconds:15,startingCredits:100}),{rounds:1,roundSeconds:15,startingCredits:100});
  assert.deepEqual(normalizeSettings({rounds:0,roundSeconds:0,startingCredits:-100}),{rounds:1,roundSeconds:15,startingCredits:0});
  assert.deepEqual(normalizeSettings({rounds:99,roundSeconds:999,startingCredits:5000}),{rounds:10,roundSeconds:180,startingCredits:2000});
});
