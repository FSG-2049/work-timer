'use strict';
// How `npm run dist` builds the installer. Signing switches itself on from environment variables:
// with none of them set, the build is unsigned (SmartScreen says "unknown publisher"), exactly as before.
// Signing is optional.
//
//   Azure Artifact Signing (Trusted Signing), all four needed, plus the Entra ID login variables
//   (AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET) that Microsoft's signing module reads itself:
//     WT_AZURE_ENDPOINT        e.g. https://eus.codesigning.azure.net
//     WT_AZURE_ACCOUNT         the Artifact Signing account name
//     WT_AZURE_PROFILE         the certificate profile name
//     WT_PUBLISHER             the name on the certificate, e.g. "Jane Doe"
//
//   An OV certificate instead:
//     CSC_LINK + CSC_KEY_PASSWORD   a .pfx file (electron-builder reads these itself)
//     WT_CERT_SHA1                  or: the thumbprint of a certificate on a USB token / in the Windows store
//     WT_CERT_SUBJECT               or: its subject name
//     WT_PUBLISHER                  optional with OV: pins the name updates must be signed with

const env = (k) => (process.env[k] || '').trim();

const win = { target: 'nsis', icon: 'build/icon.png' };

const azure = ['WT_AZURE_ENDPOINT', 'WT_AZURE_ACCOUNT', 'WT_AZURE_PROFILE', 'WT_PUBLISHER'];
const azureSet = azure.filter(env);
if (azureSet.length === azure.length) {
  win.azureSignOptions = {
    publisherName: env('WT_PUBLISHER'),
    endpoint: env('WT_AZURE_ENDPOINT'),
    codeSigningAccountName: env('WT_AZURE_ACCOUNT'),
    certificateProfileName: env('WT_AZURE_PROFILE'),
  };
} else {
  if (azureSet.length > 1 || (azureSet.length === 1 && azureSet[0] !== 'WT_PUBLISHER')) {
    console.warn(`[sign] Azure signing needs ${azure.join(', ')}; missing ${azure.filter((k) => !env(k)).join(', ')}. Building without it.`);
  }
  const signtool = {};
  if (env('WT_CERT_SHA1')) signtool.certificateSha1 = env('WT_CERT_SHA1');
  if (env('WT_CERT_SUBJECT')) signtool.certificateSubjectName = env('WT_CERT_SUBJECT');
  if (env('WT_PUBLISHER')) signtool.publisherName = env('WT_PUBLISHER');
  if (Object.keys(signtool).length) win.signtoolOptions = signtool;
}

const signing = win.azureSignOptions ? 'Azure Artifact Signing'
  : (env('CSC_LINK') || env('WIN_CSC_LINK') || env('WT_CERT_SHA1') || env('WT_CERT_SUBJECT')) ? 'certificate'
  : 'none (unsigned)';
console.log(`[sign] ${signing}`);

module.exports = {
  appId: 'com.fsg.worktimer',
  productName: 'Work Timer',
  copyright: 'Copyright © 2026 FSG-2049',
  directories: { output: 'dist', buildResources: 'build' },
  files: ['src/**', 'renderer/**', 'build/icon.png', 'package.json'],
  extraResources: [{ from: '../premiere-panel', to: 'premiere-panel', filter: ['**/*', '!*.ps1', '!*.cmd'] }],   // Settings > General installs it
  win,
  nsis: {
    oneClick: true,
    perMachine: false,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'Work Timer',
    runAfterFinish: true,
    deleteAppDataOnUninstall: false,
    artifactName: 'Work-Timer-Setup-${version}.exe',   // no spaces: GitHub renames assets with spaces and updates break
  },
  // Updates come from this repo's GitHub releases (a full release, not a draft, with latest.yml attached).
  publish: {
    provider: 'github',
    owner: 'FSG-2049',
    repo: 'work-timer',
    releaseType: 'release',   // a draft release is invisible to the updater
  },
};
