// Babel configuration for the Expo app. Styling runs through NativeWind className, so only the Expo preset is needed.
module.exports = function babelConfig(api) {
  api.cache(true);

  return {
    presets: ['babel-preset-expo'],
  };
};
