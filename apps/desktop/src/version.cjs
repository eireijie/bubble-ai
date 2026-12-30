// Electron uses its own release number for a source checkout. Packaged apps carry Bubble metadata.
const sourceVersion = require("../package.json").version;
const desktopVersion = (app) => app.isPackaged === false ? sourceVersion : app.getVersion();
module.exports = { desktopVersion };
