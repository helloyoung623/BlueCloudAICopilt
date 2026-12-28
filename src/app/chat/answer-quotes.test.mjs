import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visibleQuoteCount, validAnswerQuotes, withAnswerQuotes } from './answer-quotes.mjs';
const quote = { id: 'q1', sourceMessageId: 'ai:2', text: ' 选择的文字\n仅此片段 ' };
test('引用单排：精确计算236px阈值和加N额外宽度', () => {
  assert.equal(visibleQuoteCount(1, 100), 1);
  assert.equal(visibleQuoteCount(3, 724), 3);
  assert.equal(visibleQuoteCount(3, 723), 2);
  assert.equal(visibleQuoteCount(4, 764), 3);
  assert.equal(visibleQuoteCount(4, 774), 3);
  assert.equal(visibleQuoteCount(4, 768), 3);
  assert.equal(visibleQuoteCount(4, 764), 3);
  assert.equal(visibleQuoteCount(4, 763), 2);
  assert.equal(visibleQuoteCount(4, 763), 2);
  assert.equal(visibleQuoteCount(4, 520), 2);
  assert.equal(visibleQuoteCount(4, 519), 1);
});
test('只追加选区原文及来源，消息显示和历史原文不变', () => {
  const messages = [{role:'user', content:'旧问题'}, {role:'assistant', content:'前文 选择的文字 后文'}, {role:'user', content:'解释'}];
  const prompt = withAnswerQuotes(messages, [quote]);
  assert.deepEqual(prompt.slice(0,2),messages.slice(0,2));
  assert.deepEqual(JSON.parse(prompt[2].content.split('\n').at(-1)),[{sourceMessageId:quote.sourceMessageId,text:quote.text}]);
  assert.equal(messages[2].content,'解释');
  assert.equal(validAnswerQuotes([quote]),true);
  assert.equal(validAnswerQuotes([quote,quote]),false);
  assert.equal(validAnswerQuotes([{...quote,text:' '}]),false);
  assert.equal(validAnswerQuotes([{...quote,text:'a'.repeat(20001)}]),false);
});
