import {measure, validPoint, wrap, pointAhead, projectBeam} from "./geo.js?v=map1";
import {makeMap} from "./map.js?v=map1";
import {drawTerrain} from "./terrain.js?v=sky1";

const ui = Object.fromEntries([...document.querySelectorAll("[id]")].map(node=>[node.id,node]));
const radians=Math.PI/180, markerKey="beacon-web/map/v1", scaleKey="beacon-web/plane-size";
function read(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function boundedSize(value) {
  return Math.min(2, Math.max(.5, value));
}
const storedSize = read(scaleKey);
let size = Number.isFinite(storedSize) ? boundedSize(storedSize) : 1;

const saved = read(markerKey);
let marker = validPoint(saved?.target) && validPoint(saved?.origin) ? saved : null;
const legacy = read("beacon-web/plane/v2");
const legacyTarget = [legacy?.target,legacy?.point,read("beacon-web/field-point/v1")].find(validPoint);
let stage="stand", mapView=null, mapOpen=false, centered=false;
let draftStand=null, draftTarget=null, manualStand=null, correction=null, mapMessage="";
let fix=null, watch=null, watchEpoch=0, tick=null, gpsMessage="", storageMessage="";
let live=false, starting=false, generation=0, stream=null, frame=0, width=1,height=1;
let yaw=null, tilt=null, roll=0, absolute=false, directionDenied=false;
let northOffset=null,lastCompass=null,lastOptical=null;
let frameProbe=null,lastVideoFrame=0,playbackTime=-1,repairPending=false,repairTried=false;
const fingers=new Map();
let pinch=null;
function write(node, value) {
  if (node.textContent !== value) node.textContent = value;
}
function show(node, visible) {
  if (node.hidden === visible) node.hidden = !visible;
}

function freshPoint() {
  return fix && Date.now()-fix.time<30000 ? fix : null;
}
function observer() {
  if(manualStand) return manualStand;
  const raw=freshPoint();
  if(!raw || !correction) return raw;
  return pointAhead(raw,correction.bearing,correction.distance);
}
function metres(value){return Math.round(value)+" m";}
function coords(p){return p.lat.toFixed(5)+"°, "+p.lon.toFixed(5)+"°";}
function locationStatus(){
  if(manualStand) return "手动站位 · 移动后请重新确认";
  const raw=freshPoint();
  return raw ? (correction?"已校准 · ":"定位 ")+"±"+metres(raw.accuracy) : gpsMessage || "等待手机定位";
}
function refreshMap() {
  if(!mapOpen || !mapView || starting) return;
  const here=draftStand || observer();
  mapView.paint(here,draftTarget);
  const distance=here && draftTarget ? measure(here,draftTarget).distance : null;
  write(ui.mapDistance,distance===null?"":"相距约 "+metres(distance));
  const isStand=stage==="stand", ready=stage==="ready";
  write(ui.mapHeading,isStand?"确认我的站位":ready?"光柱已固定":"选择光柱落点");
  write(ui.mapNext,isStand?"确认这个站位":ready?"在开阔处看光柱":"固定这个落点");
  ui.mapNext.disabled=isStand?!here:!draftTarget;
  show(ui.here,!isStand && !ready && !!here);
  show(ui.editStand,!isStand);
  show(ui.reviewTarget,!!draftTarget);
  write(ui.mapHint,mapMessage || (isStand ?
    (draftStand?"已点选站位":locationStatus())+(here?" · "+coords(here):"")+"。核对蓝点，偏了可点地图校准。" :
    ready ? (storageMessage || "已保存落点 "+coords(draftTarget)+"。")+" "+locationStatus()+"。仅在开阔视野查看，点地图可改落点。" :
    (draftTarget?"落点 "+coords(draftTarget)+"。可点别处调整。":"点地图上的目标地点，或选择脚下。")));
}
function watchLocation(){
  if(watch!==null || !navigator.geolocation) {
    if(!navigator.geolocation) gpsMessage="设备无定位，可手动选站位";
    return;
  }
  const epoch=++watchEpoch;
  watch=navigator.geolocation.watchPosition(position=>{
    if(epoch!==watchEpoch) return;
    const {latitude:lat,longitude:lon,accuracy}=position.coords;
    const point={lat,lon,accuracy,time:position.timestamp};
    if(!validPoint(point) || (fix && point.time<fix.time)) return;
    fix=point;
    gpsMessage="";
    if(mapOpen && !centered && !draftStand && !manualStand && freshPoint()){
      mapView.center(observer());
      centered=true;
    }
    refreshMap(); queuePaint();
  },error=>{
    if(epoch!==watchEpoch) return;
    if(error.code===1) fix=null;
    gpsMessage=error.code===1?"定位未授权，可手动选站位":"定位暂不可用，可手动选站位";
    refreshMap(); queuePaint();
  },{enableHighAccuracy:true,maximumAge:3000,timeout:12000});
}
function endLocation(){
  watchEpoch++;
  if(watch!==null) navigator.geolocation?.clearWatch(watch);
  watch=null;
}
function selectOnMap(p){
  if(starting) return;
  centered=true;
  mapMessage="";
  if(stage==="stand") draftStand=p;
  else {stage="target";draftTarget=p;}
  refreshMap();
}
function openMap(fromCamera=false){
  if(live) stopCamera();
  mapOpen=true;
  stage=fromCamera && marker?"ready":"stand";
  draftStand=null;
  draftTarget=marker?.target || legacyTarget || null;
  mapMessage="";
  show(ui.mapSheet,true);
  document.body.classList.add("map-sheet-open");
  if(!mapView) mapView=makeMap(ui.map,selectOnMap,failed=>show(ui.tileMessage,failed));
  const here=observer();
  centered=!!here;
  mapView.open(here || draftTarget,ui.streetsEnabled.checked);
  watchLocation();
  if(!tick) tick=setInterval(()=>{refreshMap();checkPreview();queuePaint();},1000);
  refreshMap();
}
function hideMap(){
  mapOpen=false;
  show(ui.mapSheet,false);
  document.body.classList.remove("map-sheet-open");
}
function clearSession(){
  hideMap(); stopCamera(); endLocation();
  clearInterval(tick);tick=null;
  fix=correction=manualStand=null;
  gpsMessage=mapMessage="";
  intro();
}
function nextMap(){
  mapMessage="";
  if(stage==="stand"){
    if(!draftStand && !observer()) return;
    if(draftStand){
      const raw=freshPoint();
      correction=raw ? measure(raw,draftStand) : null;
      manualStand=raw ? null : draftStand;
    }
    draftStand=null;
    stage=marker && draftTarget===marker.target?"ready":"target";
    if(!marker && legacyTarget && draftTarget===legacyTarget) mapMessage="旧版估计点已标出，请核对或点选实际落点。";
  } else if(stage==="target"){
    const here=observer();
    if(!here){ stage="stand"; mapMessage="站位已过期，请重新定位或点图确认。";refreshMap();return; }
    if(!draftTarget) return;
    marker={origin:marker?.origin || {lat:here.lat,lon:here.lon,accuracy:here.accuracy},target:{...draftTarget},source:"map"};
    try{ localStorage.setItem(markerKey,JSON.stringify(marker)); storageMessage=""; }
    catch{ storageMessage="本次落点仅在当前页面有效。"; }
    draftTarget=marker.target;
    stage="ready";
  } else { void start(); return; }
  refreshMap();
}
ui.mapNext.addEventListener("click",nextMap);
ui.closeMap.addEventListener("click",clearSession);
ui.here.addEventListener("click",()=>{const p=observer();if(p)selectOnMap({lat:p.lat,lon:p.lon,accuracy:p.accuracy});});
ui.locateMe.addEventListener("click",()=>{
  endLocation(); correction=manualStand=draftStand=null; centered=false;stage="stand";mapMessage="";
  if(freshPoint()){mapView.center(fix);centered=true;}
  watchLocation();refreshMap();
});
ui.editStand.addEventListener("click",()=>{stage="stand";mapMessage="";draftStand=null;if(observer())mapView.center(observer());refreshMap();});
ui.reviewTarget.addEventListener("click",()=>{if(draftTarget){mapView.center(draftTarget);centered=true;}});
function queuePaint() {
  if (live && !frame) frame = requestAnimationFrame(() => { frame = 0; paint(); });
}
function updateSize(value) {
  size = boundedSize(value);
  ui.anchor.style.setProperty("--beam-width", (18 * size).toFixed(2) + "px");
  write(ui.size, Math.round(size * 100) + "%");
  ui.smaller.disabled = size <= .5;
  ui.larger.disabled = size >= 2;
}
function storeSize() {
  try { localStorage.setItem(scaleKey, JSON.stringify(size)); } catch { /* Session size still applies. */ }
}

function paint() {
  if(!live || !marker) return;
  const here=observer();
  write(ui.gps,locationStatus());
  write(ui.compass,absolute&&yaw!==null?"朝向 "+Math.round(yaw)%360+"°":"等待指南针");
  show(ui.enableHeading,!absolute);
  const vector=here ? measure(here,marker.target) : null;
  let beam=null, hint;
  if(!vector) hint="站位已过期，请打开地图重新确认。";
  else if(!absolute || yaw===null) hint=directionDenied?"请允许动作与方向访问，再点「启用方向」。":"等待绝对朝向，可点「启用方向」。";
  else if(vector.distance<=Math.max(.1,here.accuracy+marker.target.accuracy)) hint="目标在站位误差范围内，方向暂不可靠。可打开地图校准站位。";
  else{
    beam=projectBeam(vector,yaw,(tilt??90)-90,roll,width,height);
    const turn=wrap(vector.bearing-yaw);
    hint="约 "+metres(vector.distance)+" · "+(beam?"地图估计方位，双指调柱宽。":Math.abs(turn)<8?"调整俯仰，寻找光柱。":turn>0?"向右转找光柱 →":"← 向左转找光柱");
  }
  show(ui.anchor,!!beam);
  if(beam){
    ui.anchor.style.transform="translate3d("+beam.x.toFixed(2)+"px,"+beam.y.toFixed(2)+"px,0)";
    ui.anchor.style.setProperty("--shaft-angle",beam.angle+"deg");
    ui.anchor.style.setProperty("--shaft-length",beam.length+"px");
    show(ui.card,beam.baseVisible);
  }
  write(ui.hint,hint);
}
function orientation(event) {
  let next, isAbsolute = false;
  const compassOK = Number.isFinite(event.webkitCompassHeading) && event.webkitCompassHeading >= 0 && !(event.webkitCompassAccuracy < 0);
  // Rotate the back camera's -Z ray into the earth frame (Z-X'-Y'' angles).
  // Its horizontal projection follows the lens even when the phone is tilted.
  if ([event.alpha, event.beta, event.gamma].every(Number.isFinite)) {
    const a = event.alpha * radians, b = event.beta * radians, g = event.gamma * radians;
    const east = -Math.cos(a) * Math.sin(g) - Math.sin(a) * Math.sin(b) * Math.cos(g);
    const north = -Math.sin(a) * Math.sin(g) + Math.cos(a) * Math.sin(b) * Math.cos(g);
    tilt = 90 + Math.asin(Math.max(-1, Math.min(1, -Math.cos(b) * Math.cos(g)))) / radians;
    if (Math.hypot(east, north) < .035) { queuePaint(); return; }
    const screenAngle = screen.orientation?.angle ?? window.orientation ?? 0;
    roll = wrap(Math.atan2(-Math.cos(b)*Math.sin(g),Math.sin(b))/radians-screenAngle);
    const opticalYaw = Math.atan2(east, north) / radians;
    if (compassOK && !event.absolute) {
      if (northOffset === null) northOffset = wrap(event.webkitCompassHeading - opticalYaw);
      else if (lastCompass !== null && Math.abs(wrap(event.webkitCompassHeading-lastCompass)) > .15) {
        const error = wrap(event.webkitCompassHeading-opticalYaw-northOffset);
        // Some devices keep alpha unchanged while the compass continues to turn.
        northOffset += Math.abs(wrap(opticalYaw-lastOptical)) < .05 ? error : error * .08;
      }
      lastCompass = event.webkitCompassHeading;
      lastOptical = opticalYaw;
    }
    if (!event.absolute && absolute && northOffset === null) return;
    next = opticalYaw + (event.absolute ? 0 : northOffset ?? 0);
    isAbsolute = event.absolute || northOffset !== null;
  } else if (compassOK) {
    next = event.webkitCompassHeading; isAbsolute = true;
    if (Number.isFinite(event.beta)) tilt = event.beta;
  } else if (Number.isFinite(event.alpha)) {
    if (!event.absolute && absolute) return;
    next = (360 - event.alpha) % 360; isAbsolute = !!event.absolute;
  } else return;
  yaw = (next + 360) % 360;
  absolute = isAbsolute;
  queuePaint();
}
function intro(){
  ui.headline.innerHTML=marker?"找回你的<br>出生点。":"给现实世界<br>打个标记。";
  write(ui.hint,"先确认蓝点旁的站位，再点选光柱。启用街道底图会向 OpenStreetMap 请求所看区域，关闭后使用本地网格。");
  write(ui.mode,"室外试玩");write(ui.action,"打开地图 ↗");show(ui.action,true);ui.action.disabled=false;
  write(ui.footnote,"落点保存在这台设备");
  drawTerrain(ui.terrain);
}
function stopCamera(){
  generation++;live=starting=false;cancelProbe();
  cancelAnimationFrame(frame); frame=0;
  window.removeEventListener("deviceorientation",orientation);
  window.removeEventListener("deviceorientationabsolute",orientation);
  stream?.getTracks().forEach(t=>t.stop());
  ui.camera.srcObject=stream=null;
  yaw=tilt=northOffset=lastCompass=lastOptical=null;roll=0;absolute=false;
  repairPending=repairTried=directionDenied=false;fingers.clear();pinch=null;
  ui.field.classList.remove("live","camera-on");
  for(const id of ["instrument","view","sizing","replace","stop","resumeCamera","enableHeading"]) show(ui[id],false);
}
function cancelProbe() {
  if (frameProbe !== null) ui.camera.cancelVideoFrameCallback(frameProbe);
  frameProbe = null;
}
async function openCamera(session) {
  const opened = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
    facingMode: { ideal: "environment" }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30, max: 30 }
  } });
  if (session !== generation) { opened.getTracks().forEach(track => track.stop()); return; }
  ui.field.classList.add("camera-on");
  ui.camera.muted = ui.camera.playsInline = true;
  ui.camera.srcObject = stream = opened;
  lastVideoFrame = performance.now();
  playbackTime = -1;
  await ui.camera.play();
  if (generation === session && stream === opened && ui.camera.requestVideoFrameCallback) watchVideoFrame();
}

function watchVideoFrame() {
  frameProbe = ui.camera.requestVideoFrameCallback(() => {
    frameProbe = null;
    if (!live || !stream || document.hidden) return;
    lastVideoFrame = performance.now();
    repairTried = false;
    show(ui.resumeCamera, false);
    watchVideoFrame();
  });
}
async function recoverCamera() {
  if (!live || repairPending || document.hidden) return;
  const session = generation;
  repairPending = repairTried = true;
  queuePaint();
  cancelProbe();
  stream?.getTracks().forEach(track => track.stop());
  ui.camera.srcObject = stream = null;
  try {
    await openCamera(session);
  } catch {
    if (session === generation) show(ui.resumeCamera, true);
  } finally {
    if (session === generation) repairPending = false;
  }
}
function checkPreview() {
  if (!live || repairPending || document.hidden) return;
  const video = ui.camera;
  const now = performance.now();
  if (!video.requestVideoFrameCallback && video.currentTime > playbackTime) {
    playbackTime = video.currentTime;
    lastVideoFrame = now;
    repairTried = false;
    show(ui.resumeCamera, false);
  }
  if (video.paused && stream) video.play().catch(() => show(ui.resumeCamera, true));
  if (now - lastVideoFrame > 4000) {
    show(ui.resumeCamera, true);
    if (!repairTried) void recoverCamera();
  }
}
async function requestDirection() {
  if (typeof window.DeviceOrientationEvent?.requestPermission !== "function") return;
  const session = generation;
  let allowed = false;
  try { allowed = await window.DeviceOrientationEvent.requestPermission() === "granted"; } catch { /* Offer retry. */ }
  if (session === generation) { directionDenied = !allowed; queuePaint(); }
}
async function start(){
  if(!marker || !mapOpen || starting) return;
  if(!navigator.mediaDevices?.getUserMedia){mapMessage="此浏览器无法打开相机，可继续使用地图。";refreshMap();return;}
  const session=++generation;
  starting=true;
  ui.mapNext.disabled=true;
  write(ui.mapHint,"正在启用方向与相机…");
  window.addEventListener("deviceorientation",orientation);
  window.addEventListener("deviceorientationabsolute",orientation);
  try{
    await requestDirection();
    if(session!==generation) return;
    await openCamera(session);
    if(session!==generation) return;
    hideMap();starting=false;live=true;
    ui.field.classList.add("live");
    for(const id of ["instrument","view","sizing","replace","stop"]) show(ui[id],true);
    show(ui.reticle,false);show(ui.action,false);
    write(ui.headline,"出生点");write(ui.mode,"地图实景");write(ui.replace,"打开地图");write(ui.stop,"结束取景");
    const local=measure(marker.origin,marker.target);
    write(ui.coords,"X "+Math.round(local.distance*Math.sin(local.bearing*radians))+"　Y 0　Z "+Math.round(-local.distance*Math.cos(local.bearing*radians)));
    write(ui.footnote,"地图方位估计 · 按平地显示，建筑遮挡未知");
    updateSize(size);paint();
  } catch(error){
    if(session!==generation)return;
    stopCamera();mapMessage=error.name==="NotAllowedError"?"相机未授权，落点仍可在地图查看。":"相机启动失败，可在地图重试。";refreshMap();
  }
}
function gap() {
  const [a,b] = fingers.values();
  return Math.hypot(a.x - b.x, a.y - b.y);
}
ui.view.addEventListener("pointerdown", event => {
  if (fingers.size >= 2) return;
  ui.view.setPointerCapture(event.pointerId);
  fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (fingers.size === 2) pinch = { gap: Math.max(1, gap()), size };
});
ui.view.addEventListener("pointermove", event => {
  if (!fingers.has(event.pointerId)) return;
  fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (pinch) updateSize(pinch.size * gap() / pinch.gap);
});
function lift(event) {
  if (!fingers.delete(event.pointerId)) return;
  if (pinch) storeSize();
  pinch = null;
}
for (const type of ["pointerup","pointercancel","lostpointercapture"]) ui.view.addEventListener(type, lift);
for (const [button, change] of [[ui.smaller,-.25],[ui.larger,.25]]) {
  button.addEventListener("click", () => { updateSize(size + change); storeSize(); });
}
new ResizeObserver(([entry])=>{
  width=entry.contentRect.width;height=entry.contentRect.height;queuePaint();
}).observe(ui.view);
ui.action.addEventListener("click",()=>openMap());
ui.replace.addEventListener("click",()=>openMap(true));
ui.stop.addEventListener("click",clearSession);
ui.resumeCamera.addEventListener("click",recoverCamera);
ui.enableHeading.addEventListener("click",requestDirection);
window.addEventListener("pagehide",clearSession);
document.addEventListener("visibilitychange",()=>{if(document.hidden && (mapOpen || live))clearSession();});
window.addEventListener("resize",()=>{if(!mapOpen && !live)drawTerrain(ui.terrain);});
intro();
