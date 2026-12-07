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

function normalizePatch(values) {
  if (!Array.isArray(values) || values.length !== sampleCount || !values.every(Number.isFinite)) return null;
  const mean = values.reduce((a,b) => a+b, 0) / sampleCount;
  const centered = Float32Array.from(values, value => value - mean);
  const norm = Math.sqrt(centered.reduce((sum,v) => sum + v*v, 0));
  return norm > 8 * Math.sqrt(sampleCount) ? centered.map(v => v / norm) : null;
}

function matchPatch(frame, template, rotation = 0, window = null) {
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
  for (const scale of (window ? [window.scale] : [1, .8, 1.25])) {
    const offsets = new Int32Array(sampleCount);
    let k = 0;
    for (let y = -radius; y <= radius; y++) {
      for (let x = -radius; x <= radius; x++) offsets[k++] = Math.round((y*cos+x*sin)*scale)*w + Math.round((x*cos-y*sin)*scale);
    }
    const border = Math.ceil(radius*scale*(Math.abs(sin)+Math.abs(cos))) + 1;
    const peaks = window ? [] : [{x: Math.round(w/2), y: Math.round(h/2), s: score(Math.round(w/2),Math.round(h/2),offsets), scale}];
    const y0 = window ? Math.max(border,Math.round(window.y)-4) : border;
    const x0 = window ? Math.max(border,Math.round(window.x)-4) : border;
    const y1 = window ? Math.min(h-border,Math.round(window.y)+5) : h-border;
    const x1 = window ? Math.min(w-border,Math.round(window.x)+5) : w-border;
    for (let y = y0; y < y1; y += 2) {
      for (let x = x0; x < x1; x += 2) {
        const s = score(x,y,offsets);
        if (s < .32 || (peaks.length === 5 && s <= peaks[4].s)) continue;
        const near = peaks.findIndex(p => Math.abs(p.x-x)<5 && Math.abs(p.y-y)<5);
        if (near >= 0 && s <= peaks[near].s) continue;
        if (near >= 0) peaks.splice(near,1);
        peaks.push({x,y,s,scale});
        peaks.sort((a,b) => b.s-a.s);
        if (peaks.length > 5) peaks.pop();
      }
    }
    for (const peak of peaks) {
      let hit = peak;
      for (let y = peak.y-1; y <= peak.y+1; y++) {
        for (let x = peak.x-1; x <= peak.x+1; x++) {
          const s = score(x,y,offsets);
          if (s > hit.s) hit = {x,y,s,scale};
        }
      }
      if (best && Math.hypot(best.x-hit.x,best.y-hit.y) < 5) {
        if (hit.s > best.s) best = hit;
      } else if (!best || hit.s > best.s) {
        runner = best; best = hit;
      } else if (!runner || hit.s > runner.s) runner = hit;
    }
  }
  if (!best || best.s < .73 || best.s - (runner?.s ?? 0) < .035) return null;
  return best;
}

export function prepareLandmark(record) {
  if (record?.version !== 2 || !Array.isArray(record.parts) || record.parts.length < 3 || record.parts.length > 5) return null;
  if (!Array.isArray(record.context) || record.context.length!==81 || !record.context.every(Number.isFinite)) return null;
  if (!record.parts.every(part => part && typeof part === "object")) return null;
  const parts = record.parts.map(({x,y,values}) => ({x,y,patch:normalizePatch(values)}));
  return parts.every(p => Number.isFinite(p.x) && Number.isFinite(p.y) && p.patch) ? {parts,context:record.context} : null;
}

function localMean(frame,x,y) {
  const at=Math.round(y)*frame.w+Math.round(x), p=frame.pixels,w=frame.w;
  return (p[at]*4+p[at-1]+p[at+1]+p[at-w]+p[at+w])/8;
}

function samplePatch(frame, x, y) {
  const {pixels,w} = frame;
  const values = [];
  let xx=0, yy=0, xy=0;
  for (let j=-radius; j<=radius; j++) {
    for (let i=-radius; i<=radius; i++) {
      const at=(y+j)*w+x+i;
      values.push(pixels[at]);
      const dx=pixels[at+1]-pixels[at-1], dy=pixels[at+w]-pixels[at-w];
      xx+=dx*dx; yy+=dy*dy; xy+=dx*dy;
    }
  }
  return {values, corner:(xx*yy-xy*xy)/Math.max(1,xx+yy)};
}

export function captureLandmark(frame) {
  if (!frame || Math.min(frame.w,frame.h)<52) return null;
  const cx=Math.round(frame.w/2),cy=Math.round(frame.h/2);
  const parts=[];
  const center=samplePatch(frame,cx,cy);
  if (normalizePatch(center.values)) parts.push({x:0,y:0,values:center.values});
  for (const sx of [-1,1]) for (const sy of [-1,1]) {
    let best=null;
    for (const dx of [7,12,17]) for (const dy of [7,12,17]) {
      const x=sx*dx,y=sy*dy;
      const candidate=samplePatch(frame,cx+x,cy+y);
      if ((!best || candidate.corner>best.corner) && candidate.corner>1500 && normalizePatch(candidate.values))
        best={...candidate,x,y};
    }
    if (best) parts.push({x:best.x,y:best.y,values:best.values});
  }
  const context=[];
  for (let y=-20;y<=20;y+=5) for (let x=-20;x<=20;x+=5) context.push(Math.round(localMean(frame,cx+x,cy+y)));
  const record={version:2,parts,context};
  const hit=locateLandmark(frame,prepareLandmark(record));
  return hit && Math.hypot(hit.x*frame.w-cx,hit.y*frame.h-cy)<2 ? record : null;
}

function estimateCenter(matches) {
  // A triangle around the saved crosshair determines its new image position
  // under a local affine warp. A single matching corner cannot determine it.
  let best=null;
  for (let i=0;i<matches.length;i++) for (let j=0;j<i;j++) for (let k=0;k<j;k++) {
    const a=matches[i], b=matches[j], c=matches[k];
    const bx=b.x-a.x,by=b.y-a.y,cx=c.x-a.x,cy=c.y-a.y;
    const det=bx*cy-by*cx;
    if (Math.abs(det)<90) continue;
    const u=(-a.x*cy+a.y*cx)/det,v=(-bx*a.y+by*a.x)/det;
    if (Math.min(u,v,1-u-v)<-.2) continue;
    const x=a.hit.x+u*(b.hit.x-a.hit.x)+v*(c.hit.x-a.hit.x);
    const y=a.hit.y+u*(b.hit.y-a.hit.y)+v*(c.hit.y-a.hit.y);
    const score=Math.min(a.hit.s,b.hit.s,c.hit.s);
    if (!best || score>best.score) {
      const ex=b.hit.x-a.hit.x,ey=b.hit.y-a.hit.y,fx=c.hit.x-a.hit.x,fy=c.hit.y-a.hit.y;
      best={x,y,score,xx:(ex*cy-fx*by)/det,xy:(fx*bx-ex*cx)/det,
        yx:(ey*cy-fy*by)/det,yy:(fy*bx-ey*cx)/det};
    }
  }
  return best;
}

function sceneScore(frame, warp, reference) {
  let a=0,b=0,aa=0,bb=0,ab=0,n=0,k=0;
  for (let y=-20;y<=20;y+=5) for (let x=-20;x<=20;x+=5) {
    const sx=warp.x+warp.xx*x+warp.xy*y,sy=warp.y+warp.yx*x+warp.yy*y;
    const ref=reference[k++];
    if (sx<2 || sy<2 || sx>=frame.w-2 || sy>=frame.h-2) continue;
    const now=localMean(frame,sx,sy);
    a+=ref; b+=now; aa+=ref*ref; bb+=now*now; ab+=ref*now; n++;
  }
  const denom=Math.sqrt(Math.max(0,(n*aa-a*a)*(n*bb-b*b)));
  return n>=45 && denom>0 ? (n*ab-a*b)/denom : -1;
}

function interpolated(frame, x, y) {
  const left = Math.floor(x), top = Math.floor(y);
  const at = top * frame.w + left, rx = x-left, ry = y-top;
  const p = frame.pixels, below = at + frame.w;
  return (1-ry)*((1-rx)*p[at]+rx*p[at+1]) + ry*((1-rx)*p[below]+rx*p[below+1]);
}

// The fit uses the wider neighbourhood; acceptance also tests the original
// high-frequency patches after applying the fitted warp to their sample grid.
function supportedWarp(frame, landmark, warp) {
  const det = warp.xx*warp.yy - warp.xy*warp.yx;
  if (det < .22 || det > 3.6 || sceneScore(frame,warp,landmark.context) < .83) return false;
  const matches = [];
  for (const part of landmark.parts) {
    const cx = warp.x + warp.xx*part.x + warp.xy*part.y;
    const cy = warp.y + warp.yx*part.x + warp.yy*part.y;
    const marginX = radius*(Math.abs(warp.xx)+Math.abs(warp.xy));
    const marginY = radius*(Math.abs(warp.yx)+Math.abs(warp.yy));
    if (cx-marginX<0 || cy-marginY<0 || cx+marginX>=frame.w-1 || cy+marginY>=frame.h-1) continue;
    let k=0, dot=0, sum=0, squares=0;
    for (let y=-radius; y<=radius; y++) for (let x=-radius; x<=radius; x++) {
      const v = interpolated(frame,cx+warp.xx*x+warp.xy*y,cy+warp.yx*x+warp.yy*y);
      dot += v*part.patch[k++];
      sum += v;
      squares += v*v;
    }
    const score = dot/Math.sqrt(Math.max(1,squares-sum*sum/sampleCount));
    if (score >= .74) matches.push({...part,hit:{x:cx,y:cy,s:score}});
  }
  return !!estimateCenter(matches);
}

function refineWarp(frame, reference, initial) {
  const warp = {...initial};
  let best = sceneScore(frame,warp,reference);
  for (const step of [2,1,.5]) {
    for (let iteration=0; iteration<3; iteration++) {
      const previous = best;
      for (const key of ["x","y","xx","xy","yx","yy"]) {
        const original = warp[key];
        const delta = key.length===1 ? step : step/15;
        let value = original;
        for (const sign of [-1,1]) {
          warp[key] = original + sign*delta;
          const score = sceneScore(frame,warp,reference);
          if (score > best) { best = score; value = warp[key]; }
        }
        warp[key] = value;
      }
      if (best === previous) break;
    }
  }
  return warp;
}

function seedWarp(seed, hit, rotation, scale) {
  const xx=Math.cos(rotation)*scale, yx=Math.sin(rotation)*scale;
  return {x:hit.x-xx*seed.x+yx*seed.y, y:hit.y-yx*seed.x-xx*seed.y,
    xx,xy:-yx,yx,yy:xx};
}

function position(frame, warp) {
  return {x:warp.x/frame.w, y:warp.y/frame.h, warp};
}

export function locateLandmark(frame, landmark, rotation=0, prior=null) {
  if (!frame || !landmark) return null;
  const {parts,context}=landmark;
  const cos=Math.cos(rotation),sin=Math.sin(rotation);
  if (prior) {
    let best = null, bestScore = .48;
    for (let dy=-6; dy<=6; dy+=3) for (let dx=-6; dx<=6; dx+=3) {
      const warp={...prior,x:prior.x+dx,y:prior.y+dy};
      const score=sceneScore(frame,warp,context);
      if (score>bestScore) { bestScore=score; best=warp; }
    }
    if (best) {
      const fit=refineWarp(frame,context,best);
      if (supportedWarp(frame,landmark,fit)) return position(frame,fit);
    }
  }
  const candidates=[];
  for (const seed of parts) {
    const hit=matchPatch(frame,seed.patch,rotation);
    if (!hit) continue;
    const matches=[{...seed,hit}];
    for (const other of parts) {
      if (other===seed) continue;
      const dx=other.x-seed.x,dy=other.y-seed.y;
      const area={x:hit.x+(cos*dx-sin*dy)*hit.scale,y:hit.y+(sin*dx+cos*dy)*hit.scale,scale:hit.scale};
      const near=matchPatch(frame,other.patch,rotation,area);
      if (near) matches.push({...other,hit:near});
    }
    const center=estimateCenter(matches);
    if (center && sceneScore(frame,center,context)>=.73) {
      const fit=refineWarp(frame,context,center);
      return position(frame,supportedWarp(frame,landmark,fit) ? fit : center);
    }
    let best=null, bestScore=.40;
    for (const offset of [0,-.3,.3]) for (const factor of [1,.8,1.25]) {
      const warp=seedWarp(seed,hit,rotation+offset,hit.scale*factor);
      const score=sceneScore(frame,warp,context);
      if (score>bestScore) { bestScore=score; best=warp; }
    }
    if (best) candidates.push({warp:best,score:bestScore});
  }
  for (const candidate of candidates.sort((a,b)=>b.score-a.score)) {
    const fit=refineWarp(frame,context,candidate.warp);
    if (supportedWarp(frame,landmark,fit)) return position(frame,fit);
  }
  return null;
}

// Short searches always compare with the saved reference. Periodic full
// searches and gaps in observation break continuity with the previous pose.
export function createTracker(landmark) {
  let lastHit = null, previousTime = -Infinity, previousRotation = 0, lastGlobal = -Infinity;
  return (frame,rotation,time) => {
    const nearby = lastHit && time-previousTime < 180 && time-lastGlobal < 500 &&
      Math.abs(rotation-previousRotation) < .15;
    if (!nearby) lastGlobal = time;
    lastHit = locateLandmark(frame,landmark,rotation,nearby ? lastHit.warp : null);
    previousTime = time;
    previousRotation = rotation;
    return lastHit ? {x:lastHit.x,y:lastHit.y} : null;
  };
}
