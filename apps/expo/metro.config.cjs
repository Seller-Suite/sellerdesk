const { getDefaultConfig } = require('expo/metro-config');
const { withNativewind } = require('nativewind/metro');

// Metro config: Expo defaults plus the NativeWind (react-native-css) transformer.
module.exports = withNativewind(getDefaultConfig(__dirname));
