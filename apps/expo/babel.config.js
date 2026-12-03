/** @type {import('react-native-unistyles/plugin').UnistylesPluginOptions} */
// @repo/ui uses NativeWind className, so it is no longer auto-processed by Unistyles.
const unistylesOptions = {
  root: 'src',
  autoProcessImports: [],
  autoProcessPaths: [],
};

module.exports = function babelConfig(api) {
  api.cache(true);

  return {
    presets: ['babel-preset-expo'],
    plugins: [['react-native-unistyles/plugin', unistylesOptions]],
  };
};
