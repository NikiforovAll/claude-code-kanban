const { saveConfigFlag } = require('./config-flag');

function topBarHidden(cfg) {
  return cfg?.topBar?.hidden === true;
}

const saveTopBar = (file, hidden) => saveConfigFlag(file, 'topBar', 'hidden', hidden);

module.exports = { topBarHidden, saveTopBar };
