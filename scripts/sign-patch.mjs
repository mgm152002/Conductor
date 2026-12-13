// No project dependencies or build plugins run with the private key.
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';

const key = createPrivateKey(process.env.CONDUCTOR_UPDATE_KEY);
const publicKey = createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64');
if (!readFileSync('src/main/updates/public-key.ts', 'utf8').includes(`'${publicKey}'`)) throw Error('Signing key mismatch');
const files = readdirSync('release').filter(name => name.endsWith('.gz'));
if (files.length !== 2) throw Error('Expected desktop and Cloud payloads');
for (const file of files) {
  const body = readFileSync('release/' + file);
  writeFileSync('release/' + file.replace(/\.gz$/, '.bin'), Buffer.concat([sign(null, body, key), body]));
}
