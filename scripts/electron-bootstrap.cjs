'use strict';

// Official Electron main-process bootstrap invoked by scripts/electron-wrapper.sh.
// Appends Chromium software-WebGL switches via app.commandLine.appendSwitch()
// (so hc-spin's commander CLI parser does not reject them as unknown flags),
// then hands off directly to hc-spin's main entrypoint.
const { app } = require('electron');

app.commandLine.appendSwitch('use-angle', 'swiftshader');
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
app.commandLine.appendSwitch('ignore-gpu-blocklist');

// Remove this bootstrap script from process.argv so hc-spin sees the exact argv it expects.
process.argv.splice(1, 1);
require(process.argv[1]);
