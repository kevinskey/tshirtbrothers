import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { decodeEmbroideryFiles, embroideryIntakeJson } from './embroideryIntake.js';

const MB = 1024 * 1024;
const base64 = bytes => Buffer.alloc(bytes, 42).toString('base64');
const picture = {imageBase64: 'data:image/png;base64,' + base64(512)};

test('one stitch file plus two references keeps both pictures but seeds one design', () => {
  const files = decodeEmbroideryFiles([picture, picture], 'data:application/octet-stream;base64,' + base64(1024));
  assert.equal(files.stitch.length, 1024);
  assert.equal(files.images.length, 2);
  assert.equal(files.designCount, 1);
  assert.equal(decodeEmbroideryFiles([], base64(1024)).designCount, 1);
  assert.equal(decodeEmbroideryFiles([picture, picture]).designCount, 2);
});

test('decoded size caps apply to the stitch file and all pictures before any upload', () => {
  const ten = {imageBase64: base64(10 * MB)};
  const over = base64(10 * MB + 1);
  assert.equal(decodeEmbroideryFiles([ten, ten]).images.length, 2);
  assert.match(decodeEmbroideryFiles([ten, {imageBase64: over}]).error, /20 MB/);
  assert.match(decodeEmbroideryFiles([picture], over).error, /10 MB/);
  assert.ok(decodeEmbroideryFiles([picture, {imageBase64: 'https://example.org/image.png'}]).error);
});

test('the full 10 MiB stitch file and references pass the intake parser before the default limit', async t => {
  const app = express();
  app.post('/api/embroidery/requests', embroideryIntakeJson);
  app.use(express.json({limit:'10mb'}));
  app.post('/api/embroidery/requests', (req,res) => {
    const files = decodeEmbroideryFiles(req.body.designs, req.body.stitchFileBase64);
    res.json({bytes: files.stitch.length, count: files.designCount});
  });
  app.use((err,req,res,next) => res.sendStatus(err.status || 500));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const data = JSON.stringify({designs:[picture,picture],stitchFileBase64:base64(10 * MB)});
  const send = path => fetch('http://127.0.0.1:' + server.address().port + path, {
    method:'POST', headers:{'content-type':'application/json'}, body:data,
  });
  assert.deepEqual(await (await send('/api/embroidery/requests')).json(), {bytes:10*MB, count:1});
  assert.equal((await send('/api/unrelated')).status, 413);
});
