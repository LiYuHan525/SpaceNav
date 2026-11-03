import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../');
const releasesDir = path.join(rootDir, 'releases');

// Helper to encode protobuf varint
function encodeVarint(val) {
  const bytes = [];
  let n = val;
  while (n > 0x7f) {
    bytes.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  bytes.push(n & 0x7f);
  return Buffer.from(bytes);
}

// Helper to encode protobuf length-delimited field (wire type 2)
function encodeLengthDelimited(fieldNumber, buffer) {
  const tag = encodeVarint((fieldNumber << 3) | 2);
  const len = encodeVarint(buffer.length);
  return Buffer.concat([tag, len, buffer]);
}

/**
 * Builds standard Google Chrome Manifest V3 CRX3 binary from zip buffer and RSA private key PEM.
 * Specification: https://chromium.googlesource.com/chromium/src/+/master/components/crx_info/crx3.proto
 */
export function buildCrx3(zipBuffer, privateKeyPem) {
  const privateKey = crypto.createPrivateKey(privateKeyPem);
  const publicKeyDer = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' });

  // 1. Calculate Extension ID (first 16 bytes of sha256(spki))
  const hash = crypto.createHash('sha256').update(publicKeyDer).digest();
  const crxId = hash.subarray(0, 16);
  const extensionId = Array.from(crxId).map(b => 
    String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 0x0f))
  ).join('');

  // 2. Build signed_header_data protobuf: field 1 = crx_id (16 bytes)
  const signedHeaderData = encodeLengthDelimited(1, crxId);

  // 3. Data to sign: "CRX3 SignedData\x00" + uint32_le(len(signedHeaderData)) + signedHeaderData + zipBuffer
  const prefix = Buffer.from('CRX3 SignedData\x00', 'utf8');
  const signedHeaderLenBuf = Buffer.alloc(4);
  signedHeaderLenBuf.writeUInt32LE(signedHeaderData.length, 0);

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(prefix);
  signer.update(signedHeaderLenBuf);
  signer.update(signedHeaderData);
  signer.update(zipBuffer);

  // NOTE: Chromium's crx_creator.cc and crx_verifier.cc use RSA_PKCS1_SHA256 (PKCS#1 v1.5), NOT PSS!
  const signature = signer.sign({
    key: privateKey,
    padding: crypto.constants.RSA_PKCS1_PADDING,
  });

  // 4. Build AsymmetricKeyProof:
  // field 1 = public_key (DER)
  // field 2 = signature (bytes)
  const proofPart1 = encodeLengthDelimited(1, publicKeyDer);
  const proofPart2 = encodeLengthDelimited(2, signature);
  const proof = Buffer.concat([proofPart1, proofPart2]);

  // 5. Build CrxFileHeader:
  // field 2 = sha256_with_rsa (AsymmetricKeyProof)
  // field 10000 = signed_header_data
  const headerPart1 = encodeLengthDelimited(2, proof);
  const headerPart2 = encodeLengthDelimited(10000, signedHeaderData);
  const header = Buffer.concat([headerPart1, headerPart2]);

  // 6. Assemble complete CRX3 file:
  // Magic: "Cr24" (4 bytes)
  // Version: 3 (uint32 LE)
  // Header length: uint32 LE
  // Header
  // ZIP
  const magic = Buffer.from('Cr24', 'utf8');
  const versionBuf = Buffer.alloc(4);
  versionBuf.writeUInt32LE(3, 0);
  const headerLenBuf = Buffer.alloc(4);
  headerLenBuf.writeUInt32LE(header.length, 0);

  const crxBuffer = Buffer.concat([magic, versionBuf, headerLenBuf, header, zipBuffer]);

  return { crxBuffer, extensionId };
}

async function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const version = pkg.version;
  const zipPath = path.join(releasesDir, `spacenav-v${version}.zip`);
  const crxPath = path.join(releasesDir, `spacenav-v${version}.crx`);
  const crxShaPath = path.join(releasesDir, `spacenav-v${version}.crx.sha256`);

  console.log(`\n=== [SpaceNav] Packaging CRX for v${version} ===`);

  // 1. Ensure zip exists, if not, package it
  if (!fs.existsSync(zipPath)) {
    console.log(`Release zip not found at ${zipPath}, building it now...`);
    const { execSync } = await import('node:child_process');
    execSync('node qa/s20/package-release.mjs', { cwd: rootDir, stdio: 'inherit' });
  }

  const zipBuffer = fs.readFileSync(zipPath);

  // 2. Private Key Management
  const defaultKeyPath = path.join(rootDir, 'spacenav.pem');
  const keyPath = process.env.SPACENAV_KEY_PATH || defaultKeyPath;
  let privateKeyPem = '';

  if (fs.existsSync(keyPath)) {
    console.log(`[KEY] Using existing private key from: ${keyPath}`);
    privateKeyPem = fs.readFileSync(keyPath, 'utf8');
  } else {
    console.log(`[KEY] No private key found. Generating a new 2048-bit RSA key...`);
    const keyPair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    privateKeyPem = keyPair.privateKey.export({ type: 'pkcs1', format: 'pem' });
    fs.writeFileSync(keyPath, privateKeyPem, 'utf8');
    console.log(`[KEY] New private key successfully saved to: ${keyPath}`);
    console.log(`[KEY] Note: This file is already in .gitignore and will NOT be committed to Git.`);
    console.log(`[KEY] Keep this key safe to preserve your extension ID across future upgrades.`);
  }

  // 3. Build CRX3 binary
  console.log(`[CRX] Signing release with RSA-PSS SHA-256 (CRX3 standard)...`);
  const { crxBuffer, extensionId } = buildCrx3(zipBuffer, privateKeyPem);

  // 4. Save CRX and SHA-256
  fs.writeFileSync(crxPath, crxBuffer);
  const sha256 = crypto.createHash('sha256').update(crxBuffer).digest('hex');
  fs.writeFileSync(crxShaPath, `${sha256}  spacenav-v${version}.crx\n`, 'utf8');

  console.log(`\n[CRX PACKAGE CREATED SUCCESSFULLY]`);
  console.log(`  File:         ${crxPath}`);
  console.log(`  Size:         ${crxBuffer.length} bytes`);
  console.log(`  Extension ID: ${extensionId}`);
  console.log(`  SHA-256:      ${sha256}`);
  console.log(`\n[INSTALLATION INSTRUCTIONS]`);
  console.log(`  1. 打开 Chrome/Edge 浏览器，访问 chrome://extensions/ 或 edge://extensions/`);
  console.log(`  2. 开启右上角「开发者模式」开关`);
  console.log(`  3. 将 releases/spacenav-v${version}.crx 直接拖入浏览器窗口即可完成安装\n`);
}

main().catch(err => {
  console.error('[CRX ERROR]', err);
  process.exit(1);
});
