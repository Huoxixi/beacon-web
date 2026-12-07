// A fixed, small luminance template. Never replace it with the latest frame:
// doing so can gradually transfer the marker onto a different object.
const radius = 6, side = 2 * radius + 1;
const sampleCount = side * side;
let canvas, context;
let pixels = new Uint8Array(0);

export function cameraSample(video, width, height) {
  if (!canvas) {
    canvas = document.createElement("canvas");
    context = canvas.getContext("2d", { willReadFrequently: true });
  }
  if (!context || video.readyState < 2 || !video.videoWidth || width < 2 || height < 2) return null;
  const scale = 192 / Math.max(width, height);
  const w = Math.round(width * scale), h = Math.round(height * scale);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w; canvas.height = h;
  }
  // Match the visible object-fit: cover crop, including in portrait.
  const fit = Math.max(width / video.videoWidth, height / video.videoHeight);
  const sw = width / fit, sh = height / fit;
  context.drawImage(video, (video.videoWidth - sw) / 2, (video.videoHeight - sh) / 2,
    sw, sh, 0, 0, w, h);
  const rgba = context.getImageData(0, 0, w, h).data;
  if (pixels.length !== w * h) pixels = new Uint8Array(w * h);
  for (let i = 0; i < pixels.length; i++) {
    const j = i * 4;
    pixels[i] = (rgba[j] * 3 + rgba[j + 1] * 6 + rgba[j + 2]) / 10;
  }
  return { pixels, w, h };
}

export function prepareLandmark(values) {
  if (!Array.isArray(values) || values.length !== sampleCount || !values.every(Number.isFinite)) return null;
  const mean = values.reduce((a,b) => a+b, 0) / sampleCount;
  const centered = Float32Array.from(values, value => value - mean);
  const norm = Math.sqrt(centered.reduce((sum,v) => sum + v*v, 0));
  return norm > 8 * Math.sqrt(sampleCount) ? centered.map(v => v / norm) : null;
}

export function captureLandmark(frame) {
  if (!frame || Math.min(frame.w,frame.h) < side * 2) return null;
  const {pixels,w,h} = frame;
  const values = [];
  const center = Math.round(h / 2) * w + Math.round(w / 2);
  for (let y = -radius; y <= radius; y++) {
    for (let x = -radius; x <= radius; x++) values.push(pixels[center + y*w + x]);
  }
  const template = prepareLandmark(values);
  if (!template) return null;
  // Reject a repeating pattern even at initial placement.
  const hit = locateLandmark(frame, template);
  return hit && Math.hypot((hit.x-.5)*w,(hit.y-.5)*h) < 2 ? values : null;
}

export function locateLandmark(frame, template, rotation = 0) {
  if (!frame || !template) return null;
  const { pixels, w, h } = frame;
  let best = null, runner = null;
  const cos = Math.cos(rotation), sin = Math.sin(rotation);
  function score(cx, cy, offsets) {
    let dot = 0, sum = 0, sum2 = 0;
    const center = cy * w + cx;
    for (let k = 0; k < sampleCount; k++) {
      const value = pixels[center + offsets[k]];
      dot += value * template[k]; sum += value; sum2 += value * value;
    }
    return dot / Math.sqrt(Math.max(1, sum2 - sum*sum/sampleCount));
  }
  // Coarse search keeps just the strongest separated candidates for full-resolution refinement.
  for (const scale of [1, .8, 1.25]) {
    const offsets = new Int32Array(sampleCount);
    let k = 0;
    for (let y = -radius; y <= radius; y++) {
      for (let x = -radius; x <= radius; x++) offsets[k++] = Math.round((y*cos+x*sin)*scale)*w + Math.round((x*cos-y*sin)*scale);
    }
    const border = Math.ceil(radius*scale*(Math.abs(sin)+Math.abs(cos))) + 1;
    const peaks = [{x: Math.round(w/2), y: Math.round(h/2), s: score(Math.round(w/2),Math.round(h/2),offsets)}];
    for (let y = border; y < h-border; y += 2) {
      for (let x = border; x < w-border; x += 2) {
        const s = score(x,y,offsets);
        if (s < .32 || (peaks.length === 5 && s <= peaks[4].s)) continue;
        const near = peaks.findIndex(p => Math.abs(p.x-x)<5 && Math.abs(p.y-y)<5);
        if (near >= 0 && s <= peaks[near].s) continue;
        if (near >= 0) peaks.splice(near,1);
        peaks.push({x,y,s});
        peaks.sort((a,b) => b.s-a.s);
        if (peaks.length > 5) peaks.pop();
      }
    }
    for (const peak of peaks) {
      let hit = peak;
      for (let y = peak.y-1; y <= peak.y+1; y++) {
        for (let x = peak.x-1; x <= peak.x+1; x++) {
          const s = score(x,y,offsets);
          if (s > hit.s) hit = {x,y,s};
        }
      }
      if (best && Math.hypot(best.x-hit.x,best.y-hit.y) < 5) {
        if (hit.s > best.s) best = hit;
      } else if (!best || hit.s > best.s) {
        runner = best; best = hit;
      } else if (!runner || hit.s > runner.s) runner = hit;
    }
  }
  if (!best || best.s < .82 || best.s - (runner?.s ?? 0) < .055) return null;
  return { x: best.x/w, y: best.y/h };
}
