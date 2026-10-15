'use strict';
// Adapt document ownership, not view markup, menus, forms or their styles.
const runtime = require('node:path').join(__dirname, 'runtime.ts');
module.exports = function (source) {
  const original = source;
  let imports = new Set();
  source = source.replace(/(["'`])assets\//g, '$1/argocd-assets/v3.5.5/assets/');
  if (/window\.inner(?:Width|Height)/.test(source)) {
    source = source.replace(/window\.inner(Width|Height)/g, 'rccViewport.inner$1');
    imports.add('rccViewport');
  }
  if (/window\.(?:page[XY]Offset|scroll[XY]|scrollTo|scrollBy)\b/.test(source)) {
    source = source.replace(
      /window\.(page[XY]Offset|scroll[XY]|scrollTo|scrollBy)\b/g,
      'rccViewport.$1',
    );
    imports.add('rccViewport');
  }
  if (this.resourcePath.endsWith('/app.tsx')) {
    source = source.replace(
      /const bases = document\.getElementsByTagName\('base'\);\nconst base =[^\n]+;\nexport const history = createBrowserHistory\(\{basename: base\}\);\nrequests\.setBaseHRef\(base\);/,
      'const base = uiBase;\nexport const history = createBrowserHistory({basename: uiBase});\nrequests.setBaseHRef(apiBase);',
    );
    if (!source.includes('requests.setBaseHRef(apiBase)'))
      throw new Error('Original base contract changed');
    imports.add('uiBase');
    imports.add('apiBase');
    imports.add('assetBase');
    imports.add('reauthenticate');
    source = source.replace(/\$\{base\}assets\//g, '${assetBase}assets/');
    source = source.replace(
      "return document.querySelector('head > base')?.getAttribute('href')?.replace(/\\/$/, '') || '';",
      "return uiBase.replace(/\\/$/, '');",
    );
    source = source.replace(
      "const basehref = document.querySelector('head > base').getAttribute('href').replace(/\\/$/, '');",
      'const basehref = getBaseHref();',
    );
    source = source.replace(
      /window\.location\.href = `[^`]*\/auth\/login[^`]*`;/g,
      'reauthenticate();',
    );
    source = source.replace(
      'history.replace(`/login?return_url=${encodeURIComponent(location.href)}`);',
      'reauthenticate();',
    );
    source = source.replace(
      'history.push(`/login?return_url=${encodeURIComponent(location.href)}`);',
      'reauthenticate();',
    );
  }
  if (this.resourcePath.endsWith('/shared/components/page/page.tsx')) {
    source = source.replace(
      "(window.location.href = requests.toAbsURL('/auth/logout'))",
      'logout()',
    );
    imports.add('logout');
  }
  if (this.resourcePath.endsWith('/help/components/help.tsx')) {
    source = source.replace(
      /href='(download\/[^']+|swagger-ui)'/g,
      (_, href) => `href={apiBase+${JSON.stringify(href)}}`,
    );
    imports.add('apiBase');
  }
  if (this.resourcePath.endsWith('/shared/services/requests.ts')) {
    imports.add('protectWrite');
    imports.add('observeRead');
    source = source.replace(
      'initHandlers(agent.get(`${apiRoot()}${url}`))',
      'observeRead(initHandlers(agent.get(`${apiRoot()}${url}`)), url)',
    );
    for (const [name, method, agent] of [
      ['post', 'POST', 'post'],
      ['put', 'PUT', 'put'],
      ['patch', 'PATCH', 'patch'],
      ['delete', 'DELETE', 'del'],
    ]) {
      const expression = `initHandlers(agent.${agent}(\`\${apiRoot()}\${url}\`))`;
      if (!source.includes(expression)) throw new Error('Original write contract changed: ' + name);
      source = source.replace(expression, `protectWrite(${expression}, '${method}', url)`);
    }
  }
  if (/\/components\/dropdown\/(?:anchored-dropdown|dropdown)\.tsx$/.test(this.resourcePath)) {
    source = source.replace(
      /(?:anchor|this\.el)\.getBoundingClientRect\(\)/g,
      (match) => `rccRect(${match.split('.')[0] === 'this' ? 'this.el' : 'anchor'})`,
    );
    source = source.replace(/window\.inner(Width|Height)/g, 'rccViewport.inner$1');
    imports.add('rccRect');
    imports.add('rccViewport');
  }
  if (/\bdocument\./.test(source) || /fromEvent(?:<[^>]+>)?\(document,/.test(source)) {
    source = source
      .replace(/\bdocument\./g, 'rccDocument.')
      .replace(/(fromEvent(?:<[^>]+>)?\()document,/g, '$1rccDocument,');
    imports.add('rccDocument');
  }
  if (source !== original) {
    this._compilation.__rccAdapted ||= new Set();
    this._compilation.__rccAdapted.add(this.resourcePath);
    source = `import {${[...imports].join(',')}} from ${JSON.stringify(runtime)};\n` + source;
  }
  return source;
};
