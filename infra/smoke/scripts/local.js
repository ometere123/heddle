'use strict';
// Run a smoke handler locally with a fake req/res:  node scripts/local.js litesvm|programs [querystring]
const path = require('node:path');
const name = process.argv[2] || 'litesvm';
const query = process.argv[3] || '';
const handler = require(path.join(__dirname, '..', 'api', `${name}.js`));
const headers = {};
const res = {
  statusCode: 200,
  setHeader: (k, v) => { headers[k.toLowerCase()] = v; },
  end: (body) => { console.log(`HTTP ${res.statusCode}`); console.log(body); },
};
const req = { method: 'GET', url: `/api/${name}${query ? `?${query}` : ''}`, headers: {}, query: Object.fromEntries(new URLSearchParams(query)) };
Promise.resolve(handler(req, res)).catch((e) => { console.error('handler threw', e); process.exit(1); });
