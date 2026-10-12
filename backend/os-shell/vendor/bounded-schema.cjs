'use strict';

// A bounded data-only schema subset. No remote refs, executable validators or
// owner-supplied regular expressions are admitted by the control plane.
const FORMATS = Object.freeze({
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  sha256: /^sha256:[a-f0-9]{64}$/,
  'git-revision': /^[a-f0-9]{40}$/,
  'dns-name': /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/,
  'dns-label': /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
  semver: /^v?\d+\.\d+\.\d+$/,
});
const own = (v, k) => Object.prototype.hasOwnProperty.call(v, k);
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const ARGUMENT_LIMITS = Object.freeze({ nodes: 256, depth: 6, items: 64, rich: false });
// Measured original CM public views: HISS depth 9 / 238 nodes, Ceph depth 11 /
// 283 nodes. Only output contracts admit these richer finite data structures.
const OUTPUT_LIMITS = Object.freeze({ nodes: 384, depth: 12, items: 1024, rich: true });
const unsafeKey = key => ['constructor', 'prototype', '__proto__'].includes(key);
const baseType = schema => Array.isArray(schema.type) ? schema.type[0] : schema.type;
function invalid(message, contract = false) {
  throw Object.assign(new Error(message), {
    status: contract ? 503 : 400,
    code: contract ? 'CommandProviderUnavailable' : 'ValidationFailed', sideEffect: 'none',
  });
}
function closed(value, fields) {
  return object(value) && Object.keys(value).every(k => fields.includes(k));
}

function validateSchema(schema, depth = 0, budget = { nodes: 0 }, limits = ARGUMENT_LIMITS) {
  if (++budget.nodes > limits.nodes || depth > limits.depth || !object(schema)) invalid('Command schema exceeds its bounds', true);
  const nullable = Array.isArray(schema.type);
  if (nullable && (!limits.rich || schema.type.length !== 2 || schema.type[1] !== 'null' || typeof schema.type[0] !== 'string')) invalid('Unsupported nullable schema', true);
  const type = baseType(schema);
  const common = ['type', 'description', 'enum'];
  const fields = {
    string: ['minLength', 'maxLength', 'format'], integer: ['minimum', 'maximum'], number: ['minimum', 'maximum'],
    boolean: [], object: ['properties', 'required', 'additionalProperties', ...(limits.rich ? ['maxProperties'] : [])], array: ['items', 'minItems', 'maxItems'],
  }[type];
  if (!fields || !closed(schema, [...common, ...fields])) invalid('Unsupported command schema', true);
  if (schema.description !== undefined && (typeof schema.description !== 'string' || schema.description.length > 500)) invalid('Invalid schema description', true);
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || !schema.enum.length || schema.enum.length > 64
    || schema.enum.some(v => v === null ? !nullable : !['string', 'number', 'boolean'].includes(typeof v))
    || new Set(schema.enum).size !== schema.enum.length)) invalid('Invalid schema enum', true);
  if (type === 'object') {
    const map = object(schema.additionalProperties);
    if ((schema.additionalProperties !== false && !map) || !object(schema.properties) || Object.keys(schema.properties).length > 32
      || !Array.isArray(schema.required) || new Set(schema.required).size !== schema.required.length
      || schema.required.some(k => typeof k !== 'string' || !own(schema.properties, k))) invalid('Objects must have closed named fields', true);
    if (map && (!limits.rich || Object.keys(schema.properties).length || schema.required.length
      || !Number.isSafeInteger(schema.maxProperties) || schema.maxProperties < 1 || schema.maxProperties > 64)) invalid('Output maps must have bounded typed values', true);
    if (!map && schema.maxProperties !== undefined) invalid('Only typed output maps declare maxProperties', true);
    for (const [name, child] of Object.entries(schema.properties)) {
      if (!/^[a-z][a-zA-Z0-9]{0,47}$/.test(name) || ['constructor', 'prototype', '__proto__'].includes(name)) invalid('Unsafe schema field', true);
      validateSchema(child, depth + 1, budget, limits);
    }
    if (map) validateSchema(schema.additionalProperties, depth + 1, budget, limits);
  } else if (type === 'array') {
    if (!Number.isSafeInteger(schema.maxItems) || schema.maxItems < 0 || schema.maxItems > limits.items
      || (schema.minItems !== undefined && (!Number.isSafeInteger(schema.minItems) || schema.minItems < 0 || schema.minItems > schema.maxItems))) invalid('Arrays must be bounded', true);
    validateSchema(schema.items, depth + 1, budget, limits);
  } else if (type === 'string') {
    if (!Number.isSafeInteger(schema.maxLength) || schema.maxLength < 1 || schema.maxLength > 4096
      || (schema.minLength !== undefined && (!Number.isSafeInteger(schema.minLength) || schema.minLength < 0 || schema.minLength > schema.maxLength))
      || (schema.format !== undefined && !own(FORMATS, schema.format))) invalid('Strings must be bounded', true);
  } else if (type === 'integer' || type === 'number') {
    if (!Number.isFinite(schema.minimum) || !Number.isFinite(schema.maximum) || schema.minimum > schema.maximum
      || Math.abs(schema.minimum) > Number.MAX_SAFE_INTEGER || Math.abs(schema.maximum) > Number.MAX_SAFE_INTEGER) invalid('Numbers must be bounded', true);
  }
  if (schema.enum) for (const value of schema.enum) {
    try { validateValue({ ...schema, enum: undefined }, value, 'enum'); }
    catch { invalid('Enum does not conform to its declared type', true); }
  }
  return schema;
}

function validateValue(schema, value, path = 'arguments', budget = { nodes: 0 }) {
  if (++budget.nodes > 32768) invalid('Command value exceeds its node bound');
  if (schema.enum && !schema.enum.includes(value)) invalid(`${path}: value is not in the command contract`);
  if (value === null && Array.isArray(schema.type) && schema.type[1] === 'null') return;
  switch (baseType(schema)) {
    case 'object':
      if (!object(value) || schema.required.some(k => !own(value, k))) invalid(`${path}: unexpected or missing field`);
      if (object(schema.additionalProperties) && Object.keys(value).length > schema.maxProperties) invalid(`${path}: output map exceeds its bound`);
      for (const [k, v] of Object.entries(value)) {
        const child = own(schema.properties, k) ? schema.properties[k] : object(schema.additionalProperties) ? schema.additionalProperties : null;
        if (!child || unsafeKey(k) || !/^[^\x00-\x1f\x7f]{1,128}$/.test(k)) invalid(`${path}: unexpected or unsafe field`);
        validateValue(child, v, `${path}.${k}`, budget);
      }
      break;
    case 'array':
      if (!Array.isArray(value) || value.length < (schema.minItems || 0) || value.length > schema.maxItems) invalid(`${path}: invalid array`);
      value.forEach((v, i) => validateValue(schema.items, v, `${path}[${i}]`, budget));
      break;
    case 'string':
      if (typeof value !== 'string' || value.length < (schema.minLength || 0) || value.length > schema.maxLength
        || (schema.format && !FORMATS[schema.format].test(value))) invalid(`${path}: invalid string`);
      break;
    case 'integer': case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value) || (baseType(schema) === 'integer' && !Number.isSafeInteger(value))
        || value < schema.minimum || value > schema.maximum) invalid(`${path}: invalid number`);
      break;
    case 'boolean': if (typeof value !== 'boolean') invalid(`${path}: invalid boolean`); break;
    default: invalid('Unsupported command schema', true);
  }
}

// 192 local definitions since 2026-09-27 (128 before): Cluster Manager's Kubernetes operations.
function resolveSchema(schema, definitions = {}, output = false) {
  if (!object(definitions) || Object.keys(definitions).length > 192 || Object.keys(definitions).some(k => !/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(k) || unsafeKey(k))) invalid('Invalid local schema definitions', true);
  const limits = output ? OUTPUT_LIMITS : ARGUMENT_LIMITS;
  let nodes = 0;
  function visit(value, depth, trail) {
    if (!object(value) || depth > limits.depth || ++nodes > limits.nodes * 2) invalid('Schema reference expansion exceeds its bounds', true);
    if (own(value, '$ref')) {
      const name = typeof value.$ref === 'string' && /^#\/\$defs\/([A-Za-z][A-Za-z0-9]{0,63})$/.exec(value.$ref)?.[1];
      if (Object.keys(value).length !== 1 || !name || !own(definitions, name) || trail.includes(name)) invalid('Only acyclic local schema references are allowed', true);
      return visit(definitions[name], depth, [...trail, name]);
    }
    return { ...value,
      ...(object(value.properties) ? { properties: Object.fromEntries(Object.entries(value.properties).map(([k, v]) => [k, visit(v, depth + 1, trail)])) } : {}),
      ...(value.items ? { items: visit(value.items, depth + 1, trail) } : {}),
      ...(object(value.additionalProperties) ? { additionalProperties: visit(value.additionalProperties, depth + 1, trail) } : {}) };
  }
  const expanded = visit(schema, 0, []);
  validateSchema(expanded, 0, { nodes: 0 }, limits);
  return expanded;
}
module.exports = { validateSchema, validateValue, resolveSchema, ARGUMENT_LIMITS, OUTPUT_LIMITS, FORMATS };
