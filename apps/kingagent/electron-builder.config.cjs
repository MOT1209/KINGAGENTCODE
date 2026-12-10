/**
 * electron-builder entry point: the settings live in electron-builder.yml; this file only adds
 * `asarUnpack`, which has to be computed.
 *
 * REA runs as a separate Node process from app.asar.unpacked (see src/rea/main/reaLauncher.ts),
 * and Node resolves its imports by walking up from there, never into app.asar. So REA and
 * every package it depends on must be unpacked. electron-builder flattens REA's nested
 * node_modules into the app's node_modules, so each dependency is unpacked by its package
 * name at any depth. tests/packaging.test.ts checks this list against the installed tree.
 */
const { reaDependencyNames } = require("./scripts/rea-dependencies.cjs");

function asarUnpack() {
  return [
    // node-pty: native modules and the DLL/EXE next to them must be real files.
    "**/node_modules/@lydell/**",
    ...reaDependencyNames(__dirname).map((name) => `**/node_modules/${name}/**`),
  ];
}

module.exports = {
  extends: "./electron-builder.yml",
  asarUnpack: asarUnpack(),
};
