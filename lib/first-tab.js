const { saveConfigFlag } = require('./config-flag');

function firstTabOf(cfg) {
  return cfg?.firstTab?.board === true ? 'board' : 'terminal';
}

const saveFirstTab = (file, value) => saveConfigFlag(file, 'firstTab', 'board', value === 'board');

module.exports = { firstTabOf, saveFirstTab };
