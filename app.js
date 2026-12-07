import { measure, validPoint, wrap } from "./geo.js";
import { drawTerrain } from "./terrain.js";

const el = id => document.getElementById(id);
const action = el("action"), video = el("camera"), beam = el("beam");
const key = "beacon-web/field-point/v1";
let marker = null, fix = null, heading = null, headingTime = 0;
let stream = null, watch = null, timer = null, generation = 0;
let running = false, geoIssue = "", compassIssue = "", saveIssue = "";
try {
  const saved = JSON.parse(localStorage.getItem(key));
  if (validPoint(saved)) marker = saved;
} catch { /* Storage can be disabled in browser settings. */ }

function intro(message = "") {
  el("headline").innerHTML = marker ? "找回你的<br>出生点。" : "给现实世界<br>打个标记。";
  el("hint").textContent = message || (marker ? "这台手机记着你的光柱。在开阔处举起手机，重新找到它。" :
    "在开阔处留下一根光柱，走远后竖起手机，转身寻找你的出生点。");
  action.innerHTML = '开启实景 <span aria-hidden="true">↗</span>';
  action.hidden = false;
  action.disabled = false;
  el("mode").textContent = "实景试玩";
  el("footnote").textContent = "开阔地实验 · 需要相机、位置与指南针权限";
}

function freshFix() {
  return fix && Date.now() - fix.time < 30000;
}
function paint() {
  if (!running) return;
  const ready = freshFix();
  const compassReady = heading !== null && Date.now() - headingTime < 15000;
  el("gps").textContent = ready ? "定位 ±" + Math.ceil(fix.accuracy) + " m" : "等待定位";
  el("compass").textContent = compassReady ? "朝向 " + Math.round(heading) % 360 + "°" : "朝向 —";
  action.hidden = !!marker;
  action.disabled = !ready;
  el("replace").hidden = !marker;
  el("replace").disabled = !ready;
  beam.hidden = true;
  let title = marker ? "寻找出生点" : "在这里留下一束光";
  let hint = "点一下，记住脚下的位置。";
  if (!ready) {
    hint = geoIssue || "正在获取当前位置，请到开阔处稍候。";
  } else if (marker) {
    const { distance, bearing } = measure(fix, marker);
    const separation = Math.max(8, fix.accuracy + marker.accuracy);
    const portrait = matchMedia("(orientation: portrait)").matches;
    const rounded = Math.round(distance);
    if (distance < separation) {
      title = "你在出生点附近";
      hint = "先收起手机，走远约 " + Math.ceil(separation / 10) * 10 + " 米再回头。";
    } else if (!portrait) {
      hint = "请竖屏握住手机，把后置相机朝向前方。";
    } else if (!compassReady) {
      hint = compassIssue || "约 " + rounded + " 米。请轻轻转动手机；仍无朝向时，关闭相机并重新开启。";
    } else {
      const delta = wrap(bearing - heading);
      title = "出生点 · 约 " + rounded + " 米";
      if (Math.abs(delta) < 25) {
        const fraction = Math.tan(delta * Math.PI / 180) / Math.tan(28 * Math.PI / 180);
        beam.style.left = (50 + 50 * fraction) + "%";
        beam.hidden = false;
        hint = "光柱位于这个大致方向。";
      } else {
        hint = (delta >= 0 ? "向右转 →" : "← 向左转") + "　约 " + Math.round(Math.abs(delta)) + "°";
      }
    }
  }
  el("headline").textContent = title;
  const message = saveIssue || hint;
  if (el("hint").textContent !== message) el("hint").textContent = message;
}
function orientation(event) {
  let value;
  if (Number.isFinite(event.webkitCompassHeading) && event.webkitCompassHeading >= 0) {
    if (event.webkitCompassAccuracy < 0) return;
    value = event.webkitCompassHeading;
  } else if (event.absolute && Number.isFinite(event.alpha)) {
    value = (360 - event.alpha) % 360;
  } else return;
  heading = heading === null ? value : (heading + .55 * wrap(value - heading) + 360) % 360;
  headingTime = Date.now();
  paint();
}
function closeSession(message = "") {
  generation++;
  running = false;
  clearInterval(timer);
  if (watch !== null) navigator.geolocation.clearWatch(watch);
  watch = null;
  window.removeEventListener("deviceorientation", orientation);
  window.removeEventListener("deviceorientationabsolute", orientation);
  stream?.getTracks().forEach(track => track.stop());
  video.srcObject = stream = fix = heading = null;
  geoIssue = compassIssue = saveIssue = "";
  el("field").classList.remove("live");
  for (const id of ["instrument", "beam", "replace", "stop"]) el(id).hidden = true;
  intro(message);
  drawTerrain(el("terrain"));
}
async function start() {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !navigator.geolocation) {
    intro("请用 iPhone 的 Safari 打开 HTTPS 试玩链接，以启用相机和定位。");
    return;
  }
  const session = ++generation;
  action.disabled = true;
  action.textContent = "等待权限…";
  window.addEventListener("deviceorientation", orientation);
  window.addEventListener("deviceorientationabsolute", orientation);
  try {
    const orientationAPI = window.DeviceOrientationEvent;
    if (typeof orientationAPI?.requestPermission === "function") {
      let permission;
      try { permission = await orientationAPI.requestPermission(); } catch { permission = "denied"; }
      if (permission !== "granted") compassIssue = "需要方向权限才能回头找光柱。请在 Safari 中允许动作与方向访问后重试。";
    }
    if (session !== generation) return;
    const opened = await navigator.mediaDevices.getUserMedia({
      audio: false, video: { facingMode: { ideal: "environment" } }
    });
    if (session !== generation) { opened.getTracks().forEach(t => t.stop()); return; }
    stream = opened;
    video.srcObject = stream;
    await video.play();
    if (session !== generation) return;
    running = true;
    el("field").classList.add("live");
    el("instrument").hidden = el("stop").hidden = false;
    el("mode").textContent = "相机实景";
    el("footnote").textContent = "方向光柱 · 仅供开阔地试玩，建筑遮挡未计算";
    action.textContent = "标记此处";
    watch = navigator.geolocation.watchPosition(position => {
      if (session !== generation) return;
      const { latitude: lat, longitude: lon, accuracy } = position.coords;
      const point = { lat, lon, accuracy, time: position.timestamp };
      if (validPoint(point)) { fix = point; geoIssue = ""; }
      paint();
    }, error => {
      if (session !== generation) return;
      if (error.code === 1) fix = null;
      geoIssue = error.code === 1 ? "位置权限未开启。请在 Safari 的网站设置中允许位置访问，然后重新开启实景。" :
        "尚未取得新位置，请在室外开阔处等候定位。";
      paint();
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
    timer = setInterval(paint, 1000);
    paint();
  } catch (error) {
    const reason = {
      NotAllowedError: "相机权限未开启。请在 Safari 的网站设置中允许相机，然后重试。",
      NotFoundError: "没有找到可用摄像头。请在配有摄像头的 iPhone 上，用 Safari 打开试玩链接。"
    };
    if (session === generation) closeSession(reason[error.name] ||
      "相机未能启动。请用 iPhone Safari 打开链接，关闭其他相机应用后重试。");
  }
}
function place() {
  if (!freshFix()) { paint(); return; }
  const point = { ...fix };
  try {
    localStorage.setItem(key, JSON.stringify(point));
    marker = point;
    saveIssue = "";
  } catch {
    saveIssue = "保存失败。请允许网站存储后再点标记。";
  }
  paint();
}
action.addEventListener("click", () => running ? place() : start());
el("replace").addEventListener("click", () => {
  if (window.confirm("把原来的出生点移到现在的位置？")) place();
});
el("stop").addEventListener("click", () => closeSession());
window.addEventListener("pagehide", () => closeSession());
document.addEventListener("visibilitychange", () => {
  if (document.hidden && running) closeSession();
});
window.addEventListener("resize", () => running ? paint() : drawTerrain(el("terrain")));
intro();
drawTerrain(el("terrain"));
