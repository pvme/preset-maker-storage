import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { makeEmbedRenderer } from './renderer.mjs';
import { generateStaticEmbeds, digest } from './static-pages.mjs';

// The same renderer and HTML generator used by Pages. A release is invisible
// until its pointer is atomically replaced by the publisher.
export async function renderRelease({ id, preset, embedSiteUrl, editorSiteUrl, rendererOptions, renderImage }) {
  const root = await mkdtemp(path.join(tmpdir(), 'preset-release-'));
  try {
    const assets = ['renderer.mjs', 'static-pages.mjs', 'lib/render-core.js', 'lib/layout.js',
      'assets/PlayfairDisplay.ttf', 'assets/Gelasio.ttf', 'assets/bg.png', 'assets/border-side.png',
      'assets/border-top.png', 'assets/corner.png', 'assets/presetmap_desktop.png'];
    const rendererVersion = digest(Buffer.concat([
      ...await Promise.all(assets.map(file => readFile(new URL(file, import.meta.url)))),
      Buffer.from(JSON.stringify([embedSiteUrl, editorSiteUrl, createRequire(import.meta.url)('@napi-rs/canvas/package.json').version, rendererOptions?.catalogueData || null])),
    ]));
    const renderer = makeEmbedRenderer(rendererOptions);
    const result = await generateStaticEmbeds({ entries: [{ id, content: JSON.stringify(preset) }],
      outputDir: root, embedSiteUrl, editorSiteUrl, rendererVersion, partial: true,
      logger: { log() {}, warn() {} }, renderImage: renderImage || (async (data, layout) => {
        const image = await loadImage(await renderer.renderPresetImage(data, layout));
        const canvas = createCanvas(image.width, image.height);
        canvas.getContext('2d').drawImage(image, 0, 0);
        return { buffer: await canvas.encode('webp', 90), width: image.width, height: image.height };
      }) });
    if (result.failed) throw new Error(`Render failed for ${id}; last good release retained`);
    const status = JSON.parse(await readFile(path.join(root, id, 'status.json'), 'utf8'));
    const files = new Map();
    async function collect(dir, prefix = '') {
      for (const item of await readdir(dir, { withFileTypes: true })) {
        const key = `${prefix}${item.name}`;
        if (item.isDirectory()) await collect(path.join(dir, item.name), `${key}/`);
        else if (!key.startsWith('.') && key !== 'manifest.json') files.set(key, await readFile(path.join(dir, item.name)));
      }
    }
    await collect(root);
    return { status, files };
  } finally { await rm(root, { recursive: true, force: true }); }
}
