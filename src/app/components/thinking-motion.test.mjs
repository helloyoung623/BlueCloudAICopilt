import {test} from 'node:test';
import assert from 'node:assert/strict';
import {THINKING_FPS,THINKING_FRAMES,THINKING_STROKE_WIDTH,thinkingPathAt} from './thinking-motion.mjs';
test('用户动效保持57帧/30fps、原笔画及240采样点并循环',()=>{
  assert.equal(THINKING_FRAMES,57);
  assert.equal(THINKING_FPS,30);
  assert.equal(THINKING_STROKE_WIDTH,5.6);
  const a=thinkingPathAt(0), b=thinkingPathAt(500), c=thinkingPathAt(517);
  assert.match(a,/^M.+Z$/);
  assert.equal(a.split('L').length,240);
  assert.notEqual(a,b); assert.notEqual(b,c);
  assert.equal(a,thinkingPathAt(1900));
});
