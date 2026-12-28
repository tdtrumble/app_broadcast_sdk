import { generateKeyPairSync } from 'node:crypto';
import { lstatSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { tokenPattern } from '../protocol/contract.mjs';

const [, , directory, keyId] = process.argv;
if (!directory || !keyId || !tokenPattern.test(keyId)) throw new Error('Usage: node keygen.mjs EXTERNAL_DIRECTORY KEY_ID');
const dest = resolve(directory);
if (!lstatSync(dest).isDirectory()) throw new Error('Expected an existing directory');
const repo = spawnSync('git', ['-C', dest, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
if (repo.error || repo.status !== 128) throw new Error('Use an external directory outside Git checkouts');
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 3072, publicExponent: 65537 });
writeFileSync(join(dest, keyId + '.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
writeFileSync(join(dest, keyId + '.jwk.json'), JSON.stringify(publicKey.export({ format: 'jwk' }), null, 2) + '\n', { flag: 'wx' });
console.log('Created the private PEM and separate public JWK for ' + keyId);
