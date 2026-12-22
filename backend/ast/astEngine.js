const crypto = require('crypto');

/**
 * Generate a short unique block ID for top-level AST nodes.
 */
function generateBlockId() {
  return `blk-${crypto.randomBytes(4).toString('hex')}`;
}

/**
 * Create a valid empty TipTap/ProseMirror AST document.
 */
function createEmptyDoc() {
  return {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        attrs: { blockId: generateBlockId() },
        content: [],
      },
    ],
  };
}

/**
 * Deep clone a plain JSON AST object so we never mutate originals.
 */
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * Ensure input is a valid AST document object with a content array.
 */
function normalizeDoc(doc) {
  if (!doc || typeof doc !== 'object' || doc.type !== 'doc' || !Array.isArray(doc.content)) {
    return createEmptyDoc();
  }

  const copy = clone(doc);
  if (copy.content.length === 0) {
    return createEmptyDoc();
  }
  return copy;
}

/**
 * Ensure every top-level block node has a unique blockId inside attrs.
 * This lets us match paragraphs/headings accurately even when blocks are inserted or deleted.
 */
function ensureBlockIds(doc) {
  const normalized = normalizeDoc(doc);
  const seenIds = new Set();

  normalized.content = normalized.content.map((node) => {
    const attrs = { ...(node.attrs || {}) };
    let blockId = attrs.blockId;

    if (!blockId || seenIds.has(blockId)) {
      blockId = generateBlockId();
    }

    seenIds.add(blockId);
    return {
      ...node,
      attrs: {
        ...attrs,
        blockId,
      },
    };
  });

  return normalized;
}

/**
 * Convert any object into a deterministic JSON string (sorted keys)
 * so we can safely compare two AST nodes regardless of key order.
 */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  const pairs = keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`);
  return `{${pairs.join(',')}}`;
}

/**
 * Compare two AST nodes for structural equality.
 */
function areNodesEqual(nodeA, nodeB) {
  if (!nodeA && !nodeB) return true;
  if (!nodeA || !nodeB) return false;
  return stableStringify(nodeA) === stableStringify(nodeB);
}

/**
 * Extract plain readable text from an AST node (for conflict logs and summaries).
 */
function getNodeText(node) {
  if (!node) return '';
  if (node.type === 'text') return node.text || '';
  if (!Array.isArray(node.content)) return '';
  return node.content.map(getNodeText).join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Compare two AST documents and return counts + a readable change summary.
 */
function diffAST(oldDoc, newDoc) {
  const oldNorm = normalizeDoc(oldDoc);
  const newNorm = normalizeDoc(newDoc);

  const oldMap = new Map();
  oldNorm.content.forEach((block, index) => {
    const key = block.attrs?.blockId || `idx-${index}`;
    oldMap.set(key, block);
  });

  const newMap = new Map();
  newNorm.content.forEach((block, index) => {
    const key = block.attrs?.blockId || `idx-${index}`;
    newMap.set(key, block);
  });

  let added = 0;
  let modified = 0;
  let removed = 0;

  for (const [key, newBlock] of newMap.entries()) {
    if (!oldMap.has(key)) {
      added += 1;
    } else if (!areNodesEqual(oldMap.get(key), newBlock)) {
      modified += 1;
    }
  }

  for (const key of oldMap.keys()) {
    if (!newMap.has(key)) {
      removed += 1;
    }
  }

  const parts = [];
  if (modified > 0) parts.push(`${modified} block${modified > 1 ? 's' : ''} modified`);
  if (added > 0) parts.push(`${added} block${added > 1 ? 's' : ''} added`);
  if (removed > 0) parts.push(`${removed} block${removed > 1 ? 's' : ''} removed`);

  return {
    added,
    modified,
    removed,
    hasChanges: added + modified + removed > 0,
    summary: parts.length > 0 ? parts.join(', ') : 'No structural changes',
  };
}

/**
 * Build a Map of blockId -> block for easy 3-way lookup.
 */
function buildBlockMap(doc) {
  const map = new Map();
  doc.content.forEach((block) => {
    map.set(block.attrs.blockId, block);
  });
  return map;
}

/**
 * 3-Way AST Merge Engine
 *
 * Compares:
 *   - baseDoc:     the document version the editing user started from
 *   - serverDoc:   the current latest version stored in MongoDB
 *   - incomingDoc: the new document version sent by the user
 *
 * Deterministic conflict policies:
 *   - 'latest-wins' (default): keeps the incoming edit when both users modify the same block differently
 *   - 'server-wins': keeps the existing server edit
 *   - 'keep-both': keeps both blocks in sequence so nothing is lost
 */
function mergeAST(baseDoc, serverDoc, incomingDoc, policy = 'latest-wins') {
  const base = ensureBlockIds(baseDoc);
  const server = ensureBlockIds(serverDoc);
  const incoming = ensureBlockIds(incomingDoc);

  // Fast path: if server and incoming are already identical, nothing to merge
  if (areNodesEqual(server, incoming)) {
    return {
      mergedDoc: server,
      conflicts: [],
      autoMergedCount: 0,
      hasConflict: false,
    };
  }

  const baseMap = buildBlockMap(base);
  const serverMap = buildBlockMap(server);
  const incomingMap = buildBlockMap(incoming);

  // Keep a deterministic order of all unique blockIds:
  // start with base order, insert new server blocks, then new incoming blocks.
  const orderedIds = [];
  const seen = new Set();
  const addId = (id) => {
    if (!seen.has(id)) {
      seen.add(id);
      orderedIds.push(id);
    }
  };

  // Use incoming order for blocks added by incoming relative to base/server
  server.content.forEach((b) => addId(b.attrs.blockId));
  incoming.content.forEach((b) => addId(b.attrs.blockId));
  base.content.forEach((b) => addId(b.attrs.blockId));

  const mergedBlocks = [];
  const conflicts = [];
  let autoMergedCount = 0;

  for (const blockId of orderedIds) {
    const baseBlock = baseMap.get(blockId) || null;
    const serverBlock = serverMap.get(blockId) || null;
    const incomingBlock = incomingMap.get(blockId) || null;

    const serverChanged = !areNodesEqual(baseBlock, serverBlock);
    const incomingChanged = !areNodesEqual(baseBlock, incomingBlock);

    // Case 1: Neither changed -> keep server block (if it exists)
    if (!serverChanged && !incomingChanged) {
      if (serverBlock) mergedBlocks.push(serverBlock);
      continue;
    }

    // Case 2: Only incoming user changed this block -> auto-merge incoming
    if (!serverChanged && incomingChanged) {
      if (incomingBlock) mergedBlocks.push(incomingBlock);
      autoMergedCount += 1;
      continue;
    }

    // Case 3: Only server (another user) changed this block -> keep server
    if (serverChanged && !incomingChanged) {
      if (serverBlock) mergedBlocks.push(serverBlock);
      autoMergedCount += 1;
      continue;
    }

    // Case 4: Both changed to the exact same result -> no conflict
    if (areNodesEqual(serverBlock, incomingBlock)) {
      if (serverBlock) mergedBlocks.push(serverBlock);
      continue;
    }

    // Case 5: Both users modified the same block differently -> CONFLICT!
    const resolution =
      policy === 'server-wins'
        ? 'Kept server version (server-wins policy)'
        : policy === 'keep-both'
          ? 'Kept both versions'
          : 'Kept latest edit (latest-wins policy)';

    conflicts.push({
      blockId,
      blockType: incomingBlock?.type || serverBlock?.type || baseBlock?.type || 'paragraph',
      baseText: getNodeText(baseBlock),
      serverText: getNodeText(serverBlock),
      incomingText: getNodeText(incomingBlock),
      resolution,
      reason:
        !incomingBlock && serverBlock
          ? 'One user deleted this block while another edited it'
          : !serverBlock && incomingBlock
            ? 'One user edited this block while another deleted it'
            : 'Both users edited the same block differently',
    });

    if (policy === 'server-wins') {
      if (serverBlock) mergedBlocks.push(serverBlock);
    } else if (policy === 'keep-both') {
      if (serverBlock) mergedBlocks.push(serverBlock);
      if (incomingBlock) {
        // Assign a fresh ID to the duplicate block so both remain editable independently
        mergedBlocks.push({
          ...incomingBlock,
          attrs: {
            ...(incomingBlock.attrs || {}),
            blockId: generateBlockId(),
          },
        });
      }
    } else {
      // Default deterministic policy: 'latest-wins'
      // If incoming deleted the block while server actively edited it, keep the edit to prevent data loss
      if (!incomingBlock && serverBlock) {
        mergedBlocks.push(serverBlock);
      } else if (incomingBlock) {
        mergedBlocks.push(incomingBlock);
      }
    }
  }

  // Never save an empty doc content array (TipTap requires at least one block)
  const mergedDoc =
    mergedBlocks.length > 0
      ? { type: 'doc', content: mergedBlocks }
      : createEmptyDoc();

  return {
    mergedDoc,
    conflicts,
    autoMergedCount,
    hasConflict: conflicts.length > 0,
  };
}

module.exports = {
  generateBlockId,
  createEmptyDoc,
  normalizeDoc,
  ensureBlockIds,
  areNodesEqual,
  getNodeText,
  diffAST,
  mergeAST,
};
