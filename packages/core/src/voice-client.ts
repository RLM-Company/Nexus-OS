/** Client-safe voice re-exports.
 * The web bundle must not transitively import Node-only modules (node:crypto in
 * meeting-agent), so the browser imports voice state and intents from this
 * subpath instead of the package barrel. Server code keeps using @cosmora/core. */
export * from "./voice-agent.js";
export * from "./voice-intents.js";
