// app.json holds the config. On EAS cloud builds the Firebase file (kept out of
// the public repo) arrives as the secret file variable GOOGLE_SERVICES_JSON;
// local builds (scripts/build-apk.sh) copy it next to app.json instead.
module.exports = ({ config }) => ({
  ...config,
  plugins: [...(config.plugins || []), './plugins/with-adi-registration'],
  android: {
    ...config.android,
    googleServicesFile: process.env.GOOGLE_SERVICES_JSON ?? config.android.googleServicesFile,
  },
});
