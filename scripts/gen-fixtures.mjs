// Generates deterministic .excalidraw fixtures for tests (run once; output is committed).
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../tests/fixtures');
mkdirSync(out, { recursive: true });

let seed = 1;
const rnd = () => (seed = (seed * 16807) % 2147483647);

function base(type, x, y, w, h, extra = {}) {
  return {
    id: `${type}-${x}-${y}`,
    type,
    x,
    y,
    width: w,
    height: h,
    angle: 0,
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    index: null,
    roundness: type === 'rectangle' ? { type: 3 } : null,
    seed: rnd(),
    version: 1,
    versionNonce: rnd(),
    isDeleted: false,
    boundElements: null,
    updated: 1761660000000,
    link: null,
    locked: false,
    ...extra,
  };
}

function text(x, y, str, fontFamily, extra = {}) {
  const lines = str.split('\n').length;
  return base('text', x, y, str.length * 11, 25 * lines, {
    text: str,
    fontSize: 20,
    fontFamily,
    textAlign: 'left',
    verticalAlign: 'top',
    containerId: null,
    originalText: str,
    autoResize: true,
    lineHeight: 1.25,
    ...extra,
  });
}

function doc(elements, extra = {}, files = {}) {
  // fractional indices so restore() does not need to renumber
  elements.forEach((el, i) => (el.index = `a${i.toString(36).padStart(2, '0')}`));
  return JSON.stringify(
    {
      type: 'excalidraw',
      version: 2,
      source: 'https://excalidraw.com',
      elements,
      appState: {
        gridSize: 20,
        gridStep: 5,
        gridModeEnabled: false,
        viewBackgroundColor: '#ffffff',
      },
      files,
      ...extra,
    },
    null,
    2,
  );
}

// basic: shapes, a bound arrow and text in a container
const rect = base('rectangle', 100, 100, 200, 100, {
  boundElements: [
    { type: 'text', id: 'label' },
    { type: 'arrow', id: 'arrow' },
  ],
});
const label = text(150, 137, 'Hello', 5, {
  id: 'label',
  containerId: rect.id,
  textAlign: 'center',
  verticalAlign: 'middle',
});
const ellipse = base('ellipse', 450, 100, 150, 100, {
  boundElements: [{ type: 'arrow', id: 'arrow' }],
});
const arrow = base('arrow', 302, 150, 146, 0, {
  id: 'arrow',
  points: [
    [0, 0],
    [146, 0],
  ],
  lastCommittedPoint: null,
  startBinding: { elementId: rect.id, focus: 0, gap: 2 },
  endBinding: { elementId: ellipse.id, focus: 0, gap: 2 },
  startArrowhead: null,
  endArrowhead: 'arrow',
  elbowed: false,
});
writeFileSync(path.join(out, 'basic.excalidraw'), doc([rect, label, ellipse, arrow]));

// fonts: one text element per bundled family
const fonts = [
  [1, 'Virgil'],
  [2, 'Helvetica'],
  [3, 'Cascadia'],
  [5, 'Excalifont'],
  [6, 'Nunito'],
  [7, 'Lilita One'],
  [8, 'Comic Shanns'],
  [9, 'Liberation Sans'],
];
writeFileSync(
  path.join(out, 'fonts.excalidraw'),
  doc(
    fonts.map(([ff, name], i) => text(100, 80 + i * 60, `${name}: The quick brown fox 0123`, ff)),
  ),
);

// with-image: an image element plus its embedded file (a tiny generated PNG)
function png(w, h, rgb) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = (rgb[0] + x * 4) & 255;
      raw[o + 1] = (rgb[1] + y * 4) & 255;
      raw[o + 2] = rgb[2];
    }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const fileId = 'f1e2d3c4b5a697886f1e2d3c4b5a697886f1e2d3';
const image = base('image', 100, 300, 128, 128, {
  fileId,
  status: 'saved',
  scale: [1, 1],
  crop: null,
});
writeFileSync(
  path.join(out, 'with-image.excalidraw'),
  doc(
    [base('rectangle', 100, 100, 120, 80), image],
    {},
    {
      [fileId]: {
        mimeType: 'image/png',
        id: fileId,
        dataURL: `data:image/png;base64,${png(64, 64, [200, 40, 90]).toString('base64')}`,
        created: 1761660000000,
        lastRetrieved: 1761660000000,
      },
    },
  ),
);

// unknown top-level fields that must survive a save
writeFileSync(
  path.join(out, 'unknown-fields.excalidraw'),
  doc([base('rectangle', 0, 0, 100, 100), base('diamond', 200, 0, 100, 100)], {
    customData: { project: 'exw', tags: ['a', 'b'] },
    'x-plugin-state': { pinned: true, n: 3 },
  }),
);

// many elements (shrink-guard and performance tests)
const many = [];
for (let i = 0; i < 40; i++)
  many.push(base(i % 2 ? 'rectangle' : 'ellipse', (i % 8) * 140, Math.floor(i / 8) * 120, 100, 80));
writeFileSync(path.join(out, 'many.excalidraw'), doc(many));

writeFileSync(path.join(out, 'corrupt.excalidraw'), doc([rect, ellipse]).slice(0, 400));
writeFileSync(
  path.join(out, 'library.excalidrawlib'),
  JSON.stringify(
    {
      type: 'excalidrawlib',
      version: 2,
      source: 'https://excalidraw.com',
      libraryItems: [
        {
          id: 'lib-item-1',
          status: 'unpublished',
          created: 1761660000000,
          name: 'Box',
          elements: [base('rectangle', 0, 0, 80, 60)],
        },
      ],
    },
    null,
    2,
  ),
);
writeFileSync(path.join(out, 'not-excalidraw.json'), JSON.stringify({ hello: 'world' }));
console.log('fixtures written to', out);
