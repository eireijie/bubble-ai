// Bubble Beta: the same app as Bubble AI, built as one of its own (src/identity.cjs), so both can be installed and
// open at once. Everything that isn't about being a separate app comes from package.json.
//   npm run bundle -w @bubble-ai/desktop && cd apps/desktop && npx electron-builder --config electron-builder.beta.cjs --mac
const { build } = require("./package.json");
const { BETA } = require("./src/identity.cjs");
const { portName } = require("./src/ask-bubble.cjs");

const said = (text) => text.replaceAll("Bubble AI", BETA.name);
// "Ask Bubble" in other apps' menus: under a name and a port of its own, or macOS would give one app's to the other
const services = build.mac.extendInfo.NSServices.map((s) => ({ ...s, NSMenuItem: { default: "Ask Bubble Beta" }, NSPortName: portName(BETA.name) }));
const extendInfo = Object.fromEntries(Object.entries(build.mac.extendInfo).map(([k, v]) => [k, typeof v === "string" ? said(v) : v]));

module.exports = {
  ...build,
  appId: BETA.bundleId,
  productName: BETA.name,
  executableName: "bubble-beta",
  // a Windows install folder is named after the package, so it needs the name people see there
  extraMetadata: { bubbleChannel: "beta", productName: BETA.name, name: process.argv.includes("--win") ? BETA.name : "bubble-beta" },
  directories: { ...build.directories, output: "dist-beta" },
  mac: { ...build.mac, extendInfo: { ...extendInfo, NSBonjourServices: [`_${BETA.bonjour}._tcp`], NSServices: services }, artifactName: `${BETA.files}-mac-\${arch}.\${ext}`, executableName: BETA.name },
  win: { ...build.win, executableName: BETA.name, artifactName: `${BETA.files}-win-\${arch}.\${ext}` },
  linux: { ...build.linux, executableName: "bubble-beta", artifactName: `${BETA.files}-linux-\${arch}.\${ext}` },
  appImage: { ...build.appImage, artifactName: `${BETA.files}-linux-x86_64.\${ext}` },
  deb: { ...build.deb, artifactName: `${BETA.files}-linux-amd64.\${ext}` },
  // its own, or its installer would replace an installed Bubble AI
  nsis: { ...build.nsis, guid: "5b0c7a52-3f1e-5c86-9d0a-4f2b8e6d7c13" },
  protocols: [],
};
