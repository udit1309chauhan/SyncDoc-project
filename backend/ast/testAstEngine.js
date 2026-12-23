const assert = require('assert');
const { mergeAST, getNodeText, diffAST } = require('./astEngine');

function p(blockId, text) {
  return {
    type: 'paragraph',
    attrs: { blockId },
    content: text ? [{ type: 'text', text }] : [],
  };
}

function doc(...blocks) {
  return { type: 'doc', content: blocks };
}

console.log('Running SyncDoc AST Conflict Resolution Engine tests...\n');

// Test 1: Non-conflicting edits on different paragraphs (auto-merge)
{
  const base = doc(p('b1', 'Hello World'), p('b2', 'Second paragraph'));
  const userAServer = doc(p('b1', 'Hello Students'), p('b2', 'Second paragraph'));
  const userBIncoming = doc(p('b1', 'Hello World'), p('b2', 'Welcome to SyncDoc'));

  const result = mergeAST(base, userAServer, userBIncoming);
  assert.strictEqual(result.hasConflict, false);
  assert.strictEqual(getNodeText(result.mergedDoc.content[0]), 'Hello Students');
  assert.strictEqual(getNodeText(result.mergedDoc.content[1]), 'Welcome to SyncDoc');
  console.log('PASS 1: Non-conflicting edits merged automatically');
}

// Test 2: Conflicting edits on the SAME paragraph (latest-wins policy)
{
  const base = doc(p('b1', 'Original text'));
  const userAServer = doc(p('b1', 'Version from User A'));
  const userBIncoming = doc(p('b1', 'Version from User B'));

  const result = mergeAST(base, userAServer, userBIncoming, 'latest-wins');
  assert.strictEqual(result.hasConflict, true);
  assert.strictEqual(result.conflicts.length, 1);
  assert.strictEqual(getNodeText(result.mergedDoc.content[0]), 'Version from User B');
  console.log('PASS 2: Conflict detected and resolved with latest-wins policy');
}

// Test 3: Conflicting edits resolved with server-wins policy
{
  const base = doc(p('b1', 'Original text'));
  const userAServer = doc(p('b1', 'Version from User A'));
  const userBIncoming = doc(p('b1', 'Version from User B'));

  const result = mergeAST(base, userAServer, userBIncoming, 'server-wins');
  assert.strictEqual(result.hasConflict, true);
  assert.strictEqual(getNodeText(result.mergedDoc.content[0]), 'Version from User A');
  console.log('PASS 3: Conflict detected and resolved with server-wins policy');
}

// Test 4: Conflicting edits resolved with keep-both policy
{
  const base = doc(p('b1', 'Original text'));
  const userAServer = doc(p('b1', 'Version from User A'));
  const userBIncoming = doc(p('b1', 'Version from User B'));

  const result = mergeAST(base, userAServer, userBIncoming, 'keep-both');
  assert.strictEqual(result.hasConflict, true);
  assert.strictEqual(result.mergedDoc.content.length, 2);
  assert.strictEqual(getNodeText(result.mergedDoc.content[0]), 'Version from User A');
  assert.strictEqual(getNodeText(result.mergedDoc.content[1]), 'Version from User B');
  console.log('PASS 4: Conflict detected and resolved with keep-both policy');
}

// Test 5: Both users add different new paragraphs concurrently
{
  const base = doc(p('b1', 'Intro'));
  const userAServer = doc(p('b1', 'Intro'), p('b2', 'Paragraph by A'));
  const userBIncoming = doc(p('b1', 'Intro'), p('b3', 'Paragraph by B'));

  const result = mergeAST(base, userAServer, userBIncoming);
  assert.strictEqual(result.hasConflict, false);
  assert.strictEqual(result.mergedDoc.content.length, 3);
  console.log('PASS 5: Concurrent paragraph additions preserved without conflict');
}

// Test 6: diffAST summary generation
{
  const oldD = doc(p('b1', 'One'), p('b2', 'Two'));
  const newD = doc(p('b1', 'One updated'), p('b2', 'Two'), p('b3', 'Three'));
  const diff = diffAST(oldD, newD);
  assert.strictEqual(diff.modified, 1);
  assert.strictEqual(diff.added, 1);
  assert.strictEqual(diff.removed, 0);
  console.log(`PASS 6: diffAST summary -> "${diff.summary}"`);
}

// Test 7: Delete vs Edit conflict preserves the edited block
{
  const base = doc(p('b1', 'Important'), p('b2', 'Footer'));
  const userAServer = doc(p('b1', 'Important edited by A'), p('b2', 'Footer'));
  const userBIncoming = doc(p('b2', 'Footer'));

  const result = mergeAST(base, userAServer, userBIncoming, 'latest-wins');
  assert.strictEqual(result.hasConflict, true);
  assert.strictEqual(result.mergedDoc.content.length, 2);
  assert.strictEqual(getNodeText(result.mergedDoc.content[0]), 'Important edited by A');
  console.log('PASS 7: Delete vs edit conflict detected and edit preserved');
}

console.log('\nAll AST engine tests passed!');
