import fs from 'node:fs';
import path from 'node:path';

// Copies the example config to configPath unless a file is already there.
// Returns true when it copied, false when it left an existing file alone.
export function seedConfig(configPath, examplePath) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  try {
    fs.copyFileSync(examplePath, configPath, fs.constants.COPYFILE_EXCL);
    return true;
  } catch (err) {
    if (err.code === 'EEXIST') return false;
    throw err;
  }
}
