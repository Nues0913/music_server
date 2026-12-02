import { test } from 'node:test';
import assert from 'node:assert/strict';
import { youtubeId } from '../src/modules/uploads/youtube.js';
import { UploadError } from '../src/modules/uploads/errors.js';

const id = 'kJQP7kiw5Fk';

test('accepts single-video YouTube and YouTube Music links', () => {
  for (const url of [
    `https://www.youtube.com/watch?v=${id}`,
    `https://youtube.com/watch?v=${id}&t=42s`,
    `https://m.youtube.com/watch?v=${id}`,
    `https://music.youtube.com/watch?v=${id}`,
    `https://music.youtube.com/watch?v=${id}&list=RDAMVM${id}&si=share`,
    `https://youtu.be/${id}?si=share`,
    `https://www.youtube.com/shorts/${id}`,
    `https://www.youtube.com/live/${id}`,
    `https://www.youtube.com/embed/${id}`,
  ]) assert.equal(youtubeId(url), id, url);
});

test('rejects playlists, other hosts, plain HTTP and malformed IDs', () => {
  for (const url of [
    'not a url',
    `http://www.youtube.com/watch?v=${id}`,
    `https://example.org/watch?v=${id}`,
    `https://www.youtube.com.example.org/watch?v=${id}`,
    `https://www.youtube.com:8443/watch?v=${id}`,
    'https://music.youtube.com/playlist?list=OLAK5uy_example',
    'https://www.youtube.com/@channel',
    'https://www.youtube.com/watch?v=short',
  ]) assert.throws(() => youtubeId(url), (error: unknown) => error instanceof UploadError && error.status === 400, url);
});
