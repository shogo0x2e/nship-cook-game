import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {createSessionServer} from '../server/server.ts';

const app=await createSessionServer({port:0});await app.listen();
const base=`http://127.0.0.1:${app.server.address().port}`;
const browser=await chromium.launch({channel:process.env.E2E_BROWSER??'chrome',headless:true});
const errors=[],external=[],checks=[];
const check=name=>{checks.push(name);console.log(`PASS ${name}`);};
await mkdir('test-results/camera-framing',{recursive:true});
async function openTrial(viewport){
 const page=await browser.newPage({viewport,hasTouch:Math.min(viewport.width,viewport.height)<1000,isMobile:Math.min(viewport.width,viewport.height)<1000});
 page.on('dialog',dialog=>dialog.accept());
 page.on('pageerror',error=>errors.push(error.message));
 page.on('request',request=>{if(!request.url().startsWith(base+'/')&&!request.url().startsWith('blob:'))external.push(request.url());});
 await page.goto(`${base}/?demo=1`);
 await page.locator('[name="age"]').fill('5');
 await page.locator('#participant-form button').click();
 await page.locator('main[data-screen="camera"]').waitFor();
 assert.equal(await page.locator('main button').count(),2);
 await page.getByRole('button',{name:/カメラであそぶ/}).waitFor();
 return page;
}
try{
 const denied=await openTrial({width:390,height:844});
 await denied.evaluate(()=>{navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException('Synthetic denial','NotAllowedError');};});
 await denied.locator('[data-action="start-camera-game"]').click();
 await denied.locator('.landscape-notice').waitFor({state:'visible'});
 await denied.setViewportSize({width:844,height:390});
 await denied.getByText(/カメラ(が許可されていません|を使えません)/).first().waitFor({timeout:60000});
 assert.equal(await denied.locator('#field').getAttribute('data-phase'),'setup');
 await denied.locator('[data-game="prepare-camera"]').waitFor({state:'visible'});
 await denied.locator('[data-action="demo-game"]').click();
 await denied.locator('[data-game="start"]').click();
 await denied.locator('[data-game="finish"]').click();
 await denied.locator('.portrait-return').waitFor();
 await denied.setViewportSize({width:390,height:844});
 await denied.waitForFunction(()=>document.querySelector('main')?.dataset.screen==='result');
 check('one-button entry, recoverable camera denial and camera-free fallback in the public experience');
 for(const hash of ['', '#game', '#camera']){
  const previousId=await denied.locator('main').getAttribute('data-experience-id');
  await denied.goto(`${base}/?demo=1${hash}`);
  await denied.reload();
  await denied.locator('main[data-screen="intro"]').waitFor();
  assert.equal(await denied.locator('#native-game, #camera').count(),0);
  assert.equal(await denied.locator('[name="age"]').inputValue(),'');
  assert.notEqual(await denied.locator('main').getAttribute('data-experience-id'),previousId);
 }
 // A restored history entry is also navigation, not a fresh start-button press.
 await denied.evaluate(()=>{location.hash='game';});
 await denied.waitForFunction(()=>location.hash==='#intro');
 assert.equal(await denied.locator('#native-game').count(),0);
 check('each new document starts at the explanation with a fresh ID; old camera/game URLs never activate a camera');
 await denied.close();

 const skipped=await openTrial({width:390,height:844});
 await skipped.locator('[data-action="start-camera-game"]').click();
 await skipped.locator('.landscape-notice').waitFor({state:'visible'});
 await skipped.locator('.landscape-notice [data-action="skip-game"]').click();
 await skipped.locator('main[data-screen="handoff"]').waitFor();
 await skipped.locator('[data-action="go"][data-stage="recipes"]').click();
 await skipped.locator('main[data-screen="recipes"]').waitFor();
 assert.ok(await skipped.locator('[data-action="open-recipe"]').count()>0);
 await skipped.close();
 check('participants who cannot play can continue to recipes and the questionnaire without activating a camera');

 for(const [name,viewport] of Object.entries({phone:{width:360,height:800},tablet:{width:820,height:1180},desktop:{width:1440,height:1000}})){
  const page=await openTrial(viewport);
  // Supply synthetic frames only in this test; use the public view and its real finish callback.
  await page.evaluate(async()=>{
   const {mountCameraTrial}=await import('/camera-runtime.js');
   const original=window.cookgameRuntime.mountGame;
   window.cookgameRuntime.mountGame=(container,options)=>options.input==='camera'?mountCameraTrial(container,options.onFinish,true):original(container,options);
  });
  await page.locator('[data-action="start-camera-game"]').click();
  if(viewport.height>viewport.width){
   await page.locator('.landscape-notice').waitFor({state:'visible'});
   assert.equal(await page.locator('#camera').evaluate(video=>video.srcObject===null),true);
   await page.setViewportSize({width:viewport.height,height:viewport.width});
  }
  await page.locator('.framing-overlay').waitFor();
  assert.equal(await page.locator('.game-preview-wrap').isVisible(),false);
  assert.equal(await page.locator('#camera').evaluate(video=>getComputedStyle(video).opacity),'1');
  const framingLayout=await page.evaluate(()=>{
   const video=document.querySelector('#camera').getBoundingClientRect(),panel=document.querySelector('.framing-game-feedback').getBoundingClientRect();
   const rows=[...document.querySelectorAll('.camera-detection .detection-item')].map(el=>el.getBoundingClientRect());
   return {apart:video.right<=panel.left,vertical:rows[0].bottom<=rows[1].top&&rows[1].bottom<=rows[2].top,inViewport:panel.bottom<=innerHeight,minRowHeight:Math.min(...rows.map(r=>r.height))};
  });
  assert.equal(framingLayout.apart,true);assert.equal(framingLayout.vertical,true);assert.equal(framingLayout.inViewport,true);assert.ok(framingLayout.minRowHeight>=44);
  await page.screenshot({path:`test-results/camera-framing/${name}-before.png`,fullPage:true});
  await page.locator('.framing-countdown:not([hidden])').waitFor();
  await page.screenshot({path:`test-results/camera-framing/${name}-countdown.png`});
  await page.waitForFunction(()=>document.querySelector('#field')?.dataset.phase==='playing');
  assert.equal(await page.locator('.framing-overlay').count(),0);
  const position=await page.evaluate(()=>{
   const field=document.querySelector('#field').getBoundingClientRect();
   const wrap=document.querySelector('.game-preview-wrap'),preview=wrap.getBoundingClientRect();
   const video=wrap.querySelector('video');
   return {right:field.right-preview.right,bottom:field.bottom-preview.bottom,width:preview.width,visible:getComputedStyle(wrap).display!=='none',sameStream:video.srcObject===document.querySelector('#camera').srcObject,fit:getComputedStyle(video).objectFit,overflow:document.documentElement.scrollWidth>innerWidth+1};
  });
  assert.equal(position.visible,true);assert.equal(position.sameStream,true);assert.equal(position.fit,'contain');assert.equal(position.overflow,false);
  assert.ok(position.right>=0&&position.right<=13);assert.ok(position.bottom>=0&&position.bottom<=13);assert.ok(position.width>=100&&position.width<=180);
  await page.screenshot({path:`test-results/camera-framing/${name}-playing.png`,fullPage:true});
  const beforeRotate=await page.locator('#plates').innerHTML();
  await page.setViewportSize({width:390,height:844});
  await page.locator('.landscape-notice').waitFor({state:'visible'});
  await page.waitForTimeout(400);
  assert.equal(await page.locator('#field').getAttribute('data-tracked'),'false');
  assert.equal(await page.locator('#plates').innerHTML(),beforeRotate);
  await page.setViewportSize({width:Math.max(viewport.height,viewport.width),height:Math.min(viewport.height,viewport.width)});
  await page.locator('.landscape-notice').waitFor({state:'hidden'});
  const stream=await page.locator('#camera').evaluateHandle(video=>video.srcObject);
  await page.locator('[data-game="finish"]').click();
  if(name==='phone'){await page.locator('.portrait-return').waitFor();await page.setViewportSize(viewport);}
  await page.waitForFunction(()=>document.querySelector('main')?.dataset.screen==='result');
  assert.equal(await stream.evaluate(value=>value.getTracks().every(track=>track.readyState==='ended')),true);
  check(`${name}: large preview, hands-free auto-start, complete-image preview inside lower right, result and camera cleanup`);
  await page.close();
 }
 const slow=await openTrial({width:390,height:844});
 await slow.evaluate(async()=>{
  const {mountCameraTrial}=await import('/camera-runtime.js');
  const profile={intervalMs:330,latencyMs:180,dropEvery:4};window.trackingTestProfile=profile;
  const original=window.cookgameRuntime.mountGame;
  window.cookgameRuntime.mountGame=(container,options)=>options.input==='camera'?mountCameraTrial(container,options.onFinish,true,profile):original(container,options);
 });
 await slow.locator('[data-action="start-camera-game"]').click();
 await slow.setViewportSize({width:844,height:390});
 await slow.waitForFunction(()=>document.querySelector('#field')?.dataset.phase==='playing');
 const feedback=await slow.evaluate(()=>new Promise(resolve=>{
  const started=performance.now();let frames=0,pausedFrames=0,flashes=0;
  const tick=()=>{
   const field=document.querySelector('#field');frames++;
   if(field.dataset.tracked==='false')pausedFrames++;
   if(field.dataset.trackingVisible!=='true'||document.querySelector('#tracking-note').textContent)flashes++;
   if(performance.now()-started<4500)requestAnimationFrame(tick);else resolve({frames,pausedFrames,flashes});
  };requestAnimationFrame(tick);
 }));
 assert.ok(feedback.frames>30);assert.ok(feedback.pausedFrames>0);assert.equal(feedback.flashes,0);
 await slow.screenshot({path:'test-results/camera-framing/slow-inference-stable.png',fullPage:true});
 await slow.evaluate(()=>{window.trackingTestProfile.dropEvery=1;});
 await slow.waitForFunction(()=>document.querySelector('#field')?.dataset.trackingVisible==='false');
 assert.match(await slow.locator('#tracking-note').innerText(),/時間は止まっている/);
 await slow.evaluate(()=>{window.trackingTestProfile.dropEvery=0;});
 await slow.waitForFunction(()=>document.querySelector('#field')?.dataset.tracked==='true');
 assert.equal(await slow.locator('#tracking-note').innerText(),'');
 await slow.locator('[data-game="finish"]').click();await slow.close();
 check('3 fps with inference latency and intermittent misses: controls stop on missing input, feedback stays stable, sustained loss and recovery still work');
 const cpuContext=await browser.newContext();const cpu=await cpuContext.newPage();await cpu.goto(`${base}/?demo=1`);
await cpu.evaluate(async()=>{const registrations=await navigator.serviceWorker.getRegistrations();await Promise.all(registrations.map(r=>r.unregister()));});
await cpu.reload();
 let cpuResult=null,cpuError;
 for(let attempt=0;attempt<3 && !cpuResult;attempt++){cpuResult=await cpu.evaluate(async()=>{
   const step=(name)=>({probeStep:name});
   try{
    let mod;try{mod=await import('/camera-runtime.js');}catch(e){return {...step('import'),probeError:e?.constructor?.name,message:String(e?.message??e)};}
    const canvas=document.createElement('canvas');canvas.width=640;canvas.height=480;
    const ctx=canvas.getContext('2d');const paint=()=>{ctx.fillStyle='#888';ctx.fillRect(0,0,640,480);};paint();
    let stream,video;try{stream=canvas.captureStream(15);video=document.createElement('video');video.muted=true;video.playsInline=true;document.body.append(video);}catch(e){return {...step('captureStream'),probeError:e?.constructor?.name,message:String(e?.message??e)};}
    const getMedia=navigator.mediaDevices.getUserMedia;navigator.mediaDevices.getUserMedia=async()=>stream;
    const timer=setInterval(paint,60);let camera,timeout;
    const markers={playCalled:false,playRejected:null,mediaCalled:false};
    const originalPlay=HTMLMediaElement.prototype.play;HTMLMediaElement.prototype.play=function(...args){markers.playCalled=true;return originalPlay.apply(this,args).catch(e=>{markers.playRejected=e?.constructor?.name+':'+e?.message;throw e;});};
    navigator.mediaDevices.getUserMedia=async()=>{markers.mediaCalled=true;return stream;};
    try{return await new Promise((resolve,reject)=>{
     timeout=setTimeout(()=>reject(new Error('CPU model initialization timeout')),90000);
     camera=new mod.PoseCamera(tracking=>resolve({width:tracking.width,height:tracking.height,inferenceMs:tracking.inferenceMs,poses:tracking.points.length}));
     camera.start(video).catch(reject);
    });}finally{clearTimeout(timeout);clearInterval(timer);camera?.stop();stream.getTracks().forEach(t=>t.stop());navigator.mediaDevices.getUserMedia=getMedia;HTMLMediaElement.prototype.play=originalPlay;video.remove();}
   }catch(error){return {...markers,probeError: error?.constructor?.name, message: String(error?.message ?? error), type: error?.type ?? null, stack: String(error?.stack ?? '').slice(0,300)};}
  });if(cpuResult?.probeError){cpuError=new Error(JSON.stringify(cpuResult));cpuResult=null;}}
 if(!cpuResult)throw cpuError;
 assert.equal(cpuResult.width,640);assert.equal(cpuResult.height,480);assert.ok(Number.isFinite(cpuResult.inferenceMs));
 assert.equal(cpuResult.poses,0);await cpu.close();await cpuContext.close();
 check('the actual CPU Lite model initializes and processes a synthetic camera stream without using a real camera');
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
 await writeFile('test-results/camera-framing/report.json',JSON.stringify({checks,realCamera:false,syntheticPose:true,runtimeErrors:errors,externalRequests:external},null,2));
}finally{await browser.close();app.server.closeAllConnections();await new Promise(resolve=>app.server.close(resolve));}
