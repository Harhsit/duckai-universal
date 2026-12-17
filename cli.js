#!/usr/bin/env node
/*
 * cli.js — use DuckAI from your local computer. No API key, no server.
 *
 *   node cli.js "hello, who are you?"
 *   node cli.js "explain gravity simply" --model claude-haiku-5-5
 *   node cli.js "what is in this picture?" --image photo.png
 *   node cli.js "draw a red cat" --generate-image
 *   node cli.js --models
 *
 * Generated images are saved as duckai-image-<timestamp>.<format> in the
 * current folder.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const DuckAI = require('./duckai.js');

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
};

function usage() {
  console.log([
    'Usage:',
    '  node cli.js "your message" [--model <id>] [--image <path>] [--generate-image]',
    '  node cli.js --models',
    '',
    'Models (free): ' + DuckAI.MODELS.map((m) => m.id).join(', '),
    'Default model: ' + DuckAI.DEFAULT_MODEL
  ].join('\n'));
}

async function main(argv) {
  const args = argv.slice(2);
  let model = null;
  let imagePath = null;
  let generateImage = false;
  let listModels = false;
  const words = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--model') model = args[++i];
    else if (a === '--image') imagePath = args[++i];
    else if (a === '--generate-image') generateImage = true;
    else if (a === '--models') listModels = true;
    else if (a === '--help' || a === '-h') { usage(); return; }
    else words.push(a);
  }

  const duck = DuckAI.create({ model: model || undefined });

  if (listModels) {
    const models = await duck.models();
    console.log('Models (source: ' + (models.source || 'live') + '):');
    for (const m of models) {
      console.log(
        '  ' + m.id.padEnd(24) + m.name +
        (m.available ? '' : '  [subscription]') +
        (m.supports_image_upload ? '  [image input]' : '') +
        (m.image_creation ? '  [image creation]' : '')
      );
    }
    return;
  }

  const message = words.join(' ').trim();
  if (!message) { usage(); process.exitCode = 1; return; }

  let image;
  if (imagePath) {
    const mime = MIME_BY_EXT[path.extname(imagePath).toLowerCase()];
    if (!mime) {
      console.error('Unsupported image type. Use png, jpg, webp, or gif.');
      process.exitCode = 1;
      return;
    }
    const data = fs.readFileSync(imagePath);
    image = 'data:' + mime + ';base64,' + data.toString('base64');
  }

  let streamed = false;
  const result = await duck.chat(message, {
    image: image,
    generateImage: generateImage,
    onChunk: (text) => { streamed = true; process.stdout.write(text); }
  });
  if (streamed) process.stdout.write('\n');
  else console.log(result.reply);

  for (const img of result.images) {
    if (img.type === 'generated' && img.b64_image) {
      const file = 'duckai-image-' + Date.now() + '.' + (img.format || 'jpg');
      fs.writeFileSync(file, Buffer.from(img.b64_image, 'base64'));
      console.log('[image saved: ' + file + (img.alt ? ' — ' + img.alt : '') + ']');
    } else if (img.url) {
      console.log('[image: ' + img.url + ']');
    }
  }
}

main(process.argv).catch((err) => {
  console.error('Error: ' + (err && err.message ? err.message : err));
  process.exitCode = 1;
});
