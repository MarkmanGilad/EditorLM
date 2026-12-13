'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const direct = require('../markdown-direction.cjs');

function item(type, attrs={}) {
  return {type, attrs, attrGet:key=>attrs[key], attrSet:(key,value)=>{attrs[key]=value;}};
}

function table(head, row, dir='auto') {
  const inline = text => ({type:'inline',children:[{type:'text',content:text}]});
  const header = item('th_open',{style:'text-align:center'});
  const body = item('td_open');
  const parts = ['table_open','thead_open','tr_open','tbody_open','tr_open'].map(type=>item(type,{dir:'auto'}));
  parts[0].attrs.dir=dir;
  const tokens = [parts[0],parts[1],parts[2],header,inline(head[0]),item('th_close'),item('th_open'),
    inline(head[1]),item('th_close'),item('tr_close'),item('thead_close'),parts[3],parts[4],body,inline(row[0]),
    item('td_close'),item('td_open'),inline(row[1]),item('td_close'),item('tr_close'),item('tbody_close'),item('table_close')];
  return {parts, tokens, header, body};
}

test('the built-in preview keeps the first logical Hebrew column on the right without reversing data', () => {
  const mixed = table(['ID','כמות'],['100','שניים']);
  const english = table(['Name','Count'],['שם','2']);
  const numeric = table(['1','2'],['אחת','two']);
  const explicit = table(['שם','כמות'],['אחת','two'],'ltr');
  const tokens = [item('paragraph_open'),...mixed.tokens,...english.tokens,...numeric.tokens,...explicit.tokens];
  const before = [...tokens];
  const content = tokens.map(t=>t.children?.[0].content);
  direct(tokens);
  for (const fixture of [mixed,numeric]) {
    for (const token of fixture.parts) assert.equal(token.attrs.dir, 'rtl');
    assert.equal(fixture.header.attrs.style,'text-align:center');
    assert.equal(fixture.body.attrs.dir,'auto');
    assert.match(fixture.parts[0].attrs.style,/margin-left:\s*auto/);
  }
  assert.equal(english.parts[0].attrs.dir,'ltr');
  assert.equal(explicit.parts[0].attrs.dir,'ltr');
  assert.deepEqual(tokens.map(t=>t.children?.[0].content),content);
  assert.ok(tokens.every((t,i)=>t===before[i]));
  assert.deepEqual(tokens[0].attrs,{});
});

test('direction follows visible labels and ignores prose, link targets and literal HTML', () => {
  const example = table(['Amount','USD'],['100','דולר']);
  example.tokens[4].children.unshift({type:'link_open',attrs:[['href','/מקור']]});
  const html = {type:'html_block',content:'<table dir="rtl"><tr><td>OK</td></tr></table>'};
  direct([html,...example.tokens]);
  assert.equal(example.parts[0].attrs.dir,'ltr');
  assert.equal(html.content,'<table dir="rtl"><tr><td>OK</td></tr></table>');
});
