import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cloudWorkbenchReferences, cloudWorkbenchReferenceKey } from './cloud-library-references.ts'
const message=(id,deleted=false,role='ai')=>({role,workbench:{artifactId:id,deleted}})
test('Only nondeleted exact artifact ids linked by the current account conversation are authorized',()=>{
 const history=[{id:1,title:'owned task',messages:[message('legitimate'),message('deleted',true),message('injected',false,'user'),{role:'ai',workbench:{name:'same name'}}]}]
 const refs=cloudWorkbenchReferences(history,null,[])
 assert.deepEqual([...refs.keys()],['legitimate'])
 assert.equal(refs.get('legitimate').conversationId,1)
 const localOrphans=['old-test-one','old-test-two','legitimate','deleted']
 assert.deepEqual(localOrphans.filter(id=>refs.has(id)),['legitimate'])
 assert.equal(cloudWorkbenchReferences([{id:1,title:'other user task',messages:[message('different-id')]}],null,[]).has('legitimate'),false)
})
test('Current active messages take precedence when a local workbench was deleted or newly generated',()=>{
 const history=[{id:1,title:'active',messages:[message('previous'),message('stale-deleted')]}]
 const refs=cloudWorkbenchReferences(history,1,[message('previous'),message('stale-deleted',true),message('new-output')])
 assert.deepEqual([...refs.keys()],['previous','new-output'])
 assert.equal(refs.get('new-output').messageIndex,2)
})

test("Streaming正文与历史引用对象改变不增加迁移触发；真实关联变化和删除会改变标志",()=>{
 const history=[{id:1,title:'task',messages:[message('a'),{role:'ai',text:'first'}]}];
 const key=cloudWorkbenchReferenceKey(cloudWorkbenchReferences(history,null,[]));
 assert.equal(cloudWorkbenchReferenceKey(cloudWorkbenchReferences([{...history[0],messages:[message('a'),{role:'ai',text:'second'}]}],null,[])),key);
 assert.notEqual(cloudWorkbenchReferenceKey(cloudWorkbenchReferences(history,1,[message('a',true)])),key);
 assert.notEqual(cloudWorkbenchReferenceKey(cloudWorkbenchReferences(history,1,[message('b')])),key);
});
