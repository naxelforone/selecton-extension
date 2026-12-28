const path = require('path');
const TerserPlugin = require("terser-webpack-plugin");
const CopyPlugin = require("copy-webpack-plugin");
const ConcatPlugin = require('@mcler/webpack-concat-plugin');
const JsonMinimizerPlugin = require("json-minimizer-webpack-plugin");
const CssMinimizerPlugin = require("css-minimizer-webpack-plugin");

module.exports = (env = {}) => ({
  /// background script (ES module bundled by webpack)
  entry: {
    background: "./src/functions/background.js"
  },
  output: {
    path: path.resolve(__dirname, 'dist'),
    filename: "[name].js",
    clean: true
  },
  plugins: [
    /// content scripts (concatenated global scope)
    new ConcatPlugin({
      name: 'content',
      outputPath: './',
      fileName: '[name].js',
      filesToConcat: [
        "./src/data/**",
        [
          "./src/functions/**",
          "!./src/functions/background.js",
        ],
        "./src/ui/**/**",
        "./src/index.js",
      ]
    }),
    /// static files
    new CopyPlugin({
      patterns: [
        "src/index.css",
        { from: "src/_locales", to: "_locales" },
        { from: "src/assets", to: "assets" },
        { from: "src/popup", to: "popup" },
        { from: "src/options", to: "options" },
        { from: "src/wasm", to: "wasm" },
        /// additional dependencies for toolbar popup and options page
        { from: "src/data/configs.js", to: "src/data/" },
        { from: "src/data/currencies.js", to: "src/data/" },

        ...(env.build === 'chrome' || env.build === 'brave' ? [
          {
            from: "src/manifest.json",
            to: "manifest.json",
            transform(content) {
              const manifest = JSON.parse(content.toString());
              /// Strip Firefox-specific keys for clean Brave/Chrome MV3 load
              if (manifest.background) {
                delete manifest.background.scripts;
              }
              delete manifest.browser_specific_settings;
              return JSON.stringify(manifest, null, 2);
            },
          }
        ] : [
          { from: "src/manifest.json", to: "manifest.json" }
        ]),
      ],
    }),
  ],
  mode: 'production',
  optimization: {
    minimize: true,
    minimizer: [
      new TerserPlugin(),
      new CssMinimizerPlugin(),
      new JsonMinimizerPlugin(),
    ],
  },
});
