const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");

const root = path.resolve(__dirname, "..");
process.chdir(root);

esbuild.buildSync({
  entryPoints: ["src/main.tsx"],
  bundle: true,
  minify: true,
  outfile: "web/app.js",
});

// Copy PDF.js worker and KaTeX CSS/fonts for 100% offline local rendering.
const workerSrc = path.join(root, "node_modules/pdfjs-dist/build/pdf.worker.min.mjs");
if (fs.existsSync(workerSrc)) {
  fs.copyFileSync(workerSrc, path.join(root, "web/pdf.worker.min.mjs"));
}
const katexCss = path.join(root, "node_modules/katex/dist/katex.min.css");
if (fs.existsSync(katexCss)) {
  fs.copyFileSync(katexCss, path.join(root, "web/katex.min.css"));
}
const katexFonts = path.join(root, "node_modules/katex/dist/fonts");
if (fs.existsSync(katexFonts)) {
  fs.cpSync(katexFonts, path.join(root, "web/fonts"), { recursive: true });
}
console.log("Built web/app.js + copied PDF.js worker and KaTeX assets.");
