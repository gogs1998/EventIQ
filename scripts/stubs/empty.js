// What a browser bundle gets for a Node built-in. TensorFlow.js, inside MindAR,
// has a `require("fs")` behind an is-this-Node check that never passes in a
// browser, and the bundler still has to resolve it. See next.config.ts.
const empty = {};
export default empty;
