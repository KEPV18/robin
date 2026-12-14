import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from './memory.mjs';

const file = path.join(DATA_DIR, 'jobs.json');
let writes = Promise.resolve();

export async function loadJobs() {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return [];
  }
}

export function saveJobs(jobs) {
  const data = JSON.stringify(jobs);
  const write = writes.catch(() => {}).then(async () => {
    const temporary = `${file}.${process.pid}.tmp`;
    await fs.mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
    await fs.writeFile(temporary, data, { mode: 0o600 });
    await fs.rename(temporary, file);
  });
  writes = write;
  return write;
}
