import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextVersion, addChangelogEntry, hubTagFromDockerfile } from '../.github/scripts/bump-version.mjs';

test('same hub version increments the build suffix', () => {
  assert.equal(nextVersion('0.13.4-1', '0.13.4'), '0.13.4-2');
  assert.equal(nextVersion('0.13.4-9', '0.13.4'), '0.13.4-10');
});

test('new hub version resets the suffix to 1', () => {
  assert.equal(nextVersion('0.13.4-3', '0.14.0'), '0.14.0-1');
});

test('unparseable current version is rejected', () => {
  assert.throws(() => nextVersion('banana', '0.13.4'), /banana/);
});

test('hub tag is read from the pinned FROM line', () => {
  const df = '# c\nFROM ghcr.io/ni-c/mcp-hub:0.14.2@sha256:' + 'a'.repeat(64) + '\nUSER root\n';
  assert.equal(hubTagFromDockerfile(df), '0.14.2');
});

test('missing FROM line is rejected', () => {
  assert.throws(() => hubTagFromDockerfile('FROM node:26'), /FROM/);
});

test('changelog entry goes on top, under the title', () => {
  const before = '# Changelog\n\n## 0.13.4-1\n\n- Initial release.\n';
  assert.equal(
    addChangelogEntry(before, '0.13.4-2', 'Bump @ni-c/smtp-mcp from 0.3.0 to 0.3.1'),
    '# Changelog\n\n## 0.13.4-2\n\n- Bump @ni-c/smtp-mcp from 0.3.0 to 0.3.1\n\n## 0.13.4-1\n\n- Initial release.\n',
  );
});
