const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { lz4Block } = require('../dist/mgu-hmi-pictures/js/lz4.js');
const {
  readAssetIndex,
} = require('../dist/mgu-hmi-pictures/js/gid-pictures.js');
const {
  referencedPackFolders,
} = require('../dist/mgu-hmi-pictures/js/widget-references.js');

test('lz4 decodes literals and a repeated match', () => {
  assert.deepEqual(
    lz4Block(Buffer.from([0x40, 0x41, 0x42, 0x43, 0x44]), 0, 5, 4),
    Buffer.from('ABCD')
  );
  assert.deepEqual(
    lz4Block(Buffer.from([0x11, 0x61, 0x01, 0x00]), 0, 4, 6),
    Buffer.from('aaaaaa')
  );
});

test('lz4 refuses malformed blocks', () => {
  assert.throws(
    () => lz4Block(Buffer.from([0x20, 0x41, 0x42]), 0, 3, 1),
    /literals/
  );
  assert.throws(
    () => lz4Block(Buffer.from([0x10, 0x61, 0x02, 0x00]), 0, 4, 5),
    /match points/
  );
});

test('asset index maps names and numbers and skips escaping paths', () => {
  const text = [
    'resourcebundle {',
    ' contextresource { type: image file: "bmw/id7/assetDB/foo/widget.pbw"',
    '  gid { id: "MYV_Test" numericId: 5195 }',
    ' }',
    '}',
    'resourcebundle {',
    ' contextresource { type: image file: "../outside/widget.pbw"',
    '  gid { id: "BAD" numericId: 1 }',
    ' }',
    '}',
  ].join('\n');
  const index = readAssetIndex(text);

  assert.deepEqual(index.byName.get('GID_MYV_TEST'), ['bmw/id7/assetDB/foo']);
  assert.deepEqual(index.byNumber.get(0x50000000 + 5195), [
    'bmw/id7/assetDB/foo',
  ]);
  assert.equal(index.byName.has('GID_BAD'), false);
});

test('pictures follow a pack folder tied only by name', () => {
  const dataDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'idrive7-pictures-test-')
  );

  try {
    const appFolder = 'EEW/baukasten/id7_battery';
    const packFolder =
      'EEW/baukasten/widgetasset/deliveries/Battery/id7_battery';
    fs.mkdirSync(path.join(dataDir, appFolder), { recursive: true });
    fs.mkdirSync(path.join(dataDir, packFolder), { recursive: true });
    fs.writeFileSync(path.join(dataDir, packFolder, 'bitmaps.res'), '');

    assert.deepEqual(referencedPackFolders(dataDir, appFolder), [packFolder]);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
