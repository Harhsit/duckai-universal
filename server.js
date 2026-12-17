#!/usr/bin/env node
/*
 * server.js — run the DuckAI wrapper as a server for your website.
 *
 *   node server.js            (PORT env var, default 3000)
 *
 * Endpoints:
 *   POST /chat    {message | messages, model?, image?, generateImage?}
 *                 -> {reply, images, model_used}
 *   GET  /models  -> {models: [...], default_model, source}
 *   GET  /        -> demo chat page (examples/website/index.html)
 *
 * Zero dependencies (node:http only), no API key, no login.
 *
 * WARNINGS:
 *   - There is NO auth on this server. Anyone who can reach it can use it.
 *     If you deploy it publicly, add your own auth / rate limiting first.
 *   - DuckDuckGo rate-limits some IPs, especially datacenter IPs
 *     (Render/Vercel/VPS): chat may fail there with ERR_BN_LIMIT or
 *     ERR_CHALLENGE even though the same code works from a home/mobile
 *     connection or inside a user's app. See README "Honest limits".
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const DuckAI = require('./duckai.js');

const MAX_BODY_BYTES = 15 * 1024 * 1024; // images arrive as base64 data URLs

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body too large (max 15 MB).'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function createServer(duck) {
  duck = duck || DuckAI.create();
  const demoPath = path.join(__dirname, 'examples', 'website', 'index.html');

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
      });
      return res.end();
    }

    try {
      if (req.method === 'GET' && url.pathname === '/') {
        let html;
        try {
          html = fs.readFileSync(demoPath, 'utf8');
        } catch (e) {
          html = '<h1>DuckAI wrapper server</h1><p>POST /chat &middot; GET /models</p>';
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      }

      if (req.method === 'GET' && url.pathname === '/models') {
        const models = await duck.models();
        return sendJson(res, 200, {
          models: models,
          default_model: DuckAI.DEFAULT_MODEL,
          source: models.source || 'live'
        });
      }

      if (req.method === 'POST' && url.pathname === '/chat') {
        let body;
        try {
          body = JSON.parse(await readBody(req) || '{}');
        } catch (e) {
          return sendJson(res, e.status || 400, {
            error: e.status ? e.message : 'Body must be valid JSON.'
          });
        }
        const input = body.messages != null ? body.messages : body.message;
        if (input == null || (typeof input === 'string' && !input.trim())) {
          return sendJson(res, 400, {
            error: 'Send {"message": "..."} or {"messages": [{"role":"user","content":"..."}]}.'
          });
        }
        const result = await duck.chat(input, {
          model: body.model || undefined,
          image: body.image,
          images: body.images,
          generateImage: !!body.generateImage
        });
        return sendJson(res, 200, {
          reply: result.reply,
          images: result.images,
          model_used: result.model
        });
      }

      return sendJson(res, 404, { error: 'Not found. Use GET /, GET /models, or POST /chat.' });
    } catch (err) {
      const status = err && err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
      return sendJson(res, status === 418 ? 502 : status, {
        error: err && err.message ? err.message : String(err),
        code: (err && err.code) || null,
        upstream_status: (err && err.status) || null
      });
    }
  });
}

if (require.main === module) {
  const port = parseInt(process.env.PORT, 10) || 3000;
  createServer().listen(port, () => {
    console.log('DuckAI wrapper server running on http://localhost:' + port);
    console.log('  Demo page : GET  /');
    console.log('  Models    : GET  /models');
    console.log('  Chat      : POST /chat  {"message":"hello"}');
  });
}

module.exports = { createServer };
