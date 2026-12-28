const { saveConfigFlag } = require('./config-flag');

function terminalTabEnabled(cfg) {
  return cfg?.terminalTab?.enabled !== false;
}

const saveTerminalTab = (file, enabled) => saveConfigFlag(file, 'terminalTab', 'enabled', enabled);

module.exports = { terminalTabEnabled, saveTerminalTab };
