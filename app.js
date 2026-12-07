import { measure, validPoint, wrap } from "./geo.js";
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

let live = false, generation = 0, stream = null, watch = null, timer = null;
let frame = 0, fix = null, yaw = null, absolute = false, tilt = null, sessionYaw = null;
let lastPose = 0, capturedAt = 0, gpsMessage = "", storageMessage = "";
let width = 1, height = 1, vector = null;
let lastTransform = "";
let northOffset = null, lastReadout = -Infinity, directionDenied = false;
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
  vector = validPoint(marker?.point) && fix ? horizontal(fix, marker.point) : null;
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
  let turn = 0, pitch = 0, x = null, z = null;
  let trackable = !marker;
  let hint = "在室外开阔处对准落点，点一下放置光柱。";
  if (marker) {
    x = marker.x; z = marker.z;
    const startYaw = absolute && Number.isFinite(marker.yaw) ? marker.yaw : sessionYaw;
    let bearing = startYaw;
    // The plate starts in front of the camera. GPS displacement gradually gains
    // influence as it becomes larger than the fixes' uncertainty.
    if (absolute && point && vector && (Number.isFinite(marker.yaw) || marker.offset === 0)) {
      const noise = Math.max(1, point.accuracy, marker.point.accuracy);
      const weight = vector.distance ** 2 / (vector.distance ** 2 + noise ** 2);
      const east = vector.east * weight + marker.offset * Math.sin((marker.yaw || 0) * radians);
      const north = vector.north * weight + marker.offset * Math.cos((marker.yaw || 0) * radians);
      if (Math.hypot(east, north) > .01) bearing = Math.atan2(east, north) / radians;
    }
    if (hasPose && Number.isFinite(bearing)) {
      trackable = true;
      turn = wrap(bearing - yaw);
      if (Number.isFinite(marker.tilt) && Number.isFinite(tilt)) pitch = marker.tilt - tilt;
      hint = Math.abs(turn) >= 33 ? (turn > 0 ? "向右转 →" : "← 向左转") :
        pitch >= 40 ? "抬起手机 ↑" : "已对准光柱。双指开合可调整柱宽。";
    } else {
      hint = "上次的相对朝向已失效，可以重新放在面前。";
    }
  } else if (absolute && hasPose) {
    x = forwardMeters * Math.sin(yaw * radians);
    z = -forwardMeters * Math.cos(yaw * radians);
  }
  if (!hasPose) hint = directionDenied ? "请在 Safari 中允许动作与方向访问，再点「启用方向」。" : "等待手机方向。可轻轻转动手机，或点「启用方向」。";
  const visible = trackable && Math.abs(turn) < 33 && pitch < 40;
  show(ui.anchor, visible);
  if (visible) {
    const dx = Math.round(width * .49 * Math.tan(turn * radians) / Math.tan(33 * radians));
    // Looking above the base keeps the shaft in view; only the label leaves the frame.
    const dy = Math.min(height / 2, -height / 2 * Math.tan(Math.max(-40, pitch) * radians) / Math.tan(40 * radians));
    show(ui.card, pitch > -40);
    const transform = "translate3d(" + dx + "px," + dy + "px,0)";
    if (lastTransform !== transform) {
      ui.anchor.style.transform = lastTransform = transform;
    }
    write(ui.coords, "X " + (x === null ? "—" : Math.round(x)) + "　Y 0　Z " + (z === null ? "—" : Math.round(z)));
  }
  write(ui.headline, marker ? "出生点" : "放置光柱");
  write(ui.footnote, (absolute && (!marker || Number.isFinite(marker.yaw) || marker.offset === 0))
    ? "本地坐标 · X 向东，Z 向南，Y 为放置平面" : "相对坐标 · Y 为放置平面");
  write(ui.hint, storageMessage || hint);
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
    const opticalYaw = Math.atan2(east, north) / radians;
    if (compassOK && northOffset === null) northOffset = wrap(event.webkitCompassHeading - opticalYaw);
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
  if (basisChanged && Number.isFinite(sessionYaw)) sessionYaw = (next + wrap(sessionYaw - yaw) + 360) % 360;
  const time = performance.now();
  const blend = 1 - Math.exp(-Math.max(1, time - lastPose) / 18);
  yaw = yaw === null || basisChanged ? next : (yaw + blend * wrap(next - yaw) + 360) % 360;
  absolute = isAbsolute;
  lastPose = time;
  if (capturedAt && marker && !Number.isFinite(marker.tilt) && Number.isFinite(tilt)) {
    marker.tilt = tilt;
    saveMarker();
  }
  if (capturedAt && marker && sessionYaw === null) {
    sessionYaw = yaw;
    if (capturedAt && marker.yaw === null) {
      marker.tilt = tilt;
    }
  }
  if (capturedAt && marker && marker.yaw === null && absolute) {
    marker.yaw = sessionYaw;
    setCoordinates();
    saveMarker();
  }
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
  const point = freshPoint();
  const origin = marker?.origin || point;
  capturedAt = Date.now();
  sessionYaw = yaw;
  marker = { point, origin, x: 0, z: 0, yaw: absolute ? yaw : null, offset: forwardMeters, tilt };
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
  northOffset = null;
  directionDenied = repairPending = repairTried = false;
  lastReadout = -Infinity;
  capturedAt = 0;
  tilt = null;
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
}
async function recoverCamera() {
  if (!live || repairPending || document.hidden) return;
  const session = generation;
  repairPending = repairTried = true;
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
  // Sample one presented frame per check. Rendering the camera itself stays native.
  if (video.requestVideoFrameCallback) {
    if (frameProbe === null) frameProbe = video.requestVideoFrameCallback(() => {
      frameProbe = null;
      lastVideoFrame = performance.now();
      repairTried = false;
      show(ui.resumeCamera, false);
    });
  } else if (video.currentTime > playbackTime) {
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
    if (marker && !marker.point && capturedAt && Math.abs(point.time - capturedAt) <= 10000) {
      marker.point = point;
      marker.origin ??= point;
      setCoordinates();
      saveMarker();
    }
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
  width = entry.contentRect.width; height = entry.contentRect.height; queuePaint();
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
