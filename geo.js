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
