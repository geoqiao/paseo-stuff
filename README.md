# Paseo Stuff

Two maintained plugins for [Paseo](https://paseo.sh). DeepSeek Harness runs
DeepSeek coding agents in Paseo, and Math Renderer typesets LaTeX in chat.
[Contributing](#contributing) · [Contributors & Thanks](#contributors--thanks)

The latest verified combination is **Paseo 0.23.2 + DSH 0.4.0-rc.2** on the macOS web client. This verification did not cover mobile or live Windows clients. DeepSeek Harness continues to use the official ACP integration. Third-party ACP adapters are outside the current support plan.

> **Guides & Field Notes:** [Paseo Complete Setup & Usage Guide (中文)](https://geoqiao.me/blog/paseo-guide/) · [Paseo vs Orca Workflow Notes (中文)](https://geoqiao.me/blog/paseo-vs-orca/)
> **Author:** [Geo Qiao (@geoqiao)](https://geoqiao.me)

## Install

Review the source before enabling plugins on the intended daemon. Paseo plugins
run as trusted, unsandboxed code.

| Maintained plugin | What it adds | Requirements | Details |
| --- | --- | --- | --- |
| DeepSeek Harness | Runs the official `dsh` CLI over ACP with session resume and tool results in Paseo. | Paseo 0.11+, with [DSH and credentials set up on the daemon machine](plugins/deepseek-harness/README.md#install-prerequisites). | [README](plugins/deepseek-harness/README.md) · [Plugin store](https://paseo.sh/plugins/geoqiao/deepseek-harness) |
| Math Renderer | Renders inline and block LaTeX in completed assistant replies. | Paseo 0.13+ | [README](plugins/math-renderer/README.md) · [Plugin store](https://paseo.sh/plugins/geoqiao/math-renderer) |

Run the add command for the plugin you want, then check its status on the same host.

```sh
paseo plugin add geoqiao/deepseek-harness --host <host:port>
paseo plugin add geoqiao/math-renderer --host <host:port>
paseo --host <host:port> plugin ls
```

Each plugin README has direct npm and pinned Git installation commands, plus
compatibility and verification details. Paseo 0.11 and later treat a bare
`owner/name` as a registry ID. Use the `git:` prefix for a direct Git install.
See the [migration notes](MIGRATION.md) before changing an existing installation's source.

<a name="if-a-registry-install-fails-with-npm-artifact-changed-since-review"></a>

### Registry mirrors and artifact verification

On Paseo 0.12.0 through 0.15.4, a registry mirror can cause an “npm artifact
changed since review” error because those versions compare the tarball URL.
Paseo 0.16.1 accepts mirror URLs when the version and integrity match. On
affected hosts, use the direct npm command from the plugin README or run
`npm config set replace-registry-host never` as the daemon's user before
retrying the registry install. [Upstream fix](https://github.com/getpaseo/paseo/pull/8756)

## Contributing

[Open an issue](https://github.com/geoqiao/paseo-stuff/issues/new) with the
affected plugin, Paseo app and daemon versions, and steps to reproduce.
For pull requests, follow the [development rules](AGENTS.md) and run the
checks from the affected plugin directory. Each plugin installs independently. The existing npm workflow is the package-publishing exception because releases use `npm publish`.

```sh
npm ci --ignore-scripts --legacy-peer-deps --no-audit --no-fund
npm run check
```

For Math Renderer, run `npm run prepare:markdown` and `npm run prepare:wasm`
after installing dependencies and before `npm run check`.

CI tests both maintained plugins on Node.js 22 and 24, checks their packed
artifacts in a Paseo daemon, and exercises the real Windows DSH launcher.
Maintenance uses repository event notifications and read-only upstream checks at 09:00 Asia/Shanghai on Mondays and Thursdays. The November automation's merge and release authorizations are revoked. Merges and releases require explicit authorization. See the [maintenance guide](.github/maintenance/README.md).

### Releases and registry

Tags use `deepseek-harness-v<version>` or `math-renderer-v<version>`, with the
version from the plugin's `package.json`. A GitHub Release starts
[trusted npm publishing](.github/workflows/publish-npm.yml), which checks the
version and runs the plugin checks. Maintainers can dispatch the workflow with
the same tag to retry. The workflow skips versions already published to npm.

The packed manifest omits Git-only build steps, and the package ships an
`npm-shrinkwrap.json` for production dependencies. The official registry
records for [DeepSeek Harness](https://github.com/getpaseo/plugins/blob/main/plugins/geoqiao/deepseek-harness.json)
and [Math Renderer](https://github.com/getpaseo/plugins/blob/main/plugins/geoqiao/math-renderer.json)
pin reviewed npm artifacts. The registry opens update PRs for new npm versions.
Both plugins ship English and Simplified Chinese overviews beside their manifests.
Their [Paseo Cafe entries](MIGRATION.md#historical-moves) point to this repository
and the corresponding plugin directories.

## Contributors & Thanks

### Code Contributors

- [@Chengxin-Xu](https://github.com/Chengxin-Xu) restored DeepSeek Harness session history on reload and fixed replay across compaction and metadata events. [#46](https://github.com/geoqiao/paseo-stuff/pull/46), [#52](https://github.com/geoqiao/paseo-stuff/pull/52), [#53](https://github.com/geoqiao/paseo-stuff/pull/53), [issue #43](https://github.com/geoqiao/paseo-stuff/issues/43)
- [@bombardirr](https://github.com/bombardirr) added image attachment previews to DeepSeek Harness chat replay. [#65](https://github.com/geoqiao/paseo-stuff/pull/65)
- [@mkadrlik](https://github.com/mkadrlik) made Math Renderer leave generative-UI replies to their own renderer. [#66](https://github.com/geoqiao/paseo-stuff/pull/66)
- [@vflopes](https://github.com/vflopes) passed Paseo's system prompt through to DeepSeek Harness sessions. [#80](https://github.com/geoqiao/paseo-stuff/pull/80)
- [@thirjp](https://github.com/thirjp) added typed DeepSeek Harness tool-call rows in [#87](https://github.com/geoqiao/paseo-stuff/pull/87), merged through [#88](https://github.com/geoqiao/paseo-stuff/pull/88). [Issue #86](https://github.com/geoqiao/paseo-stuff/issues/86)

### Special Thanks (Bug Reports & Diagnostics)

[@124Orange](https://github.com/124Orange) diagnosed the Windows `dsh.cmd`
launch failure and documented 17 `spawn EFTYPE` test failures in
[#27](https://github.com/geoqiao/paseo-stuff/pull/27). That work led directly
to the Paseo 0.11 SDK launch fix and Windows CI in
[#31](https://github.com/geoqiao/paseo-stuff/pull/31).

Thanks also to the issue reporters
[@Clarence12138](https://github.com/Clarence12138) ([#75](https://github.com/geoqiao/paseo-stuff/issues/75)),
[@lanotony](https://github.com/lanotony) ([#74](https://github.com/geoqiao/paseo-stuff/issues/74)),
[@avgnerd](https://github.com/avgnerd) ([#70](https://github.com/geoqiao/paseo-stuff/issues/70)),
[@gitlsl](https://github.com/gitlsl) ([#35](https://github.com/geoqiao/paseo-stuff/issues/35)),
[@cybershape](https://github.com/cybershape) ([#28](https://github.com/geoqiao/paseo-stuff/issues/28)),
[@nlvtai25](https://github.com/nlvtai25) ([#26](https://github.com/geoqiao/paseo-stuff/issues/26)),
and [@xpufx](https://github.com/xpufx) ([#7](https://github.com/geoqiao/paseo-stuff/issues/7)).

## Retired plugin

[Readable Agent Activity](plugins/agent-activity/README.md) no longer receives
fixes, releases, or compatibility checks. Its source, historical npm versions,
and [last release](https://github.com/geoqiao/paseo-stuff/releases/tag/readable-agent-activity-v0.1.0-beta.14)
remain available to existing installations.

## Guides and project links

[Paseo setup and usage guide (中文)](https://geoqiao.me/blog/paseo-guide/) ·
[Geo Qiao](https://geoqiao.me) ·
[Multi-agent profile workflow](https://geoqiao.me/blog/how-i-use-paseo/) ·
[Orca vs Paseo](https://geoqiao.me/blog/how-i-use-orca/)

## Licenses

Repository-authored material is [MIT](LICENSE) unless otherwise noted. Plugin
dependencies and vendored fixtures retain their own license notices.
Readable Agent Activity derives from Matt Cowger's MIT plugin.
[Provenance](plugins/agent-activity/UPSTREAM.md)
