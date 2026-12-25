import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../server/index.js';
import { createCliLineSplitter, sanitizeCliLine } from '../server/updaters/skillActions.js';

test('sanitizeCliLine strips ANSI, OSC, control chars, collapses \\r overwrites, and keeps indentation', () => {
  assert.equal(
    sanitizeCliLine('\x1b[38;5;145mChecking for skill updates…\x1b[0m'),
    'Checking for skill updates…',
  );
  assert.equal(
    sanitizeCliLine('\r\x1b[K\x1b[38;5;102mChecking skills from source: owner/repo\x1b[0m'),
    'Checking skills from source: owner/repo',
  );
  assert.equal(
    sanitizeCliLine('\x1b]8;;https://example.com\x07docs-link\x1b]8;;\x07'),
    'docs-link',
  );
  assert.equal(
    sanitizeCliLine('⠋ Fetching...\r⠙ Fetching...\rFetching 2 sources.\x1b[0m\r\x1b[K'),
    'Fetching 2 sources.',
  );
  assert.equal(
    sanitizeCliLine('  \x1b[38;5;145m•\x1b[0m my-skill   '),
    '  • my-skill',
  );
  assert.equal(sanitizeCliLine('\x1b[38;5;145m   \x1b[0m\r\x1b[K'), '');
  assert.equal(sanitizeCliLine('col1\tcol2\x00\x07\x1bM'), 'col1\tcol2');
});

test('createCliLineSplitter buffers split UTF-8 bytes, split lines, and flushes trailing lines', () => {
  const lines: string[] = [];
  const splitter = createCliLineSplitter((line) => lines.push(line));

  const first = Buffer.from('\x1b[38;5;145m检查中文日志\x1b[0m\n  • next', 'utf8');
  // Split right inside the UTF-8 sequence of "中" and across two lines
  const cut = first.indexOf(Buffer.from('中', 'utf8')) + 1;
  splitter.push(first.subarray(0, cut));
  splitter.push(first.subarray(cut));
  assert.deepEqual(lines, ['检查中文日志']);

  splitter.push(Buffer.from('-skill\n\x1b[38;5;102m   \x1b[0m\n✓ Done', 'utf8'));
  assert.deepEqual(lines, ['检查中文日志', '  • next-skill']);

  splitter.flush();
  assert.deepEqual(lines, ['检查中文日志', '  • next-skill', '✓ Done']);
});

test('POST /api/actions/skills-update/stream enforces POST, CSRF, single-flight lock, and NDJSON output', async () => {
  const app = createApp({ demoMode: true });

  const getRes = await app.request('/api/actions/skills-update/stream');
  const getType = getRes.headers.get('content-type') ?? '';
  assert.doesNotMatch(getType, /text\/event-stream|application\/x-ndjson/);
  assert.ok(getRes.status === 404 || getType.includes('text/html'));

  const csrfRes = await app.request('/api/actions/skills-update/stream', {
    method: 'POST',
    headers: { origin: 'https://evil.example.com' },
  });
  assert.equal(csrfRes.status, 403);

  const firstRes = await app.request('/api/actions/skills-update/stream', { method: 'POST' });
  assert.equal(firstRes.status, 200);
  assert.match(firstRes.headers.get('content-type') ?? '', /application\/x-ndjson/);

  // While the first stream is sleeping between demo lines, a concurrent POST must be rejected
  const concurrentRes = await app.request('/api/actions/skills-update/stream', { method: 'POST' });
  assert.equal(concurrentRes.status, 409);

  const events = (await firstRes.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { line?: string; code?: number; snapshot?: { demoMode: boolean } });
  assert.ok(events.length >= 3);
  assert.match(events[0].line ?? '', /\[demo\]/);
  assert.equal(events.at(-1)?.code, 0);
  assert.equal(events.at(-1)?.snapshot?.demoMode, true);

  // Once the first stream finishes, a sequential update succeeds
  const secondRes = await app.request('/api/actions/skills-update/stream', { method: 'POST' });
  assert.equal(secondRes.status, 200);
  const secondEvents = (await secondRes.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { code?: number });
  assert.equal(secondEvents.at(-1)?.code, 0);
});
