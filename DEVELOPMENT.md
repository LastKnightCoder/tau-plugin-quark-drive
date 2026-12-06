# 开发与发布

需要 Node.js 22 或更新版本，pnpm 版本由 `package.json` 的 `packageManager` 指定。

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm test
pnpm build
```

构建产物为 `dist/quark-drive-<版本>.zip`。提交与 PR 会执行构建验证。

发布时同步更新 `package.json`、`manifest.json` 的版本及 `CHANGELOG.md` 对应版本小节，将代码推送至 `main` 后创建并推送同版本标签：

```sh
git tag -a v0.1.0 -m "Release v0.1.0"
git push origin v0.1.0
```

标签版本必须与两个 JSON 文件的版本一致，可带 `v` 前缀。GitHub Actions 会安装锁定依赖、运行测试、构建，并将 ZIP 上传到对应 GitHub Release；带预发布后缀的版本会标记为 prerelease。
