'use strict';

const defaultMap={
  tiles:'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  attribution:'© OpenStreetMap contributors',
  attributionUrl:'https://www.openstreetmap.org/copyright',
};

function loadMapConfig(env=process.env) {
  const tiles=env.MAP_TILE_URL?.trim();
  if(!tiles)return {...defaultMap,origin:new URL(defaultMap.tiles).origin};
  const attribution=env.MAP_TILE_CREDIT?.trim();
  let origin,attributionUrl;
  try {
    if(!['{z}','{x}','{y}'].every(key=>tiles.includes(key)))throw new Error();
    const tileUrl=new URL(tiles.replace(/\{[zxy]\}/g,'0'));
    const creditUrl=new URL(env.MAP_TILE_CREDIT_URL);
    if(!attribution||tileUrl.protocol!=='https:'||creditUrl.protocol!=='https:'||tileUrl.username||tileUrl.password)throw new Error();
    origin=tileUrl.origin;
    attributionUrl=creditUrl.href;
  }catch{throw new Error('Проверьте MAP_TILE_URL, MAP_TILE_CREDIT и MAP_TILE_CREDIT_URL');}
  return {tiles,attribution,attributionUrl,origin};
}

module.exports=loadMapConfig();
