// Firefox 提出用のソースツリー firefox-build/ を作る（バンドル・minify はしない）。
// manifest.firefox.json を manifest.json として配置し、_locales / icons / src を複製する。
// 使い方: bun scripts/build-firefox.js [出力先]
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const out = path.resolve(process.argv[2] ?? path.join(root, "firefox-build"));
const read = (file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));

const firefox = read("manifest.firefox.json");
const chrome = read("manifest.json");
const pkg = read("package.json");
if (firefox.version !== chrome.version || firefox.version !== pkg.version) {
  throw new Error(`version mismatch: firefox=${firefox.version} chrome=${chrome.version} package=${pkg.version}`);
}
if (firefox.background?.service_worker || !Array.isArray(firefox.background?.scripts)) {
  throw new Error("manifest.firefox.json の background は scripts 配列のみにします");
}
for (const icon of Object.values(firefox.icons)) {
  if (!fs.existsSync(path.join(root, icon))) throw new Error(`アイコンがありません (generate-icons が必要): ${icon}`);
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(path.join(root, "manifest.firefox.json"), path.join(out, "manifest.json"));
const skip = (name) => /\.DS_Store$|\.swp$|~$/.test(name);
for (const dir of ["_locales", "icons", "src"]) {
  fs.cpSync(path.join(root, dir), path.join(out, dir), {
    recursive: true,
    filter: (source) => !skip(source),
  });
}
console.log(`firefox-build: ${out} (version ${firefox.version})`);
