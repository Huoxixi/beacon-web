// Stylized field illustration on the welcome screen. Live mode uses the camera.
export function drawTerrain(canvas) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  if (canvas.dataset.drawn && canvas.width === Math.round(w * ratio) && canvas.height === Math.round(h * ratio)) return;
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  canvas.dataset.drawn = "1";
  ctx.scale(ratio, ratio);
  const x0 = w * .66, y0 = h * .46;
  const glow = ctx.createRadialGradient(x0, y0, 0, x0, y0, w * .62);
  glow.addColorStop(0, "#455835");
  glow.addColorStop(.4, "#263528");
  glow.addColorStop(1, "#101613");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 75; i++) {
    const x = ((i * 487) % 997) / 997 * w;
    const y = ((i * 191) % 691) / 691 * h * .44;
    ctx.fillStyle = i % 5 ? "#d9e7bf36" : "#d9e7bf90";
    ctx.fillRect(x, y, 1, 1);
  }
  for (let row = 0; row < 58; row++) {
    const depth = row / 57;
    const baseline = h * (.40 + .48 * depth ** 1.55);
    ctx.beginPath();
    for (let x = -4; x <= w + 5; x += 4) {
      const u = x / w;
      const swell = Math.sin(u * 9 + depth * 4) * .52 + Math.sin(u * 17 - depth * 3) * .21;
      const y = baseline - h * .072 * swell * (1 - depth * .3);
      if (x === -4) ctx.moveTo(x,y); else ctx.lineTo(x,y);
    }
    ctx.strokeStyle = "rgba(186,212,146," + (.28 * (1 - depth) + .035) + ")";
    ctx.stroke();
  }
  const beam = ctx.createLinearGradient(x0 - 6,0,x0 + 6,0);
  beam.addColorStop(0,"#d1ff7c00");
  beam.addColorStop(.5,"#efffbc");
  beam.addColorStop(1,"#d1ff7c00");
  ctx.fillStyle = beam;
  ctx.fillRect(x0 - 6,0,12,y0 - 58);
  ctx.fillStyle = "#18251d";
  ctx.strokeStyle = "#c1df8b";
  ctx.fillRect(x0 - 64,y0 - 58,128,32);
  ctx.strokeRect(x0 - 64,y0 - 58,128,32);
  ctx.fillStyle = "#e4edcf";
  ctx.font = "12px monospace";
  ctx.textAlign = "center";
  ctx.fillText("X 0   Y 0   Z −2",x0,y0 - 38);
  const shade = ctx.createLinearGradient(0,h * .47,0,h);
  shade.addColorStop(0,"#10161300");
  shade.addColorStop(.8,"#101613f5");
  ctx.fillStyle = shade;
  ctx.fillRect(0,h * .47,w,h * .53);
}
