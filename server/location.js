'use strict';

function readPoint(lat,lng) {
  const absent=value=>value===undefined||value===null||(typeof value==='string'&&!value.trim());
  if(absent(lat)&&absent(lng))return null;
  const parse=(value,limit)=>{
    const text=typeof value==='number'?String(value):typeof value==='string'?value.trim().replace(',','.'):'';
    const number=Number(text);
    if((typeof value!=='number'&&!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text))||!Number.isFinite(number)||Math.abs(number)>limit)
      throw new RangeError('Укажите обе координаты: широта от −90 до 90, долгота от −180 до 180');
    return Math.round(number*1e6)/1e6;
  };
  return {lat:parse(lat,90),lng:parse(lng,180)};
}

function propertyLocation(input,previous={}) {
  const text=(value,max,label)=>{
    if(value!=null&&typeof value!=='string')throw new RangeError(`Проверьте поле «${label}»`);
    const valueClean=(value||'').trim().replace(/\s+/g,' ');
    if(valueClean.length>max)throw new RangeError(`Поле «${label}» должно содержать до ${max} символов`);
    return valueClean||null;
  };
  const district=text(input.district===undefined?previous.district:input.district,100,'Район');
  const type=text(input.type===undefined?previous.property_type:input.type,60,'Тип объекта')||'Квартира';
  if(input.lat===undefined&&input.lng===undefined) {
    return {district,type,lat:previous.lat??null,lng:previous.lng??null,source:previous.location_source||'unverified'};
  }
  const point=readPoint(input.lat,input.lng);
  return {district,type,lat:point?.lat??null,lng:point?.lng??null,source:point?'manual':'unverified'};
}

module.exports = {readPoint,propertyLocation};
