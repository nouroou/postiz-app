const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const appRoot = process.argv[2];
if (!appRoot) throw new Error('Expected the path to the Postiz app directory');

const originalHashes = {
  'linkedin.provider.js': '5ed7f4e95d9b31fb8cc69e588a3e8e1d71b1b3fa53f9049d329254b86a1a794a',
  'linkedin.page.provider.js': '338e6b17344b7d04b423aaef57a88b13e568c5a6523f73da0d7c5c0cb7b91c3f',
};
const providerDirectory = 'dist/libraries/nestjs-libraries/src/integrations/social';
const targets = ['backend', 'orchestrator'].flatMap((service) =>
  Object.entries(originalHashes).map(([filename, hash]) => ({
    filename,
    hash,
    path: join(appRoot, 'apps', service, providerDirectory, filename),
  })),
);

// Validate all compiled copies before writing any changes.
for (const target of targets) {
  const { path, hash } = target;
  const original = readFileSync(path, 'utf8');
  if (createHash('sha256').update(original).digest('hex') !== hash) {
    throw new Error(`Unexpected LinkedIn provider at ${path}. Review the patch for this image.`);
  }
  target.source = original;
}

const organizationScopes = `            'r_basicprofile',
            'rw_organization_admin',
            'w_organization_social',
            'r_organization_social',
`;
const vanityLookup = `        const { vanityName } = await (await fetch('https://api.linkedin.com/v2/me', {
            headers: {
                Authorization: \`Bearer \${accessToken}\`,
            },
        })).json();
`;

for (const { filename, path, source } of targets) {
  if (filename === 'linkedin.page.provider.js') {
    // Keep the Page's existing token-sharing behavior independent of the personal provider.
    const pageFlag = "        this.identifier = 'linkedin-page';";
    writeFileSync(path, source.replace(pageFlag, `${pageFlag}\n        this.oneTimeToken = true;`));
    continue;
  }

  const patched = source
    .replace(organizationScopes, '')
    .replace('&prompt=none&redirect_uri=', '&redirect_uri=')
    // A member-only token must never replace tokens on linked Pages.
    .replace('        this.oneTimeToken = true;', '        this.oneTimeToken = false;')
    // OpenID Connect supplies the personal account ID, name and picture.
    .replaceAll(vanityLookup, '')
    .replaceAll('            username: vanityName,\n', '');
  writeFileSync(path, patched);
}
