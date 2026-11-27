// Turns a commented hex dump into a binary file. That is all it does:
// strip `;;` comments, read pairs of hex digits, write bytes.
//   node tools/hex2bin.mjs in.hex out.wasm
import { readFileSync, writeFileSync } from 'node:fs';
const [src, dst] = process.argv.slice(2);
const digits = readFileSync(src, 'utf8').replace(/;;.*$/gm, '').replace(/\s+/g, '');
if (!/^([0-9a-fA-F]{2})*$/.test(digits)) throw new Error(`${src}: not a clean hex dump`);
writeFileSync(dst, Buffer.from(digits, 'hex'));
console.log(`hex2bin: wrote ${digits.length / 2} bytes to ${dst}`);
