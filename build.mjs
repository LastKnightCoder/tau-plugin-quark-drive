import { createRequire } from "node:module";
import { buildPortablePluginManifest, PORTABLE_SHARED_MODULES } from "@tau/plugins/portable";
import { build } from "esbuild";
import AdmZip from "adm-zip";
import { lstat, mkdir, readdir, readFile, writeFile, mkdtemp, rename, rm } from "node:fs/promises";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";

const dependencyResolver = createRequire(import.meta.url);
const bundledSdk = {
  name: "bundled-sdk-helpers",
  setup(builder) {
    builder.onResolve({ filter: /^@tau\/plugins\// }, args => {
      return { path: dependencyResolver.resolve(args.path, { paths: [args.resolveDir] }) };
    });
  },
};

const manifest = JSON.parse(await readFile("manifest.json", "utf8"));

const shared = [...PORTABLE_SHARED_MODULES];
await mkdir("dist", { recursive: true });
const staging = await mkdtemp(path.resolve("dist/.building-"));
const buildId = randomUUID();
const pointer = path.resolve("dist", `.building-pointer-${buildId}`);
try {
  const readme = await readFile("README.md", "utf8");
  if (!readme.trim()) throw new Error("README.md 必须包含插件介绍与使用说明");
  if (typeof manifest.description !== "string" || !manifest.description.trim())
    throw new Error("manifest.description 必须为非空简介");
  await writeFile(path.join(staging, "README.md"), readme);
  const localizedReadmes = new Map();
  for (const entry of await readdir(".", { withFileTypes: true })) {
    const match = /^README\.([A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)\.md$/.exec(entry.name);
    if (!match) continue;
    if (match[1].length > 35) throw new Error(`多语言说明语言标识无效：${entry.name}`);
    let locale;
    try {
      locale = new Intl.Locale(match[1]).toString();
    } catch {
      throw new Error(`多语言说明语言标识无效：${entry.name}`);
    }
    if ((await lstat(entry.name)).isSymbolicLink() || !entry.isFile())
      throw new Error(`多语言说明必须是普通文件：${entry.name}`);
    if (localizedReadmes.has(locale)) throw new Error(`多语言说明存在重复语言：${entry.name}`);
    const content = await readFile(entry.name, "utf8");
    if (!content.trim()) throw new Error(`${entry.name} 不能为空`);
    localizedReadmes.set(locale, entry.name);
    await writeFile(path.join(staging, `README.${locale}.md`), content);
  }
  for (const name of ["LICENSE", "CHANGELOG.md"]) {
    try {
      await writeFile(path.join(staging, name), await readFile(name));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  const result = await build({
    entryPoints: ["src/index.tsx"],
    outfile: path.join(staging, "main.js"),
    bundle: true,
    platform: "browser",
    format: "cjs",
    target: "es2022",
    jsx: "automatic",
    external: shared,
    plugins: [bundledSdk],
    metafile: true,
    loader: { ".svg": "dataurl" },
    define: {
      __PLUGIN_META__: JSON.stringify({
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
      }),
    },
  });
  for (const output of Object.values(result.metafile.outputs)) {
    for (const dependency of output.imports) {
      if (dependency.external && !shared.includes(dependency.path))
        throw new Error(`插件构建包含未支持的外部依赖：${dependency.path}`);
    }
  }
  const styles = Object.keys(result.metafile.outputs).some(file => file.endsWith("main.css"));
  const integrity = {};
  for (const file of ["main.js", ...(styles ? ["main.css"] : [])])
    integrity[file] = createHash("sha256")
      .update(await readFile(path.join(staging, file)))
      .digest("hex");
  const builtManifest = buildPortablePluginManifest(manifest, {
    main: "main.js",
    integrity,
    ...(styles ? { styles: "main.css" } : {}),
  });
  await writeFile(
    path.join(staging, "manifest.json"),
    JSON.stringify(
      {
        ...builtManifest,
        ...(!builtManifest.i18n && manifest.i18n ? { i18n: manifest.i18n } : {}),
        ...(!builtManifest.locales && manifest.locales ? { locales: manifest.locales } : {}),
      },
      null,
      2
    )
  );
  const destination = path.resolve("dist", `${manifest.version}-${buildId}`);
  await rename(staging, destination);
  await writeFile(
    pointer,
    JSON.stringify({
      formatVersion: 1,
      id: manifest.id,
      buildId,
      directory: path.basename(destination),
    })
  );
  await rename(pointer, path.resolve("dist", `tau-build-${manifest.id}.json`));
  const zip = new AdmZip();
  zip.addLocalFolder(destination, manifest.id);
  const archive = path.resolve("dist", `${manifest.id}-${manifest.version}.zip`);
  zip.writeZip(archive);
  console.log(`构建完成：${archive}`);
} catch (error) {
  await rm(staging, { recursive: true, force: true });
  throw error;
} finally {
  await rm(pointer, { force: true });
}
