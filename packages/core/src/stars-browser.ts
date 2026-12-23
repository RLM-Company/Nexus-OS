/** Browser-safe Stars exports. The root @cosmora/core barrel pulls Node-only
 * modules (node:crypto in meeting agent); the Windows production webpack cannot
 * bundle those. Web components import Stars helpers from this subpath only. */
export * from "./stars-agent-description.js";
export * from "./stars-agent-skills.js";

export * from "./stars-routing.js";
