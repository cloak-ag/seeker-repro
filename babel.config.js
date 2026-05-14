module.exports = function (api) {
  api.cache(true);
  return {
    presets: ['babel-preset-expo'],
    plugins: [
      [
        'module:metro-config',
        {
          unstable_allowRequireContext: true,
        },
      ],
    ],
  };
};
