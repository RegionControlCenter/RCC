'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {TOOL_DEFINITIONS}=require('../rcc-ops-mcp/tools');
test('every published tool name is accepted by the persisted audit identifier contract',()=>{const sql=fs.readFileSync(path.join(__dirname,'../supabase/migrations/0044_polyon_tool_identifiers.sql'),'utf8');const match=sql.match(/CHECK\(tool ~ '([^']+)'\)/);assert.ok(match);const pattern=new RegExp(match[1]);for(const tool of TOOL_DEFINITIONS)assert.match(tool.name,pattern,tool.name);for(const invalid of ['sh;rm','../path','a'.repeat(41),'tool-name'])assert.equal(pattern.test(invalid),false);});
