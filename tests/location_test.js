'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {propertyLocation,readPoint}=require('../server/location');

test('unconfirmed old coordinates never become a map point during a metadata edit',()=>{
  const existing={district:null,property_type:'Офис',lat:55.32,lng:38.65,location_source:'demo'};
  assert.deepEqual(propertyLocation({district:'  Центральный  район '},existing),{
    district:'Центральный район',type:'Офис',lat:55.32,lng:38.65,source:'demo',
  });
  assert.equal(propertyLocation({lat:'',lng:''},existing).source,'unverified');
});

test('coordinates require both axes and preserve zero as a valid value',()=>{
  assert.deepEqual(readPoint('0','0'),{lat:0,lng:0});
  assert.equal(readPoint('',null),null);
  for(const [lat,lng] of [['',37],[91,37],[55,-181],[true,37],['1e2',37]])
    assert.throws(()=>readPoint(lat,lng),RangeError);
});

test('new objects have no fictional point when coordinates are omitted',()=>{
  assert.deepEqual(propertyLocation({type:'Дом'}),{district:null,type:'Дом',lat:null,lng:null,source:'unverified'});
});
