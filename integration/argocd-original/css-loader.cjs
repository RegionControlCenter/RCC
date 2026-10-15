'use strict';
// Shadow roots isolate the original styles from Clarity. rem/viewport units
// retain their original 16px root / local viewport meaning inside the RCC pane.
module.exports = function (source) {
  const postcss = require(
    require('node:path').join(process.env.RCC_ARGO_UI_SOURCE, 'node_modules/postcss'),
  );
  const root = postcss.parse(source);
  root.walkDecls((decl) => {
    decl.value = decl.value
      .replace(/(-?\d*\.?\d+)rem\b/g, (_, n) => `${Number(n) * 16}px`)
      .replace(/(-?\d*\.?\d+)vh\b/g, '$1cqh')
      .replace(/(-?\d*\.?\d+)vw\b/g, '$1cqw')
      .replace(/url\((['"]?)(?:\.?\/)?(assets\/[^)'"\s]+)\1\)/g, "url('/argocd-assets/v3.5.5/$2')");
    decl.value = decl.value.replace(
      /url\((['"]?)\.\/codicon\.ttf\1\)/g,
      "url('/argocd-assets/v3.5.5/assets/fonts/codicon.ttf')",
    );
  });
  root.walkRules((rule) => {
    rule.selector = rule.selector
      .replace(/(^|[\s,>+~])(?:html|body)(?=[\s,>+~.#[:]|$)/g, '$1.rcc-argo-body')
      .replace(/:root\b/g, ':host');
  });
  root.walkAtRules('media', (rule) => {
    const remaining = [];
    let converted = false;
    for (const raw of rule.params.split(',')) {
      const condition = raw.trim().replace(/^(?:only\s+)?screen\s+and\s+/i, '');
      if (
        /^\((?:min|max)-(?:width|height):[^)]+\)(?:\s+and\s+\((?:min|max)-(?:width|height):[^)]+\))*$/i.test(
          condition,
        )
      ) {
        rule.cloneBefore({ name: 'container', params: 'rcc-argo-viewport ' + condition });
        converted = true;
      } else remaining.push(raw.trim());
    }
    if (converted) {
      if (remaining.length) rule.params = remaining.join(',');
      else rule.remove();
    }
  });
  this._compilation.__rccFonts ||= new Map();
  root.walkAtRules('font-face', (rule) => {
    this._compilation.__rccFonts.set(rule.toString(), rule.toString());
  });
  // sass emits a literal BOM for icon styles. Preserve it rather than letting
  // PostCSS normalize a stylesheet differently from the original renderer.
  return (source.charCodeAt(0) === 0xfeff ? '\ufeff' : '') + root.toString();
};
