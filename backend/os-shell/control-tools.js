'use strict';
// Shared by the backend and the tool-server image; these are not OS Shell commands.
const CONTROL_TOOL_IDS = Object.freeze(['coding_task', 'decision_evaluate', 'route_catalog', 'route_evaluate', 'route_dispatch', 'route_status']);
module.exports = { CONTROL_TOOL_IDS, ROUTING_TOOL_IDS: Object.freeze(CONTROL_TOOL_IDS.slice(2)) };
