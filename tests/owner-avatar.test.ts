import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { createApp } from '../server/app.js';
import { ProductStore } from '../server/product-store.js';
import { NativeFixture } from './native-fixture.js';

// Real, fully decodable 1x1 images for each supported format.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAAaADAAQAAAABAAAAAQAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAAQABAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAgICAgICAwICAwUDAwMFBgUFBQUGCAYGBgYGCAoICAgICAgKCgoKCgoKCgwMDAwMDA4ODg4ODw8PDw8PDw8PD//bAEMBAgICBAQEBwQEBxALCQsQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEP/dAAQAAf/aAAwDAQACEQMRAD8A+L6KKK/lM/38P//Z', 'base64');
const GIF = Buffer.from('R0lGODdhAQABAJEAAAAAAP8AAP///wAAACH5BAQAAAAALAAAAAABAAEAAAICTAEAOw==', 'base64');
const WEBP = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');

function assertDecodable1x1(dir: string, name: string, bytes: Buffer) {
  if (process.platform !== 'darwin') return;
  const sample = join(dir, name);
  const bmpPath = join(dir, `${name}.bmp`);
  writeFileSync(sample, bytes);
  execFileSync('sips', ['-s', 'format', 'bmp', sample, '--out', bmpPath], { stdio: 'pipe' });
  const bmp = readFileSync(bmpPath);
  assert.equal(bmp.subarray(0, 2).toString('ascii'), 'BM');
  assert.equal(bmp.readInt32LE(18), 1);
  assert.equal(Math.abs(bmp.readInt32LE(22)), 1);
}

async function startServer(dataFile: string) {
  const runtime = createApp({ dataFile, native: new NativeFixture() });
  const server = runtime.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    runtime,
    base: `http://127.0.0.1:${address.port}/xbot-api`,
    close: async () => {
      await runtime.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

function upload(base: string, bytes: Buffer, mime: string, filename = 'avatar.bin', field = 'file') {
  const form = new FormData();
  form.append(field, new Blob([new Uint8Array(bytes)], { type: mime }), filename);
  return fetch(`${base}/owner/avatar`, { method: 'POST', body: form });
}

function rawMultipart(base: string, boundary: string, body: Buffer) {
  return fetch(`${base}/owner/avatar`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
    body: new Uint8Array(body),
  });
}

test('owner avatar API: upload, serve, replace, persist across reload, reject invalid inputs, and delete', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'clowder-owner-avatar-'));
  const dataFile = join(dir, 'presentation.json');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // Existing presentation.json without owner avatar fields loads cleanly.
  writeFileSync(dataFile, JSON.stringify({
    version: 1,
    bots: {},
    groupThreadIds: [],
    folders: [],
    messageRefs: {},
  }));

  const first = await startServer(dataFile);
  let activeClose = first.close;
  t.after(async () => { await activeClose(); });

  // Initially empty.
  const initialSession = await (await fetch(`${first.base}/session`)).json() as any;
  assert.equal(initialSession.owner_avatar_url, '');
  assert.equal((await fetch(`${first.base}/owner/avatar`)).status, 404);

  // Upload valid, decodable PNG, JPEG, GIF, WebP and verify cache-buster updates monotonically.
  let prevTimestamp = 0;
  for (const [bytes, mime, ext] of [
    [PNG, 'image/png', 'png'],
    [JPEG, 'image/jpeg', 'jpg'],
    [GIF, 'image/gif', 'gif'],
    [WEBP, 'image/webp', 'webp'],
  ] as const) {
    const res = await upload(first.base, bytes, mime, `face.${ext}`);
    assert.equal(res.status, 200);
    const body = await res.json() as any;
    assert.equal(body.avatar, 'custom');
    assert.match(body.avatar_url, /^\/xbot-api\/owner\/avatar\?t=\d+$/);
    const ts = Number(new URL(`http://127.0.0.1${body.avatar_url}`).searchParams.get('t'));
    assert.ok(ts > prevTimestamp, `expected monotonic cache-buster (${ts} > ${prevTimestamp})`);
    prevTimestamp = ts;

    const session = await (await fetch(`${first.base}/session`)).json() as any;
    assert.equal(session.owner_avatar_url, body.avatar_url);

    const imgRes = await fetch(`${first.base.replace('/xbot-api', '')}${body.avatar_url}`);
    assert.equal(imgRes.status, 200);
    assert.equal(imgRes.headers.get('content-type'), mime);
    assert.equal(imgRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(imgRes.headers.get('content-security-policy'), "default-src 'none'; sandbox");
    assert.equal(imgRes.headers.get('cache-control'), 'private, no-cache');
    const served = Buffer.from(await imgRes.arrayBuffer());
    assert.deepEqual(served, bytes);
    assertDecodable1x1(dir, `served.${ext}`, served);
  }

  // Embedded boundary text (including `\r\n--boundary-- not-a-delimiter`) inside a GIF comment must not truncate the upload.
  const boundary = '----clowderBoundary12345';
  const commentText = Buffer.from(`\r\n--${boundary}-- not-a-delimiter\r\n--${boundary}not-a-boundary`);
  const gifImgDesc = GIF.indexOf(0x2c);
  assert.ok(gifImgDesc > 13);
  const gifWithComment = Buffer.concat([
    GIF.subarray(0, gifImgDesc),
    Buffer.from([0x21, 0xfe, commentText.length]),
    commentText,
    Buffer.from([0x00]),
    GIF.subarray(gifImgDesc),
  ]);
  const embeddedRes = await rawMultipart(first.base, boundary, Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="other"; filename="a; name=\\"file\\""\r\nContent-Type: text/plain\r\n\r\nignore\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="face.gif"\r\nContent-Type: image/gif\r\n\r\n`),
    gifWithComment,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]));
  assert.equal(embeddedRes.status, 200);
  const embeddedServed = Buffer.from(await (await fetch(`${first.base}/owner/avatar`)).arrayBuffer());
  assert.deepEqual(embeddedServed, gifWithComment);
  assertDecodable1x1(dir, 'embedded.gif', embeddedServed);

  // Restore clean WebP for persistence test, then test malformed multipart endings & invalid files.
  assert.equal((await upload(first.base, WEBP, 'image/webp', 'face.webp')).status, 200);

  // Truncated / malformed closing boundaries (including trailing boundary without closing `--`) must be rejected.
  assert.equal((await rawMultipart(first.base, boundary, Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n`),
    PNG,
    Buffer.from(`\r\n--${boundary}\r\n`),
  ]))).status, 400);
  assert.equal((await rawMultipart(first.base, boundary, Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n`),
    PNG,
    Buffer.from(`\r\n--${boundary}`),
  ]))).status, 400);
  assert.equal((await rawMultipart(first.base, boundary, Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n`),
    PNG,
    Buffer.from(`\r\n--${boundary}--garbage`),
  ]))).status, 400);

  // Reject SVG, spoofed MIME, too-short, oversize, missing file field, and wrong content-type without clobbering existing avatar.
  assert.equal((await upload(first.base, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'image/svg+xml', 'bad.svg')).status, 415);
  assert.equal((await upload(first.base, Buffer.from('<html><script>alert(1)</script></html>'), 'image/png', 'spoof.png')).status, 415);
  assert.equal((await upload(first.base, PNG.subarray(0, 8), 'image/png', 'tiny.png')).status, 400);
  const tooBig = Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024 + 1 - PNG.length, 0)]);
  assert.equal((await upload(first.base, tooBig, 'image/png', 'huge.png')).status, 400);
  const wayTooBig = Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024 + 1024, 0)]);
  assert.equal((await upload(first.base, wayTooBig, 'image/png', 'massive.png')).status, 413);
  assert.equal((await upload(first.base, PNG, 'image/png', 'wrong-field.png', 'avatar')).status, 400);
  assert.equal((await fetch(`${first.base}/owner/avatar`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ file: 'x' }),
  })).status, 400);
  assert.equal((await fetch(`${first.base}/owner/avatar`, {
    method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'raw',
  })).status, 415);

  // Existing WebP avatar is still intact after all rejections.
  const stillWebp = await fetch(`${first.base}/owner/avatar`);
  assert.equal(stillWebp.status, 200);
  assert.equal(stillWebp.headers.get('content-type'), 'image/webp');
  assert.deepEqual(Buffer.from(await stillWebp.arrayBuffer()), WEBP);

  const webpSession = await (await fetch(`${first.base}/session`)).json() as any;
  const webpTs = Number(new URL(`http://127.0.0.1${webpSession.owner_avatar_url}`).searchParams.get('t'));

  // Persists across ProductStore reload & server restart.
  await first.close();
  const reloadedStore = new ProductStore(dataFile);
  assert.equal(reloadedStore.state.ownerAvatarMime, 'image/webp');
  assert.equal(reloadedStore.state.ownerAvatarUpdated, webpTs);
  assert.deepEqual(Buffer.from(reloadedStore.state.ownerAvatarData!, 'base64'), WEBP);

  const second = await startServer(dataFile);
  activeClose = second.close;
  const secondSession = await (await fetch(`${second.base}/session`)).json() as any;
  assert.equal(secondSession.owner_avatar_url, `/xbot-api/owner/avatar?t=${webpTs}`);
  const persistedImg = await fetch(`${second.base}/owner/avatar`);
  assert.equal(persistedImg.status, 200);
  assert.deepEqual(Buffer.from(await persistedImg.arrayBuffer()), WEBP);

  // Failed store.save() must roll back in-memory state on both POST and DELETE.
  const origSave = second.runtime.store.save.bind(second.runtime.store);
  second.runtime.store.save = () => { throw new Error('disk full'); };
  assert.equal((await upload(second.base, PNG, 'image/png', 'fail.png')).status, 500);
  assert.equal((await (await fetch(`${second.base}/session`)).json() as any).owner_avatar_url, `/xbot-api/owner/avatar?t=${webpTs}`);
  assert.deepEqual(Buffer.from(await (await fetch(`${second.base}/owner/avatar`)).arrayBuffer()), WEBP);

  assert.equal((await fetch(`${second.base}/owner/avatar`, { method: 'DELETE' })).status, 500);
  assert.equal((await (await fetch(`${second.base}/session`)).json() as any).owner_avatar_url, `/xbot-api/owner/avatar?t=${webpTs}`);
  assert.deepEqual(Buffer.from(await (await fetch(`${second.base}/owner/avatar`)).arrayBuffer()), WEBP);
  second.runtime.store.save = origSave;

  // DELETE restores default and clears persisted fields.
  const delRes = await fetch(`${second.base}/owner/avatar`, { method: 'DELETE' });
  assert.equal(delRes.status, 200);
  assert.deepEqual(await delRes.json(), { avatar: 'generated', avatar_url: '' });
  assert.equal((await (await fetch(`${second.base}/session`)).json() as any).owner_avatar_url, '');
  assert.equal((await fetch(`${second.base}/owner/avatar`)).status, 404);

  const clearedStore = new ProductStore(dataFile);
  assert.equal(clearedStore.state.ownerAvatarData, undefined);
  assert.equal(clearedStore.state.ownerAvatarMime, undefined);
  assert.equal(clearedStore.state.ownerAvatarUpdated, undefined);

  // Idempotent DELETE when already default, plus save-failure rollback from empty state.
  second.runtime.store.save = () => { throw new Error('disk full'); };
  assert.equal((await upload(second.base, PNG, 'image/png', 'fail-from-empty.png')).status, 500);
  assert.equal((await (await fetch(`${second.base}/session`)).json() as any).owner_avatar_url, '');
  assert.equal((await fetch(`${second.base}/owner/avatar`)).status, 404);
  second.runtime.store.save = origSave;

  const delAgain = await fetch(`${second.base}/owner/avatar`, { method: 'DELETE' });
  assert.equal(delAgain.status, 200);
  assert.deepEqual(await delAgain.json(), { avatar: 'generated', avatar_url: '' });
});

test('ProductStore rejects invalid owner avatar MIME or negative timestamp', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clowder-owner-store-'));
  const file = join(dir, 'presentation.json');
  try {
    writeFileSync(file, JSON.stringify({
      version: 1,
      bots: {},
      groupThreadIds: [],
      folders: [],
      messageRefs: {},
      ownerAvatarData: PNG.toString('base64'),
      ownerAvatarMime: 'image/svg+xml',
      ownerAvatarUpdated: 1,
    }));
    assert.throws(() => new ProductStore(file), /Unsupported presentation store/);

    writeFileSync(file, JSON.stringify({
      version: 1,
      bots: {},
      groupThreadIds: [],
      folders: [],
      messageRefs: {},
      ownerAvatarData: PNG.toString('base64'),
      ownerAvatarMime: 'image/png',
      ownerAvatarUpdated: -5,
    }));
    assert.throws(() => new ProductStore(file), /Unsupported presentation store/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
