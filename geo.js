const rad = Math.PI / 180;
export function wrap(degrees) {
  return ((degrees + 540) % 360 + 360) % 360 - 180;
}
export function measure(from, to) {
  const a = from.lat * rad, b = to.lat * rad;
  const longitude = wrap(to.lon - from.lon) * rad;
  const h = Math.sin((b - a) / 2) ** 2 + Math.cos(a) * Math.cos(b) * Math.sin(longitude / 2) ** 2;
  const distance = 12742000 * Math.asin(Math.sqrt(Math.min(h, 1)));
  const bearing = Math.atan2(Math.sin(longitude) * Math.cos(b),
    Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(longitude)) / rad;
  return { distance, bearing: (bearing + 360) % 360 };
}
export function validPoint(p) {
  return p && Number.isFinite(p.lat) && Math.abs(p.lat) <= 90 &&
    Number.isFinite(p.lon) && Math.abs(p.lon) <= 180 &&
    Number.isFinite(p.accuracy) && p.accuracy >= 0;
}

export function pointAhead(point, heading, meters) {
  const arc = meters / 6371000, lat = point.lat * rad, angle = heading * rad;
  const nextLat = Math.asin(Math.sin(lat) * Math.cos(arc) + Math.cos(lat) * Math.sin(arc) * Math.cos(angle));
  const deltaLon = Math.atan2(Math.sin(angle) * Math.sin(arc) * Math.cos(lat), Math.cos(arc) - Math.sin(lat) * Math.sin(nextLat));
  return {lat: nextLat / rad, lon: wrap(point.lon + deltaLon / rad), accuracy: point.accuracy};
}

// Clip a vertical world-space segment against the camera frustum before
// dividing by depth. The base and the visible shaft can leave the view separately.
export function projectBeam(vector, yaw, elevation, roll, width, height) {
  const angle = wrap(vector.bearing-yaw)*rad;
  const forward = vector.distance*Math.cos(angle), right = vector.distance*Math.sin(angle);
  const pitch = elevation*rad, bank=roll*rad;
  const focal = Math.max(width,height)/(2*Math.tan(40*rad));
  function ray(altitude) {
    const down = forward*Math.sin(pitch)-altitude*Math.cos(pitch);
    return {x:right*Math.cos(bank)-down*Math.sin(bank), y:right*Math.sin(bank)+down*Math.cos(bank),
      z:forward*Math.cos(pitch)+altitude*Math.sin(pitch)};
  }
  const a=ray(-1.6), b=ray(100000);
  const halfX=width/(2*focal), halfY=height/(2*focal);
  const planes=p=>[p.z-.05,p.z*halfX+p.x,p.z*halfX-p.x,p.z*halfY+p.y,p.z*halfY-p.y];
  const start=planes(a), end=planes(b);
  let low=0, high=1;
  for(let i=0;i<start.length;i++){
    if(start[i]<0 && end[i]<0) return null;
    if(start[i]<0) low=Math.max(low,start[i]/(start[i]-end[i]));
    if(end[i]<0) high=Math.min(high,start[i]/(start[i]-end[i]));
  }
  if(low>=high) return null;
  function pixel(t) {
    const scale=focal/(a.z+t*(b.z-a.z));
    return {x:(a.x+t*(b.x-a.x))*scale,y:(a.y+t*(b.y-a.y))*scale};
  }
  const from=pixel(low), to=pixel(high);
  const dx=to.x-from.x, dy=to.y-from.y;
  return {x:from.x,y:from.y,length:Math.hypot(dx,dy),angle:Math.atan2(dx,-dy)/rad,baseVisible:low===0};
}
