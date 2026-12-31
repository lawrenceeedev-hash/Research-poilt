// Reproducible Windows x64 directory build. Run from the project root.
const fs = require("node:fs"),
  path = require("node:path"),
  { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { Resvg } = require("@resvg/resvg-js");
const pkg = require("../package.json");
const out = path.resolve(__dirname, "../dist/ResearchPilot");
const app = path.join(out, "resources/app"),
  runtime = path.join(out, "resources/python");
const icon = path.join(__dirname, "pilot.ico");
process.chdir(path.resolve(__dirname, ".."));
function makeIcon() {
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  const png = sizes.map((n, i) => {
    const bytes = new Resvg(
      '<svg xmlns="http://www.w3.org/2000/svg" width="' +
        n +
        '" height="' +
        n +
        '" viewBox="0 0 64 64"><rect width="64" height="64" rx="15" fill="#087d71"/><path stroke="#f2fffa" stroke-width="4.5" stroke-linecap="round" d="M11 28v8M19 20v24M28 12v40M37 24v16M46 18v28M54 29v6"/></svg>',
    )
      .render()
      .asPng();
    const j = 6 + i * 16;
    header[j] = header[j + 1] = n % 256;
    header.writeUInt16LE(1, j + 4);
    header.writeUInt16LE(32, j + 6);
    header.writeUInt32LE(bytes.length, j + 8);
    header.writeUInt32LE(offset, j + 12);
    offset += bytes.length;
    return bytes;
  });
  fs.writeFileSync(icon, Buffer.concat([header, ...png]));
}
async function build() {
  if (process.platform !== "win32" || process.arch !== "x64")
    throw Error("Use Windows x64");
  makeIcon();
  require("../scripts/build.cjs");
  const electron = require("electron");
  if (!fs.existsSync(".build/python.zip")) {
    fs.mkdirSync(".build", { recursive: true });
    execFileSync(
      "curl.exe",
      [
        "-fL",
        "https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip",
        "-o",
        ".build/python.zip",
      ],
      { stdio: "inherit" },
    );
  }
  if (
    createHash("sha256")
      .update(fs.readFileSync(".build/python.zip"))
      .digest("hex") !==
    "4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3"
  )
    throw Error("Python archive checksum mismatch");
  fs.mkdirSync(runtime, { recursive: true });
  execFileSync("tar.exe", ["-xf", ".build/python.zip", "-C", runtime]);
  const stamp = createHash("sha256")
    .update(fs.readFileSync("requirements.txt"))
    .digest("hex");
  const packages = path.resolve(".build", stamp);
  if (!fs.existsSync(path.join(packages, "installed"))) {
    execFileSync(
      "python",
      [
        "-m",
        "pip",
        "install",
        "--only-binary=:all:",
        "--target",
        packages,
        "--no-compile",
        "--python-version",
        "3.12",
        "-r",
        "requirements.txt",
      ],
      { stdio: "inherit" },
    );
    fs.writeFileSync(path.join(packages, "installed"), stamp);
  }
  fs.cpSync(packages, path.join(runtime, "packages"), { recursive: true });
  fs.writeFileSync(
    path.join(runtime, "python312._pth"),
    "python312.zip\n.\npackages\n../app\n",
  );
  fs.cpSync(path.dirname(electron), out, {
    recursive: true,
    filter: (f) =>
      !["default_app.asar", "electron.exe"].includes(path.basename(f)),
  });
  const exe = path.join(out, "ResearchPilot.exe");
  fs.copyFileSync(electron, exe);
  const { rcedit } = await import("rcedit");
  await rcedit(exe, {
    icon,
    "file-version": pkg.version,
    "product-version": pkg.version,
    "version-string": {
      CompanyName: "ResearchPilot",
      FileDescription: "ResearchPilot",
      ProductName: "ResearchPilot",
      OriginalFilename: "ResearchPilot.exe",
      InternalName: "ResearchPilot",
    },
  });
  fs.mkdirSync(path.join(app, "desktop"), { recursive: true });
  for (const file of [
    "web",
    "app.py",
    "db.py",
    "domain_profiles.py",
    "trackers.py",
    "paper_reader.py",
    "library.py",
    "analysis_engine.py",
    "model_api.py",
    "screening.py",
    "backfill.py",
    "providers.py",
    "local.py",
    "desktop_worker.py",
    "topics.example.yaml",
    "schema.sql",
    "desktop/main.cjs",
    "desktop/preload.cjs",
    "desktop/pilot.ico",
  ]) {
    fs.cpSync(file, path.join(app, file), { recursive: true });
  }
  const { name, productName, version, main } = pkg;
  fs.writeFileSync(
    path.join(app, "package.json"),
    JSON.stringify({ name, productName, version, main }),
  );
  console.log(exe);
}
build().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
