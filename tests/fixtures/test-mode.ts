/**
 * For a test file, or a fixture, that signs in to a service: `import "./fixtures/test-mode.js"`. Sign-in takes a file secret store only under
 * NODE_ENV=test, and a file run on its own with `node --test` gets that store without NODE_ENV.
 */
process.env.NODE_ENV ??= "test";
