'use strict';
const path = require('node:path');
const fs = require('node:fs');
const source = process.env.RCC_ARGO_UI_SOURCE;
if (!source || !process.env.RCC_ARGO_UI_OUTPUT) throw new Error('Missing source/output');
const resolve = (name) => require.resolve(name, { paths: [source] });
const load = (name) => require(resolve(name));
const webpack = load('webpack');
const config = require(path.join(source, 'src/app/webpack.config.js'));
config.context = source;
config.cache = false;
config.entry = path.join(__dirname, 'entry.ts');
config.output = {
  ...config.output,
  path: process.env.RCC_ARGO_UI_OUTPUT,
  publicPath: '/argocd-assets/v3.5.5/',
  filename: 'rcc-argocd.js',
  library: { name: 'RccArgoOriginal', type: 'window' },
  uniqueName: 'rcc-argo-original-v355',
};
config.resolve.modules = [path.join(source, 'node_modules'), 'node_modules'];
config.resolveLoader = { modules: [path.join(source, 'node_modules')] };
config.resolve.alias.__ARGO_APP__ = path.join(source, 'src/app/app.tsx');
config.module.rules.unshift({
  test: /\.[jt]sx?$/,
  include: [
    path.join(source, 'src/app'),
    fs.realpathSync(path.join(source, 'node_modules/argo-ui')),
  ],
  enforce: 'pre',
  use: [path.join(__dirname, 'source-loader.cjs')],
});
for (const rule of config.module.rules)
  if (Array.isArray(rule.use) && rule.use.includes('style-loader')) {
    rule.use[0] = {
      loader: 'style-loader',
      options: { insert: path.join(__dirname, 'style-insert.cjs') },
    };
    for (const loader of rule.use)
      if (loader?.loader === 'sass-loader')
        loader.options.sassOptions.includePaths = [source, path.join(source, 'node_modules')];
    rule.use.splice(2, 0, path.join(__dirname, 'css-loader.cjs'));
  }
// The pinned fifth plugin is external build analysis. Do not upload artifacts.
if (config.plugins.length !== 5) throw new Error('Original plugin contract changed');
config.plugins = config.plugins
  .slice(0, 4)
  .filter((plugin) => plugin.constructor.name !== 'HtmlWebpackPlugin');
config.plugins.push({
  apply(compiler) {
    compiler.hooks.thisCompilation.tap('RccArgoOriginal', (compilation) => {
      compilation.hooks.processAssets.tap(
        { name: 'RccArgoOriginal', stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONS },
        () => {
          const fonts = [...(compilation.__rccFonts || new Map()).values()].join('\n');
          compilation.emitAsset('rcc-fonts.css', new webpack.sources.RawSource(fonts));
          compilation.emitAsset(
            'rcc-adapted.json',
            new webpack.sources.RawSource(
              JSON.stringify(
                {
                  version: 'v3.5.5',
                  changedSourceFiles: [...(compilation.__rccAdapted || [])].map((file) =>
                    file.replace(source, 'UPSTREAM'),
                  ),
                },
                null,
                2,
              ),
            ),
          );
        },
      );
    });
  },
});
config.devtool = false;
config.performance = { hints: false };
module.exports = config;
