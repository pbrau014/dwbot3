import test from 'node:test';
import assert from 'node:assert/strict';
import { renderAdminAppealCases } from '../src/ui/admin-appeal-cases-view.js';

class Element {
  constructor(tagName){this.tagName=tagName;this.children=[];this.listeners=new Map();this.attributes=new Map();this.value='';}
  append(...nodes){this.children.push(...nodes);}
  add(node){this.append(node);}
  replaceChildren(...nodes){this.children=nodes;}
  setAttribute(name,value){this.attributes.set(name,value);}
  addEventListener(name,callback){this.listeners.set(name,callback);}
  find(predicate){if(predicate(this))return this;for(const child of this.children){const match=child.find?.(predicate);if(match)return match;}return null;}
}

test('admin appeal implementation loads eligible pairs and posts only the deliberately selected pair',async()=>{
  const target=new Element('div'),calls=[];
  const document={createElement:name=>new Element(name),createTextNode:text=>({textContent:text})};
  renderAdminAppealCases(target,[{appealId:'apl_'+'a'.repeat(32),status:'upheld'}],{document,requestJson:async(url,options)=>{
    calls.push({url,options});return options?.method==='POST'?{}:{items:[{correctionId:'correction-1',scoreResultId:'score-1',fieldName:'damage',correctedAt:'2026-11-15T20:00:00.000Z',calculatedAt:'2026-11-15T20:01:00.000Z'}]};
  }});
  const form=target.find(node=>node.tagName==='form');
  const outcome=target.find(node=>node.attributes?.get('aria-label')==='Appeal implementation outcome');outcome.value='corrected_score';
  const reason=target.find(node=>node.attributes?.get('aria-label')==='Appeal implementation reason');reason.value='Corrected and recalculated.';
  await form.listeners.get('submit')({preventDefault(){}});
  assert.equal(calls.length,0,'empty selection must not silently select the first pair');
  const load=target.find(node=>node.textContent==='Load or refresh eligible saved results');await load.listeners.get('click')();
  const selection=target.find(node=>node.attributes?.get('aria-label')==='Saved correction and recalculation');
  assert.equal(selection.children.length,2);
  selection.value='0';await form.listeners.get('submit')({preventDefault(){}});
  assert.equal(calls.length,2);
  assert.equal(calls[0].options,undefined);
  assert.deepEqual(JSON.parse(calls[1].options.body),{outcome:'corrected_score',reason:reason.value,correctionId:'correction-1',scoreResultId:'score-1'});
  outcome.value='non_score';await outcome.listeners.get('change')();
  assert.equal(selection.disabled,true);
  await form.listeners.get('submit')({preventDefault(){}});
  assert.deepEqual(JSON.parse(calls[2].options.body),{outcome:'non_score',reason:reason.value,correctionId:null,scoreResultId:null});
});
