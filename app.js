import { measure, validPoint, wrap, pointAhead } from "./geo.js?v=pinned1";
import { cameraSample, captureLandmark, createTracker, prepareLandmark } from "./landmark.js?v=align1";
import { drawTerrain } from "./terrain.js?v=sky1";

const ui = Object.fromEntries([...document.querySelectorAll("[id]")].map(node => [node.id, node]));
const markerKey = "beacon-web/plane/v2";
const scaleKey = "beacon-web/plane-size";
const radians = Math.PI / 180;
const forwardMeters = 2;

function read(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function boundedSize(value) {
  return Math.min(2, Math.max(.5, value));
}
const storedSize = read(scaleKey);
let size = Number.isFinite(storedSize) ? boundedSize(storedSize) : 1;
let marker = read(markerKey);
if (!marker || !Number.isFinite(marker.x) || !Number.isFinite(marker.z)) {
  const old = read("beacon-web/field-point/v1");
  marker = validPoint(old) ? { point: old, origin: old, x: 0, z: 0, yaw: null, offset: 0, tilt: 0 } : null;
}
function fixedTarget(record) {
  if (validPoint(record?.target)) return record.target;
  if (!validPoint(record?.point)) return null;
  if (record.offset === 0) return record.point;
  return Number.isFinite(record.yaw) ? pointAhead(record.point, record.yaw, record.offset) : null;
}
let target = fixedTarget(marker);
let template = prepareLandmark(marker?.landmark), sight = null, lastSeen = null;
let lastSample = -Infinity, sampledTime = -1, landmarkTimer = null;
let resumeMatchingAt = 0;
let matcher = null, pendingPose = null, workerFailed = false;
let mainThreadTracker = null;
let placementMessage = "";

let live = false, generation = 0, stream = null, watch = null, timer = null;
let frame = 0, fix = null, yaw = null, absolute = false, tilt = null, sessionYaw = null;
let gpsMessage = "", storageMessage = "";
let width = 1, height = 1, vector = null;
let roll = 0, displayedRoll = null;
let lastTransform = "";
let northOffset = null, lastCompass = null, lastOptical = null, lastReadout = -Infinity, directionDenied = false;
let frameProbe = null, lastVideoFrame = 0, playbackTime = -1, repairPending = false, repairTried = false;
const fingers = new Map();
let pinch = null;

function write(node, value) {
  if (node.textContent !== value) node.textContent = value;
}
function show(node, visible) {
  if (node.hidden === visible) node.hidden = !visible;
}
function saveMarker() {
  try {
    localStorage.setItem(markerKey, JSON.stringify(marker));
    storageMessage = "";
  } catch { storageMessage = "存储不可用，本次标记仅在当前页面有效。"; }
}
function freshPoint() {
  return fix && Date.now() - fix.time < 30000 ? fix : null;
}
function horizontal(from, to) {
  const { distance, bearing } = measure(from, to);
  return { east: distance * Math.sin(bearing * radians), north: distance * Math.cos(bearing * radians), distance };
}
function updateVector() {
  vector = target && fix ? measure(fix, target) : null;
}
function trackScene() {
  if (!live || !template || !stream || !width || !height || document.hidden) return;
  const time = performance.now();
  if (!ui.anchor.hidden && lastSeen && time - lastSeen.time >= 180) queuePaint();
  const onWorker = !workerFailed && typeof Worker === "function";
  let interval = 250;
  if (sight) interval = onWorker ? 25 : 100;
  else if (lastSeen && time-lastSeen.time < 450) interval = onWorker ? 65 : 150;
  if (pendingPose || time < resumeMatchingAt || time - lastSample < interval || ui.camera.currentTime === sampledTime) return;
  lastSample = time;
  sampledTime = ui.camera.currentTime;
  const frame = cameraSample(ui.camera,width,height);
  if (!frame) return;
  const pose = {yaw,tilt,roll,time};
  const rotation = wrap(roll - (marker.roll ?? 0)) * radians;
  if (!workerFailed && typeof Worker === "function") {
    if (!matcher) {
      try {
        matcher = new Worker(new URL("./landmark-worker.js?v=align1",import.meta.url), {type:"module"});
        matcher.onmessage = ({data}) => {
          if (pendingPose) applyMatch(data,pendingPose);
          pendingPose = null;
        };
        matcher.onerror = () => { resetMatcher(); workerFailed = true; };
        matcher.postMessage({template});
      } catch { workerFailed = true; }
    }
    if (matcher) {
      pendingPose = pose;
      matcher.postMessage({frame,rotation,time},[frame.pixels.buffer]);
      return;
    }
  }
  mainThreadTracker ??= createTracker(template);
  applyMatch(mainThreadTracker(frame,rotation,time),pose);
}
function resetMatcher() {
  if (matcher) {
    matcher.onmessage = matcher.onerror = null;
    matcher.terminate();
  }
  matcher = pendingPose = mainThreadTracker = null;
}
function applyMatch(hit,pose) {
  sight = hit ? { ...hit, ...pose } : null;
  if (sight) lastSeen = sight;
  queuePaint();
}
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
  if (!live) return;
  const point = freshPoint();
  const hasPose = yaw !== null;
  const now = performance.now();
  if (now - lastReadout >= 250) {
    write(ui.gps, point ? "定位 ±" + Math.ceil(point.accuracy) + " m" : gpsMessage || "等待定位");
    write(ui.compass, hasPose ? (absolute ? "朝向 " : "相对朝向 ") + Math.round(yaw) % 360 + "°" : "等待朝向");
    lastReadout = now;
  }
  show(ui.action, !marker);
  show(ui.replace, !!marker);
  if (ui.action.disabled === hasPose) ui.action.disabled = !hasPose;
  if (ui.replace.disabled === hasPose) ui.replace.disabled = !hasPose;
  show(ui.enableHeading, !hasPose);
  let hint = "把准星对准固定的地面纹理或墙角，点一下放置。";
  let visible = false, dx = 0, dy = 0;
  const tanX = Math.tan(33 * radians), tanY = Math.tan(40 * radians);
  if (marker) {
    const geographical = !!(point && vector && absolute);
    const distant = geographical && vector.distance > 2 * (target.accuracy + point.accuracy);
    const rememberedYaw = absolute && Number.isFinite(marker.yaw) ? marker.yaw : sessionYaw;
    const baseBearing = geographical ? vector.bearing : rememberedYaw;
    let turn = hasPose && Number.isFinite(baseBearing) ? wrap(baseBearing - yaw) : null;
    let pitch = Number.isFinite(marker.tilt) && Number.isFinite(tilt) ? marker.tilt - tilt : 0;
    let confirmed = false;
    // In the near field, use the original scene rather than treating a noisy GPS
    // fix as the user's exact camera position.
    const forward = !hasPose || !Number.isFinite(rememberedYaw) || distant ||
      Math.abs(wrap(rememberedYaw-yaw)) < 95 || (geographical && vector.distance > forwardMeters * 2);
    if (lastSeen && forward && hasPose && Number.isFinite(lastSeen.yaw)) {
      const angle = lastSeen.roll*radians;
      const sx = (lastSeen.x-.5)*width, sy = (lastSeen.y-.5)*height;
      const horizontalOffset = sx*Math.cos(angle) + sy*Math.sin(angle);
      const verticalOffset = sy*Math.cos(angle) - sx*Math.sin(angle);
      const visualBearing = lastSeen.yaw + Math.atan(horizontalOffset*2*tanX/width)/radians;
      const visualElevation = (lastSeen.tilt ?? 90) - Math.atan(verticalOffset*2*tanY/height)/radians;
      const visualPitch = visualElevation - (tilt ?? 90);
      // Looking above a recently identified base can leave just the shaft visible.
      if ((sight && now - sight.time < 180) ||
          (!distant && visualPitch <= -40 && now - lastSeen.time < 900)) {
        confirmed = true;
        turn = wrap(visualBearing-yaw);
        pitch = visualPitch;
      }
    }
    if (confirmed && turn !== null && Math.abs(turn)<85 && pitch<85) {
      const horizontalOffset = width/2 * Math.tan(turn*radians)/tanX;
      const verticalOffset = -height/2 * Math.tan(Math.max(-40,pitch)*radians)/tanY;
      const angle = roll*radians;
      dx = Math.round(horizontalOffset*Math.cos(angle)-verticalOffset*Math.sin(angle));
      dy = Math.round(horizontalOffset*Math.sin(angle)+verticalOffset*Math.cos(angle));
      visible = Math.abs(dx)<=width/2+1 && Math.abs(dy)<=height/2+1;
    }
    if (visible) {
      show(ui.card,pitch > -40);
      hint = sight ? "已找回落点。双指开合可调整柱宽。" : "柱底刚移出画面，沿刚才的方向显示。";
    } else if (!template) {
      hint = "旧标记缺少周边参照。对准原落点，点「重新放置」。";
    } else if (turn !== null && Math.abs(turn)>=33) {
      hint = turn>0 ? "向右转，找回落点 →" : "← 向左转，找回落点";
    } else if (pitch >=40) {
      hint = "抬起手机，找回落点 ↑";
    } else {
      hint = distant ? "放置处约在这个方向，对准原实景后显示光柱。" : "请对准原来的地面纹理，找回后显示光柱。";
    }
  }
  if (!hasPose) hint = directionDenied ? "请在 Safari 中允许动作与方向访问，再点「启用方向」。" : "等待手机方向，可轻轻转动手机。";
  show(ui.anchor,visible);
  show(ui.reticle, !marker || (!visible && !template) || !!placementMessage);
  if (visible) {
    const displayAngle = Math.round(roll*4)/4;
    if (displayedRoll !== displayAngle) {
      ui.anchor.style.setProperty("--world-up",displayAngle+"deg");
      displayedRoll = displayAngle;
    }
    const transform = "translate3d(" + dx + "px," + dy + "px,0)";
    if (lastTransform !== transform) ui.anchor.style.transform = lastTransform = transform;
    write(ui.coords,"X " + Math.round(marker.x) + "　Y 0　Z " + Math.round(marker.z));
  }
  write(ui.headline, marker ? "出生点" : "放置光柱");
  write(ui.footnote, (absolute && (!marker || Number.isFinite(marker.yaw) || marker.offset === 0))
    ? "本地坐标 · X 向东，Z 向南，Y 为放置平面" : "相对坐标 · Y 为放置平面");
  write(ui.hint, storageMessage || placementMessage || hint);
}
function orientation(event) {
  const previousTilt = tilt, previousRoll = roll;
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
  const basisChanged = yaw !== null && absolute !== isAbsolute;
  // Video delivery may lag the orientation sensor during a sudden turn.
  // Allow a new camera frame to arrive before assigning pixels the new pose.
  if ((yaw !== null && Math.abs(wrap(next-yaw)) > 18) ||
      (previousTilt !== null && Math.abs(tilt-previousTilt) > 18) ||
      Math.abs(wrap(roll-previousRoll)) > 18) resumeMatchingAt = performance.now() + 160;
  if (basisChanged && Number.isFinite(sessionYaw)) sessionYaw = (next + wrap(sessionYaw - yaw) + 360) % 360;
  yaw = (next + 360) % 360;
  absolute = isAbsolute;
  queuePaint();
}
function setCoordinates() {
  const local = validPoint(marker.origin) && validPoint(marker.point) ? horizontal(marker.origin, marker.point) : { east: 0, north: 0 };
  const angle = (marker.yaw ?? sessionYaw ?? 0) * radians;
  marker.x = local.east + marker.offset * Math.sin(angle);
  marker.z = -local.north - marker.offset * Math.cos(angle);
}
function place() {
  if (yaw === null) return;
  const landmark = captureLandmark(cameraSample(ui.camera,width,height));
  if (!landmark) {
    placementMessage = "这里的纹理不够好辨认。对准地砖交角或石块边缘，再点放置。";
    paint();
    return;
  }
  const point = freshPoint();
  const origin = marker?.origin || point;
  placementMessage = "";
  resetMatcher();
  sessionYaw = yaw;
  target = absolute && point ? pointAhead(point,yaw,forwardMeters) : null;
  marker = { point, origin, target, landmark, x: 0, z: 0, yaw: absolute ? yaw : null, offset: forwardMeters, tilt, roll };
  template = prepareLandmark(landmark);
  sight = lastSeen = { x: .5, y: .5, yaw, tilt, roll, time: performance.now() };
  setCoordinates();
  saveMarker();
  updateVector();
  paint();
}
function intro(message = "") {
  ui.headline.innerHTML = marker ? "找回你的<br>出生点。" : "给现实世界<br>打个标记。";
  write(ui.hint, message || "请到室外开阔处，对准落点放下一道冲天光柱。");
  ui.action.innerHTML = '开启实景 <span aria-hidden="true">↗</span>';
  ui.action.hidden = ui.action.disabled = false;
  write(ui.mode, "室外试玩");
  write(ui.footnote, "相机试玩 · 标记保存在这台设备");
}
function stop(message = "") {
  generation++;
  live = false;
  clearInterval(timer);
  clearInterval(landmarkTimer);
  resetMatcher();
  cancelAnimationFrame(frame);
  frame = 0;
  if (watch !== null) navigator.geolocation?.clearWatch(watch);
  watch = null;
  cancelProbe();
  window.removeEventListener("deviceorientation", orientation);
  window.removeEventListener("deviceorientationabsolute", orientation);
  stream?.getTracks().forEach(track => track.stop());
  ui.camera.srcObject = stream = fix = yaw = sessionYaw = vector = null;
  absolute = false;
  northOffset = lastCompass = lastOptical = null;
  directionDenied = repairPending = repairTried = false;
  lastReadout = -Infinity;
  sight = lastSeen = null;
  lastSample = -Infinity;
  sampledTime = -1;
  placementMessage = "";
  tilt = null;
  roll = 0;
  fingers.clear(); pinch = null;
  gpsMessage = storageMessage = "";
  ui.field.classList.remove("live", "camera-on");
  for (const name of ["instrument","view","sizing","replace","stop","resumeCamera","enableHeading"]) ui[name].hidden = true;
  intro(message);
  if (!document.hidden) drawTerrain(ui.terrain);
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
    trackScene();
    watchVideoFrame();
  });
}
async function recoverCamera() {
  if (!live || repairPending || document.hidden) return;
  const session = generation;
  repairPending = repairTried = true;
  resetMatcher();
  sight = lastSeen = null;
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
function watchLocation(session) {
  if (!navigator.geolocation) { gpsMessage = "无定位"; return; }
  watch = navigator.geolocation.watchPosition(position => {
    if (session !== generation) return;
    const { latitude: lat, longitude: lon, accuracy } = position.coords;
    const point = { lat, lon, accuracy, time: position.timestamp };
    if (!validPoint(point)) return;
    fix = point;
    updateVector();
    queuePaint();
  }, error => {
    if (session !== generation) return;
    if (error.code === 1) fix = vector = null;
    gpsMessage = error.code === 1 ? "位置未授权" : "定位中";
    queuePaint();
  }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 });
}
async function start() {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    intro("请在 iPhone Safari 中打开 HTTPS 试玩链接。"); return;
  }
  const session = ++generation;
  ui.action.disabled = true;
  write(ui.action, "等待权限…");
  try {
    window.addEventListener("deviceorientation", orientation);
    window.addEventListener("deviceorientationabsolute", orientation);
    await requestDirection();
    if (session !== generation) return;
    await openCamera(session);
    if (session !== generation) return;
    live = true;
    ui.field.classList.add("live");
    for (const name of ["instrument","view","sizing","stop"]) ui[name].hidden = false;
    ui.action.disabled = false;
    write(ui.action, "在这里放光柱");
    write(ui.mode, "室外取景");
    write(ui.footnote, "本地坐标 · X 向东，Z 向南，Y 为放置平面");
    updateSize(size);
    watchLocation(session);
    timer = setInterval(() => { checkPreview(); queuePaint(); }, 1000);
    landmarkTimer = setInterval(() => {
      if (!ui.camera.requestVideoFrameCallback) trackScene();
      else if (!ui.anchor.hidden && lastSeen && performance.now()-lastSeen.time >= 180) queuePaint();
    }, 50);
    checkPreview();
    paint();
  } catch (error) {
    if (session === generation) stop(error.name === "NotAllowedError" ?
      "请在 Safari 的网站设置中允许相机，然后重试。" : "相机未能启动，请在 iPhone Safari 中重试。");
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
new ResizeObserver(([entry]) => {
  const {width:w,height:h} = entry.contentRect;
  if (width!==w || height!==h) {
    resetMatcher();
    sight = lastSeen = null;
    width = w; height = h;
    queuePaint();
  }
}).observe(ui.view);
ui.action.addEventListener("click", () => live ? place() : start());
ui.replace.addEventListener("click", place);
ui.resumeCamera.addEventListener("click", recoverCamera);
ui.enableHeading.addEventListener("click", requestDirection);
ui.stop.addEventListener("click", () => stop());
window.addEventListener("pagehide", () => stop());
document.addEventListener("visibilitychange", () => { if (document.hidden && live) stop(); });
window.addEventListener("resize", () => { if (!live && !document.hidden) drawTerrain(ui.terrain); });
intro();
drawTerrain(ui.terrain);
