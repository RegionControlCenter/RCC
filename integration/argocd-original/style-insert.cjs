'use strict';
module.exports = function (element) {
  const root = window.__RCC_ARGO_STYLE_ROOT__;
  if (!root) throw new Error('RCC Argo style root is missing');
  root.appendChild(element);
};
