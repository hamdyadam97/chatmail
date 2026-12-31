// Android developer verification (2026-12-31): Google proves we own the signing
// key from an APK carrying assets/adi-registration.properties with the
// account's snippet. The snippet comes from the EAS variable ADI_REGISTRATION
// (not in the public repo); without it nothing is added.
const fs = require('fs');
const path = require('path');
const { withDangerousMod } = require('expo/config-plugins');

module.exports = function withAdiRegistration(config) {
  return withDangerousMod(config, [
    'android',
    async (cfg) => {
      const snippet = (process.env.ADI_REGISTRATION || '').trim();
      if (snippet) {
        const dir = path.join(cfg.modRequest.platformProjectRoot, 'app', 'src', 'main', 'assets');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'adi-registration.properties'), `${snippet}\n`);
      }
      return cfg;
    },
  ]);
};
