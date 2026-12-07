// Coordinates from Leaflet and browser geolocation are latitude/longitude.
export function makeMap(container, onPick, onTileError) {
  const map = L.map(container, {maxZoom:21, minZoom:2, zoomControl:true});
  const streets = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxNativeZoom:19, maxZoom:21,
    attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  });
  streets.on("tileerror", () => onTileError(true));
  streets.on("loading", () => onTileError(false));
  L.control.scale({imperial:false}).addTo(map);
  const point = L.circleMarker([0,0],{radius:7,weight:3,color:"#fff",fillColor:"#097dc4",fillOpacity:1,interactive:false});
  const accuracy = L.circle([0,0],{radius:1,weight:1,color:"#147fb3",fillOpacity:.12,interactive:false});
  const pin = L.marker([0,0],{interactive:false,keyboard:false,icon:L.divIcon({
    className:"",html:'<div class="target-pin"></div>',iconSize:[14,14],iconAnchor:[7,7]})});
  const line = L.polyline([],{weight:2,color:"#1e4c30",dashArray:"6 6",interactive:false});
  map.on("click",e => {
    const {lat,lng} = e.latlng.wrap();
    onPick({lat,lon:lng,accuracy:0});
  });
  const coords = p => [p.lat,p.lon];
  function layer(item, visible) {
    if (visible && !map.hasLayer(item)) item.addTo(map);
    if (!visible && map.hasLayer(item)) item.remove();
  }
  return {
    open(center, useStreets) {
      map.invalidateSize();
      if (!useStreets) { streets.remove(); onTileError(false); }
      if (center) map.setView(coords(center),18,{animate:false});
      else map.setView([20,0],2,{animate:false});
      if (useStreets && !map.hasLayer(streets)) streets.addTo(map);
    },
    center(p) { map.setView(coords(p),Math.max(18,map.getZoom()),{animate:false}); },
    paint(observer,target) {
      if (observer) {
        point.setLatLng(coords(observer));
        accuracy.setLatLng(coords(observer)).setRadius(observer.accuracy);
      }
      if (target) pin.setLatLng(coords(target));
      if (observer && target) line.setLatLngs([coords(observer),coords(target)]);
      layer(accuracy,observer && observer.accuracy>0);
      layer(line,observer && target);
      layer(point,observer);
      layer(pin,target);
    }
  };
}

