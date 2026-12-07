import { measure, validPoint, wrap } from "./geo.js";
import { drawTerrain } from "./terrain.js?v=plane1";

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
let frame = 0, fix = null, yaw = null, absolute = false, tilt = 0, sessionYaw = null;
let lastPose = 0, capturedAt = 0, gpsMessage = "", storageMessage = "";
let width = 1, height = 1, vector = null;
let lastTransform = "";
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
  ui.card.style.setProperty("--scale", size.toFixed(3));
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
  write(ui.gps, point ? "定位 ±" + Math.ceil(point.accuracy) + " m" : gpsMessage || "等待定位");
  write(ui.compass, hasPose ? (absolute ? "朝向 " : "相对朝向 ") + Math.round(yaw) % 360 + "°" : "等待朝向");
  show(ui.action, !marker);
  show(ui.replace, !!marker);
  let turn = 0, pitch = 0, x = null, z = null;
  let hint = "双指开合调大小，点一下固定在这个方向。";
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
      turn = wrap(bearing - yaw);
      pitch = marker.tilt - tilt;
      hint = Math.abs(turn) >= 33 ? (turn > 0 ? "向右转 →" : "← 向左转") :
        Math.abs(pitch) >= 40 ? (pitch > 0 ? "抬起手机 ↑" : "放低手机 ↓") : "双指开合调整坐标牌大小。";
    } else {
      hint = "坐标牌居中预览。开启方向权限可随转身找回。";
    }
  } else if (absolute && hasPose) {
    x = forwardMeters * Math.sin(yaw * radians);
    z = -forwardMeters * Math.cos(yaw * radians);
  }
  const visible = Math.abs(turn) < 33 && Math.abs(pitch) < 40;
  show(ui.anchor, visible);
  if (visible) {
    const dx = Math.round(width * .49 * Math.tan(turn * radians) / Math.tan(33 * radians));
    const dy = Math.round(-height * .46 * Math.tan(pitch * radians) / Math.tan(40 * radians));
    const transform = "translate3d(" + dx + "px," + dy + "px,0)";
    if (lastTransform !== transform) {
      ui.anchor.style.transform = lastTransform = transform;
    }
    write(ui.coords, "X " + (x === null ? "—" : Math.round(x)) + "　Y 0　Z " + (z === null ? "—" : Math.round(z)));
  }
  write(ui.headline, marker ? "出生点" : "放置坐标牌");
  write(ui.footnote, (absolute && (!marker || Number.isFinite(marker.yaw) || marker.offset === 0))
    ? "本地坐标 · X 向东，Z 向南，Y 为放置平面" : "相对坐标 · Y 为放置平面");
  write(ui.hint, storageMessage || hint);
}
function orientation(event) {
  let next, isAbsolute = false;
  if (Number.isFinite(event.webkitCompassHeading) && event.webkitCompassHeading >= 0 && !(event.webkitCompassAccuracy < 0)) {
    next = event.webkitCompassHeading; isAbsolute = true;
  } else if (Number.isFinite(event.alpha)) {
    if (!event.absolute && absolute) return;
    next = (360 - event.alpha) % 360; isAbsolute = !!event.absolute;
  } else return;
  const basisChanged = yaw !== null && absolute !== isAbsolute;
  if (basisChanged && Number.isFinite(sessionYaw)) sessionYaw = (next + wrap(sessionYaw - yaw) + 360) % 360;
  const time = performance.now();
  const blend = 1 - Math.exp(-Math.max(1, time - lastPose) / 45);
  yaw = yaw === null || basisChanged ? next : (yaw + blend * wrap(next - yaw) + 360) % 360;
  absolute = isAbsolute;
  if (Number.isFinite(event.beta)) tilt = event.beta;
  lastPose = time;
  if (marker && sessionYaw === null) {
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
  write(ui.hint, message || "把坐标牌放在眼前，双指开合调整大小。");
  ui.action.innerHTML = '开启实景 <span aria-hidden="true">↗</span>';
  ui.action.hidden = ui.action.disabled = false;
  write(ui.mode, "实景试玩");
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
  window.removeEventListener("deviceorientation", orientation);
  window.removeEventListener("deviceorientationabsolute", orientation);
  stream?.getTracks().forEach(track => track.stop());
  ui.camera.srcObject = stream = fix = yaw = sessionYaw = vector = null;
  absolute = false;
  capturedAt = tilt = 0;
  fingers.clear(); pinch = null;
  gpsMessage = storageMessage = "";
  ui.field.classList.remove("live");
  for (const name of ["instrument","view","sizing","replace","stop"]) ui[name].hidden = true;
  intro(message);
  if (!document.hidden) drawTerrain(ui.terrain);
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
    if (typeof window.DeviceOrientationEvent?.requestPermission === "function") {
      try { await window.DeviceOrientationEvent.requestPermission(); } catch { /* Camera-only preview works. */ }
    }
    if (session !== generation) return;
    const opened = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
      facingMode: { ideal: "environment" }, width: { ideal: 960 }, height: { ideal: 540 }, frameRate: { ideal: 24, max: 30 }
    } });
    if (session !== generation) { opened.getTracks().forEach(track => track.stop()); return; }
    ui.camera.srcObject = stream = opened;
    await ui.camera.play();
    if (session !== generation) return;
    live = true;
    ui.field.classList.add("live");
    for (const name of ["instrument","view","sizing","stop"]) ui[name].hidden = false;
    ui.action.disabled = false;
    write(ui.action, "放在面前");
    write(ui.mode, "实景坐标");
    write(ui.footnote, "本地坐标 · X 向东，Z 向南，Y 为放置平面");
    updateSize(size);
    watchLocation(session);
    timer = setInterval(queuePaint, 1000);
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
ui.replace.addEventListener("click", () => {
  if (window.confirm("将已保存的坐标牌重新放在面前？")) place();
});
ui.stop.addEventListener("click", () => stop());
window.addEventListener("pagehide", () => stop());
document.addEventListener("visibilitychange", () => { if (document.hidden && live) stop(); });
window.addEventListener("resize", () => { if (!live && !document.hidden) drawTerrain(ui.terrain); });
intro();
drawTerrain(ui.terrain);
