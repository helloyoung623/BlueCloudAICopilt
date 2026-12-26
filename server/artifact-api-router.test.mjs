import {test} from 'node:test';import assert from 'node:assert/strict';import {createArtifactApiRouter} from './artifact-api-router.mjs';
test('Artifact rewrite supports direct path, URL marker and Vercel parsed query without changing methods/body/headers',async()=>{
 const seen=[],router=createArtifactApiRouter({reports:async req=>seen.push(['reports',req]),workbenches:async req=>seen.push(['workbenches',req])});
 for(const [req,target,url] of [
 [{url:'/api/generated-reports?id=file',method:'DELETE'},'reports','/api/generated-reports?id=file'],
 [{url:'/api/workbenches?id=artifact-x',method:'DELETE'},'workbenches','/api/workbenches?id=artifact-x'],
 [{url:'/api/generated-reports?__bluecloud_workbenches=1&after=artifact-x',method:'GET'},'workbenches','/api/workbenches?after=artifact-x'],
 [{url:'/api/generated-reports',query:{__bluecloud_workbenches:'1',id:'artifact-x'},method:'PUT',body:{payload:true}},'workbenches','/api/workbenches?id=artifact-x']]){
 const method=req.method,body=req.body;req.headers={authorization:'Bearer signed'};await router(req,{});const [kind,actual]=seen.at(-1);assert.equal(kind,target);assert.equal(actual.url,url);assert.equal(actual.method,method);assert.deepEqual(actual.body,body);assert.equal(actual.headers.authorization,'Bearer signed');}
});
