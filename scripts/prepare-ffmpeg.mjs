import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const release = 'autobuild-2026-12-08-12-40';
const archiveRoot = 'ffmpeg-n8.1.4-6-gb017be31ff-win64-gpl-8.1';
const archiveHash = '7907f0936d686c234912765f8f539d921894dd43200c69a57fb57e82cbfa12a4';
const payload = [
  ['bin/ffmpeg.exe', 'ffmpeg.exe', 'e4f622354ab20661dbdd402c8a84ae9c021f13ab5d3060bb9594b191b7a33381'],
  ['bin/ffprobe.exe', 'ffprobe.exe', '13ba5bfb87b6fbb332ac598a64cf89b52dc9a73e993dfd733a538bc8ffbeed60'],
];
const destination = fileURLToPath(new URL('../src-tauri/resources/bin/', import.meta.url));

async function digest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

const missing = [];
for (const file of payload) {
  const [, name, expected] = file;
  const path = join(destination, name);
  if (!existsSync(path)) {
    missing.push(file);
  } else if (await digest(path) !== expected) {
    throw new Error(`Unexpected FFmpeg build at ${path}. Move it aside before building this release.`);
  }
}

if (missing.length) {
  const temp = await mkdtemp(join(tmpdir(), 'wavedrift-ffmpeg-'));
  try {
    const zip = join(temp, 'ffmpeg.zip');
    const url = `https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/${release}/${archiveRoot}.zip`;
    execFileSync('curl.exe', ['-fsSL', '--retry', '2', '--max-time', '300', '--output', zip, url], { stdio: 'inherit' });
    if (await digest(zip) !== archiveHash) throw new Error('FFmpeg download SHA-256 does not match the release pin.');
    execFileSync('tar.exe', ['-xf', zip, '-C', temp, ...missing.map(([path]) => `${archiveRoot}/${path}`)]);
    for (const [path, , expected] of missing) {
      if (await digest(join(temp, archiveRoot, path)) !== expected) {
        throw new Error(`Unexpected SHA-256 for ${path} in the FFmpeg archive.`);
      }
    }
    await mkdir(destination, { recursive: true });
    for (const [path, name] of missing) {
      const pending = join(destination, `${name}.${process.pid}.tmp`);
      try {
        await copyFile(join(temp, archiveRoot, path), pending);
        await rename(pending, join(destination, name));
      } finally {
        await rm(pending, { force: true });
      }
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

console.log(`Verified bundled FFmpeg and FFprobe ${archiveRoot}.`);
