// Bumps the App version and changelog for a dependency update.
// Usage: node .github/scripts/bump-version.mjs "<changelog line>"
// App versions are "<mcp-hub version>-<build>": a new mcp-hub tag resets the
// build to 1, anything else (servers, actions) increments it.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export function hubTagFromDockerfile(text) {
  const m = text.match(/^FROM ghcr\.io\/ni-c\/mcp-hub:(\d+\.\d+\.\d+)@sha256:[0-9a-f]{64}$/m);
  if (!m) throw new Error('no pinned "FROM ghcr.io/ni-c/mcp-hub:<x.y.z>@sha256:<digest>" line in Dockerfile');
  return m[1];
}

export function nextVersion(current, hubTag) {
  const m = /^(\d+\.\d+\.\d+)-(\d+)$/.exec(current);
  if (!m) throw new Error(`current App version "${current}" is not <x.y.z>-<n>`);
  return m[1] === hubTag ? `${hubTag}-${Number(m[2]) + 1}` : `${hubTag}-1`;
}

export function addChangelogEntry(text, version, line) {
  const title = '# Changelog\n\n';
  if (!text.startsWith(title)) throw new Error('CHANGELOG.md must start with "# Changelog"');
  return `${title}## ${version}\n\n- ${line}\n\n${text.slice(title.length)}`;
}

function main(line) {
  if (!line) throw new Error('usage: bump-version.mjs "<changelog line>"');
  const configPath = 'mcp_hub/config.yaml';
  const config = fs.readFileSync(configPath, 'utf8');
  const vm = config.match(/^version: "([^"]+)"$/m);
  if (!vm) throw new Error(`no 'version: "<x>"' line in ${configPath}`);
  const hubTag = hubTagFromDockerfile(fs.readFileSync('mcp_hub/Dockerfile', 'utf8'));
  const version = nextVersion(vm[1], hubTag);
  fs.writeFileSync(configPath, config.replace(vm[0], `version: "${version}"`));
  const changelogPath = 'mcp_hub/CHANGELOG.md';
  fs.writeFileSync(changelogPath, addChangelogEntry(fs.readFileSync(changelogPath, 'utf8'), version, line));
  console.log(version);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv[2]);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
