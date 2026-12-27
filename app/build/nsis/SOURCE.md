# NSIS templates
Upstream: https://github.com/electron-userland/electron-builder/tree/v26.18.0/packages/app-builder-lib/templates/nsis
Version: app-builder-lib 26.18.0 (electron-builder 26.18.0).
The upstream MIT copyright and terms are in LICENSE. Individual third-party notices in the copied files are retained.
upstream-sha256.json records the original bytes before Han-ul changes. Local runtime logs are excluded.
local-changes.json lists every intentional difference from the upstream template directory and its reason. The checker verifies the original byte fingerprints and separately checks that the vendored differences match this list (ignoring checkout line endings only for the vendored comparison).
The install scope page uses installScopeMessages.nsh for English and Korean installer-only LangStrings because electron-builder generates its own LangStrings from its installed upstream YAML files. Other page text and uninstaller labels continue to use the generated original translations.
Han-ul uses NSIS WriteUninstaller in a single compilation; the installer also supports file-only staging with --stage, identified by its PE Comments version resource. The normal installation and uninstallation paths use the upstream macros.
Electron-builder still provides its official generated header (StdUtils, language strings, flags and plug-in directories). The checked upstream fingerprints cover these inputs too. The vendored installer changes the compiler working directory and explicitly includes only its own template files.
