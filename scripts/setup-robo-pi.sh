#!/bin/sh
# Run from a fresh release directory. Keep a fallback runtime private to this release.
set -eu

have_node() {
    command -v npm >/dev/null 2>&1 && command -v node >/dev/null 2>&1 &&
        node -e 'const [major, minor] = process.versions.node.split(".").map(Number);
            process.exit((major > 22 || (major === 22 && minor >= 19)) &&
                process.features.typescript && require("node:module").registerHooks ? 0 : 1)' &&
        npm --version >/dev/null
}

install_node() {
    # Pin the archives and their digests together, from https://nodejs.org/dist/v24.24.0/SHASUMS256.txt.
    version=v24.24.0
    case "$(uname -s)-$(uname -m)" in
        Darwin-arm64) platform=darwin-arm64; digest=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14 ;;
        Darwin-x86_64) platform=darwin-x64; digest=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272 ;;
        Linux-aarch64|Linux-arm64) platform=linux-arm64; digest=b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8 ;;
        Linux-x86_64) platform=linux-x64; digest=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937 ;;
        *) echo 'Install Node.js 22.19+ and npm for this system, then retry.' >&2; exit 1 ;;
    esac
    echo "Installing a private Node.js $version for $platform..."
    curl --proto '=https' --proto-redir '=https' -fsSL --retry 2 \
        "https://nodejs.org/dist/$version/node-$version-$platform.tar.gz" -o node.tar.gz
    if command -v sha256sum >/dev/null 2>&1; then
        actual=$(sha256sum node.tar.gz)
    else
        actual=$(shasum -a 256 node.tar.gz)
    fi
    if [ "${actual%% *}" != "$digest" ]; then
        echo 'Node.js checksum mismatch. Download discarded.' >&2
        exit 1
    fi
    mkdir node
    tar -xzf node.tar.gz -C node --strip-components=1
    rm node.tar.gz
    export PATH="$PWD/node/bin:$PATH"
    have_node || { echo 'Cannot run this Node.js build. Install Node.js 22.19+ and npm for your OS.' >&2; exit 1; }
}

if ! have_node; then install_node; fi
cd repo
echo 'Installing locked dependencies...'
npm ci --ignore-scripts --include=dev --no-audit --no-fund --loglevel=error
echo 'Checking bundled replay...'
bin/robo-pi replay demo --print --images text >/dev/null
